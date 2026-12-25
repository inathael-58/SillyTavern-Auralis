import { synthesize } from './api.js';
import { buildCacheKey, cleanText, normalizePlaybackRate, resolveModel, wavFilename } from './lib.js';

const CACHE_LIMIT = 40;
const MISSING_MODEL_ERROR = 'ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ';

function abortError() {
    return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function silentWav() {
    const samples = 2000;
    const buffer = new ArrayBuffer(44 + samples * 2);
    const view = new DataView(buffer);
    const write = (offset, text) => Array.from(text).forEach((letter, index) => {
        view.setUint8(offset + index, letter.charCodeAt(0));
    });
    write(0, 'RIFF');
    view.setUint32(4, buffer.byteLength - 8, true);
    write(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true);
    view.setUint32(28, 16000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, samples * 2, true);
    return new Blob([buffer], { type: 'audio/wav' });
}

export function createAudio(settings) {
    const player = document.createElement('audio');
    player.hidden = true;
    document.body.append(player);
    const primeUrl = URL.createObjectURL(silentWav());
    const cache = new Map();
    let active;

    function applyPlaybackRate(rate = settings().playbackRate) {
        const normalized = normalizePlaybackRate(rate);
        player.defaultPlaybackRate = normalized;
        player.playbackRate = normalized;
    }

    function clipKey(clip, model = resolveModel(settings())) {
        return buildCacheKey(model, clip.voice.voiceId, clip.voice.style, cleanText(clip.text));
    }

    function cached(clip, model = resolveModel(settings())) {
        if (!settings().cacheAudio || !model) return undefined;
        const key = clipKey(clip, model);
        const entry = cache.get(key);
        if (entry) {
            cache.delete(key);
            cache.set(key, entry);
        }
        return entry;
    }

    function release(entry) {
        if (active?.entry === entry) active.revokeOnStop = true;
        else URL.revokeObjectURL(entry.url);
    }

    function clearCache() {
        for (const entry of cache.values()) release(entry);
        cache.clear();
    }

    async function fetchClip(clip, signal, expected = null) {
        const current = settings();
        const apiKey = expected?.apiKey ?? current.apiKey;
        const model = expected?.model ?? resolveModel(current);
        const blob = await synthesize({
            apiKey,
            model,
            text: clip.text,
            voiceId: clip.voice.voiceId,
            style: clip.voice.style,
            signal,
        });
        if (signal?.aborted || !settings().cacheAudio || settings().apiKey !== apiKey || resolveModel(settings()) !== model) {
            return { blob };
        }
        // A simultaneous export or playback can populate the same cache entry.
        const existing = cached(clip, model);
        if (existing) return existing;
        const entry = { blob, url: URL.createObjectURL(blob) };
        cache.set(clipKey(clip, model), entry);
        if (cache.size > CACHE_LIMIT) {
            const oldest = cache.keys().next().value;
            const evicted = cache.get(oldest);
            cache.delete(oldest);
            release(evicted);
        }
        return entry;
    }

    function stop(reason = 'stop') {
        if (!active) return;
        const previous = active;
        active = undefined;
        previous.controller?.abort();
        previous.prefetchController?.abort();
        player.pause();
        player.loop = false;
        player.removeAttribute('src');
        player.load();
        if (previous.revokeOnStop && previous.entry?.url) URL.revokeObjectURL(previous.entry.url);
        previous.setStatus('idle');
        previous.onEnd?.({ reason });
    }

    function fail(run, error) {
        if (active !== run) return;
        stop('error');
        run.setStatus('error');
        run.onError(error);
    }

    function prefetchNext(run, nextIndex) {
        if (active !== run || !run.queue || nextIndex >= run.segments.length) return;
        const segment = run.segments[nextIndex];
        if (!segment?.voice) return;
        if (run.blobs.has(nextIndex) || cached(segment, run.model)) return;
        if (run.prefetchIndex === nextIndex && run.prefetchPromise) return;
        run.prefetchController?.abort();
        const controller = new AbortController();
        run.prefetchController = controller;
        run.prefetchIndex = nextIndex;
        run.prefetchPromise = fetchClip(segment, controller.signal, { apiKey: run.apiKey, model: run.model })
            .then(entry => {
                if (active === run && entry?.blob) run.blobs.set(nextIndex, entry.blob);
                return { entry };
            })
            .catch(error => ({ error }));
    }

    function start(run, entry) {
        if (run.revokeOnStop && run.entry?.url && run.entry !== entry) {
            URL.revokeObjectURL(run.entry.url);
        }
        run.revokeOnStop = !entry.url;
        run.entry = entry.url ? entry : { ...entry, url: URL.createObjectURL(entry.blob) };
        player.loop = false;
        applyPlaybackRate();
        player.src = run.entry.url;
        applyPlaybackRate();
        player.play().then(() => {
            if (active === run) {
                applyPlaybackRate();
                run.setStatus('playing');
                if (run.queue) {
                    run.onProgress?.({
                        index: run.index,
                        total: run.segments.length,
                        speaker: run.segments[run.index].speaker,
                        status: 'playing',
                    });
                    prefetchNext(run, run.index + 1);
                }
            }
        }).catch(() => fail(run, new Error('เล่นเสียงไม่ได้ · แตะเพื่อลองใหม่')));
    }

    function playQueueSegment(run, index) {
        if (active !== run || run.index !== index) return;
        const segment = run.segments[index];
        if (!segment?.voice) {
            fail(run, new Error('ยังไม่มีเสียงในคลัง · เพิ่มเสียงในหน้าตั้งค่า Auralis'));
            return;
        }
        if (resolveModel(settings()) !== run.model || settings().apiKey !== run.apiKey) {
            stop('stop');
            return;
        }
        run.setStatus('loading');
        run.onProgress?.({
            index,
            total: run.segments.length,
            speaker: segment.speaker,
            status: 'loading',
        });

        const entry = cached(segment, run.model);
        if (entry) {
            if (run.prefetchIndex === index) {
                run.prefetchIndex = -1;
                run.prefetchPromise = null;
                run.prefetchController = null;
            }
            run.blobs.set(index, entry.blob);
            start(run, entry);
            return;
        }
        const savedBlob = run.blobs.get(index);
        if (savedBlob) {
            if (run.prefetchIndex === index) {
                run.prefetchIndex = -1;
                run.prefetchPromise = null;
                run.prefetchController = null;
            }
            start(run, { blob: savedBlob });
            return;
        }

        if (run.revokeOnStop && run.entry?.url) URL.revokeObjectURL(run.entry.url);
        run.entry = undefined;
        run.revokeOnStop = false;
        // Keep the single <audio> element active on iOS while waiting for the next clip.
        player.loop = true;
        player.src = primeUrl;
        player.play().catch(() => {});

        let promise;
        if (run.prefetchIndex === index && run.prefetchPromise) {
            const pending = run.prefetchPromise;
            const prefetchCtrl = run.prefetchController;
            run.prefetchIndex = -1;
            run.prefetchPromise = null;
            run.prefetchController = null;
            if (prefetchCtrl) run.controller = prefetchCtrl;
            promise = pending.then(result => {
                if (active !== run || run.index !== index) throw abortError();
                if (result?.entry) return result.entry;
                if (result?.error && result.error.name !== 'AbortError') throw result.error;
                run.controller = new AbortController();
                return fetchClip(segment, run.controller.signal, { apiKey: run.apiKey, model: run.model });
            });
        } else {
            promise = fetchClip(segment, run.controller.signal, { apiKey: run.apiKey, model: run.model });
        }

        promise.then(fresh => {
            if (active !== run || run.index !== index) return;
            if (resolveModel(settings()) !== run.model || settings().apiKey !== run.apiKey) {
                stop('stop');
                return;
            }
            run.blobs.set(index, fresh.blob);
            start(run, fresh);
        }).catch(error => {
            if (active !== run || run.index !== index) return;
            if (error?.name === 'AbortError') return;
            fail(run, error);
        });
    }

    function advanceQueue(run) {
        if (active !== run) return;
        const nextIndex = run.index + 1;
        if (nextIndex >= run.segments.length) {
            stop('ended');
            return;
        }
        run.controller = new AbortController();
        run.index = nextIndex;
        playQueueSegment(run, nextIndex);
    }

    player.addEventListener('ended', () => {
        if (!player.ended || !active?.entry) return;
        if (active.queue) advanceQueue(active);
        else stop('ended');
    });
    player.addEventListener('error', () => {
        if (active?.entry && player.error) fail(active, new Error('เปิดไฟล์เสียงไม่ได้ · ลองใหม่'));
    });

    function play(clip, { target, setStatus = () => {}, onError }) {
        const current = settings();
        const apiKey = current.apiKey;
        const model = resolveModel(current);
        const key = model ? clipKey(clip, model) : '';
        if (active && !active.queue && active.target === target && active.key === key) {
            stop();
            return;
        }
        stop();
        const run = { target, key, setStatus, onError, controller: new AbortController() };
        active = run;
        if (!model) {
            fail(run, new Error(MISSING_MODEL_ERROR));
            return;
        }
        setStatus('loading');
        const entry = cached(clip, model);
        if (entry) {
            start(run, entry);
            return;
        }

        // Play a silent WAV on the same player while the tap still has user activation.
        player.loop = true;
        player.src = primeUrl;
        player.play().catch(() => {});
        fetchClip(clip, run.controller.signal, { apiKey, model }).then(fresh => {
            if (active !== run) return;
            if (resolveModel(settings()) !== model || settings().apiKey !== apiKey) {
                stop();
                return;
            }
            start(run, fresh);
        }).catch(error => {
            if (error?.name === 'AbortError') return;
            fail(run, error);
        });
    }

    function playQueue(segments, { target, setStatus = () => {}, onProgress = () => {}, onError = () => {}, onEnd = () => {} }) {
        if (active?.queue && active.target === target) {
            stop();
            return false;
        }
        stop();
        const list = Array.isArray(segments) ? segments : [];
        const current = settings();
        const apiKey = current.apiKey;
        const model = resolveModel(current);
        const run = {
            queue: true,
            target,
            segments: list,
            index: 0,
            apiKey,
            model,
            blobs: new Map(),
            setStatus,
            onProgress,
            onError,
            onEnd,
            controller: new AbortController(),
            prefetchController: null,
            prefetchIndex: -1,
            prefetchPromise: null,
        };
        active = run;
        if (!list.length) {
            fail(run, new Error('ไม่มีข้อความให้อ่าน'));
            return false;
        }
        if (!model) {
            fail(run, new Error(MISSING_MODEL_ERROR));
            return false;
        }
        playQueueSegment(run, 0);
        return active === run;
    }

    function skipNext() {
        if (!active?.queue) return false;
        const run = active;
        const nextIndex = run.index + 1;
        if (nextIndex >= run.segments.length) {
            stop('ended');
            return false;
        }
        run.controller?.abort();
        if (run.prefetchIndex !== nextIndex) {
            run.prefetchController?.abort();
            run.prefetchController = null;
            run.prefetchIndex = -1;
            run.prefetchPromise = null;
        }
        run.controller = new AbortController();
        player.pause();
        run.index = nextIndex;
        playQueueSegment(run, nextIndex);
        return true;
    }

    async function getBlob(clip, signal) {
        const model = resolveModel(settings());
        if (!model) throw new Error(MISSING_MODEL_ERROR);
        return (cached(clip, model) ?? await fetchClip(clip, signal)).blob;
    }

    async function getQueueBlobs(segments, { signal, onProgress } = {}) {
        const list = Array.isArray(segments) ? segments : [];
        if (!list.length) throw new Error('ไม่มีข้อความให้อ่าน');
        const initial = settings();
        const apiKey = initial.apiKey;
        const model = resolveModel(initial);
        if (!model) throw new Error(MISSING_MODEL_ERROR);

        const blobs = [];
        for (let i = 0; i < list.length; i++) {
            if (signal?.aborted) throw abortError();
            const segment = list[i];
            onProgress?.({ index: i, total: list.length });

            let blob;
            const matchingRun = active?.queue && active.segments === list && active.model === model && active.apiKey === apiKey
                ? active
                : null;
            if (matchingRun) {
                blob = matchingRun.blobs.get(i);
                if (!blob && matchingRun.prefetchIndex === i && matchingRun.prefetchPromise) {
                    const prefetched = await matchingRun.prefetchPromise;
                    if (signal?.aborted) throw abortError();
                    if (prefetched?.entry?.blob) {
                        blob = prefetched.entry.blob;
                        matchingRun.blobs.set(i, blob);
                    }
                }
            }
            if (!blob) {
                const hit = cached(segment, model);
                if (hit) {
                    blob = hit.blob;
                } else {
                    const fresh = await fetchClip(segment, signal, { apiKey, model });
                    if (signal?.aborted) throw abortError();
                    blob = fresh.blob;
                }
                if (active?.queue && active.segments === list && active.model === model && active.apiKey === apiKey) {
                    active.blobs.set(i, blob);
                }
            }

            const latest = settings();
            const currentModel = resolveModel(latest);
            if (currentModel !== model) {
                throw new Error(currentModel ? 'เปลี่ยนโมเดลแล้ว · แตะส่งออกอีกครั้ง' : MISSING_MODEL_ERROR);
            }
            if (latest.apiKey !== apiKey) {
                throw new Error('เปลี่ยน API Key แล้ว · แตะส่งออกอีกครั้ง');
            }
            blobs.push(blob);
        }
        return { blobs, model, apiKey };
    }

    return {
        play,
        playQueue,
        skipNext,
        stop,
        clearCache,
        getBlob,
        getQueueBlobs,
        setPlaybackRate: applyPlaybackRate,
        isQueueActive: () => !!active?.queue,
        cachedBlob: clip => cached(clip)?.blob,
    };
}

export async function exportWav(blob, speaker) {
    const filename = wavFilename(speaker);
    const file = new File([blob], filename, { type: 'audio/wav' });
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
        || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (ios && navigator.canShare?.({ files: [file] })) {
        if (navigator.userActivation?.isActive === false) return false;
        try {
            await navigator.share({ files: [file], title: filename });
        } catch (error) {
            if (error.name === 'NotAllowedError') return false;
            if (error.name !== 'AbortError') throw error;
        }
        return true;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.hidden = true;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return true;
}
