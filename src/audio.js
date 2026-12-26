import { synthesize } from './api.js';
import {
    NO_TEXT_AFTER_OOC_ERROR,
    NO_TEXT_ERROR,
    buildCacheKey,
    chunkText,
    cleanText,
    expandSegments,
    normalizePlaybackRate,
    resolveModel,
    stitchWavBuffers,
    wavFilename,
} from './lib.js';

const CACHE_LIMIT = 40;
const MISSING_MODEL_ERROR = 'ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ';

function abortError() {
    return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function waitWithSignal(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            value => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            error => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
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
    const activeExports = new Set();
    let active;

    function applyPlaybackRate(rate = settings().playbackRate) {
        const normalized = normalizePlaybackRate(rate);
        player.defaultPlaybackRate = normalized;
        player.playbackRate = normalized;
    }

    function buildQueueKey(segments, model, apiKey) {
        return JSON.stringify([
            model,
            apiKey,
            segments.map(segment => [
                segment.voice?.voiceId ?? '',
                segment.voice?.style ?? '',
                cleanText(segment.text),
            ]),
        ]);
    }

    function clipKey(clip, model = resolveModel(settings()), stripOoc = !!settings().stripOocBlocks) {
        return buildCacheKey(model, clip.voice.voiceId, clip.voice.style, cleanText(clip.text, { stripOoc }));
    }

    function cached(clip, model = resolveModel(settings()), stripOoc = !!settings().stripOocBlocks) {
        if (!settings().cacheAudio || !model) return undefined;
        const key = clipKey(clip, model, stripOoc);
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
        const stripOoc = expected?.stripOoc ?? !!current.stripOocBlocks;
        const cleaned = cleanText(clip.text, { stripOoc });
        const normalizedClip = { ...clip, text: cleaned };
        const blob = await synthesize({
            apiKey,
            model,
            text: cleaned,
            voiceId: clip.voice.voiceId,
            style: clip.voice.style,
            signal,
        });
        if (signal?.aborted || !settings().cacheAudio || settings().apiKey !== apiKey || resolveModel(settings()) !== model) {
            return { blob };
        }
        // A simultaneous export or playback can populate the same cache entry.
        const existing = cached(normalizedClip, model, false);
        if (existing) return existing;
        const entry = { blob, url: URL.createObjectURL(blob) };
        cache.set(clipKey(normalizedClip, model, false), entry);
        if (cache.size > CACHE_LIMIT) {
            const oldest = cache.keys().next().value;
            const evicted = cache.get(oldest);
            cache.delete(oldest);
            release(evicted);
        }
        return entry;
    }

    function abortIfUnused(run, index, record) {
        if (!record.playbackOwned && record.exportRefs === 0) {
            record.controller.abort();
            if (run.inflight.get(index) === record) run.inflight.delete(index);
        }
    }

    function startSegmentFetch(run, index, { playback = false } = {}) {
        const existing = run.inflight.get(index);
        if (existing) {
            if (playback) existing.playbackOwned = true;
            return existing;
        }
        const segment = run.segments[index];
        const controller = new AbortController();
        const record = { controller, playbackOwned: playback, exportRefs: 0, promise: null };
        record.promise = fetchClip(segment, controller.signal, {
            apiKey: run.apiKey,
            model: run.model,
            stripOoc: false,
        })
            .then(entry => {
                if (controller.signal.aborted) return { error: abortError() };
                if (entry?.blob) run.blobs.set(index, entry.blob);
                return { entry };
            })
            .catch(error => ({ error }))
            .finally(() => {
                if (run.inflight.get(index) === record) run.inflight.delete(index);
            });
        run.inflight.set(index, record);
        return record;
    }

    function stop(reason = 'stop') {
        if (reason !== 'ended') {
            for (const exp of [...activeExports]) {
                exp.controller.abort();
                if (exp.run) {
                    for (const [idx, record] of [...exp.run.inflight.entries()]) {
                        record.playbackOwned = false;
                        record.controller.abort();
                        exp.run.inflight.delete(idx);
                    }
                }
            }
        }
        if (!active) return;
        const previous = active;
        active = undefined;
        previous.playToken += 1;
        previous.controller?.abort();
        for (const [idx, record] of [...(previous.inflight?.entries() ?? [])]) {
            record.playbackOwned = false;
            if (reason === 'ended') {
                abortIfUnused(previous, idx, record);
            } else {
                record.controller.abort();
                previous.inflight.delete(idx);
            }
        }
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
        if (run.blobs.has(nextIndex) || cached(segment, run.model, false) || run.inflight.has(nextIndex)) return;
        startSegmentFetch(run, nextIndex, { playback: true });
    }

    function start(run, entry) {
        const token = ++run.playToken;
        const segmentIndex = run.index;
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
            if (active !== run || run.playToken !== token || (run.queue && run.index !== segmentIndex)) return;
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
        }).catch(() => {
            if (active !== run || run.playToken !== token || (run.queue && run.index !== segmentIndex)) return;
            fail(run, new Error('เล่นเสียงไม่ได้ · แตะเพื่อลองใหม่'));
        });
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

        const entry = cached(segment, run.model, false);
        if (entry) {
            run.blobs.set(index, entry.blob);
            start(run, entry);
            return;
        }
        const savedBlob = run.blobs.get(index);
        if (savedBlob) {
            start(run, { blob: savedBlob });
            return;
        }

        run.playToken += 1;
        if (run.revokeOnStop && run.entry?.url) URL.revokeObjectURL(run.entry.url);
        run.entry = undefined;
        run.revokeOnStop = false;
        // Keep the single <audio> element active on iOS while waiting for the next clip.
        player.loop = true;
        player.src = primeUrl;
        player.play().catch(() => {});

        const record = startSegmentFetch(run, index, { playback: true });
        record.promise.then(result => {
            if (active !== run || run.index !== index) return;
            if (result?.entry) {
                if (resolveModel(settings()) !== run.model || settings().apiKey !== run.apiKey) {
                    stop('stop');
                    return;
                }
                run.blobs.set(index, result.entry.blob);
                start(run, result.entry);
                return;
            }
            if (result?.error?.name === 'AbortError') return;
            fail(run, result?.error ?? new Error('เล่นเสียงไม่ได้ · ลองใหม่'));
        });
    }

    function advanceQueue(run) {
        if (active !== run) return;
        const nextIndex = run.index + 1;
        if (nextIndex >= run.segments.length) {
            stop('ended');
            return;
        }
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

    function play(clip, { target, setStatus = () => {}, onStart, onProgress, onEnd, onError = () => {} }) {
        const current = settings();
        const stripOoc = !!current.stripOocBlocks;
        const raw = cleanText(clip?.text, { stripOoc: false });
        const cleaned = stripOoc ? cleanText(clip?.text, { stripOoc: true }) : raw;
        if (!cleaned) {
            stop();
            setStatus('error');
            onError(new Error(raw && stripOoc ? NO_TEXT_AFTER_OOC_ERROR : NO_TEXT_ERROR));
            return false;
        }
        const chunks = chunkText(cleaned);
        const apiKey = current.apiKey;
        const model = resolveModel(current);
        if (chunks.length > 1) {
            const chunkSegments = chunks.map(chunk => ({ kind: clip.kind ?? 'narr', ...clip, text: chunk }));
            const key = model ? buildCacheKey(model, clip.voice?.voiceId ?? '', clip.voice?.style ?? '', cleaned) : '';
            return playQueue(chunkSegments, {
                target,
                speaker: clip.speaker || 'Narrator',
                key,
                setStatus,
                onStart,
                onProgress,
                onEnd,
                onError,
            });
        }
        const singleClip = { ...clip, text: chunks[0] };
        const key = model ? clipKey(singleClip, model, false) : '';
        if (active && !active.queue && active.target === target && active.key === key) {
            stop();
            return false;
        }
        stop();
        const run = { target, key, playToken: 0, setStatus, onError, controller: new AbortController() };
        active = run;
        if (!model) {
            fail(run, new Error(MISSING_MODEL_ERROR));
            return false;
        }
        setStatus('loading');
        const entry = cached(singleClip, model, false);
        if (entry) {
            start(run, entry);
            return active === run;
        }

        // Play a silent WAV on the same player while the tap still has user activation.
        player.loop = true;
        player.src = primeUrl;
        player.play().catch(() => {});
        fetchClip(singleClip, run.controller.signal, { apiKey, model, stripOoc: false }).then(fresh => {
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
        return active === run;
    }

    function playQueue(segments, {
        target,
        speaker,
        key,
        setStatus = () => {},
        onStart,
        onProgress = () => {},
        onError = () => {},
        onEnd = () => {},
    }) {
        if (active?.queue && active.target === target && (key === undefined || active.key === key)) {
            stop();
            return false;
        }
        stop();
        const rawList = Array.isArray(segments) ? segments : [];
        const current = settings();
        const apiKey = current.apiKey;
        const model = resolveModel(current);
        const stripOoc = !!current.stripOocBlocks;
        const list = expandSegments(rawList, { stripOoc });
        const run = {
            queue: true,
            target,
            key,
            queueKey: model ? buildQueueKey(list, model, apiKey) : '',
            sourceSegments: rawList,
            segments: list,
            stripOoc,
            index: 0,
            playToken: 0,
            apiKey,
            model,
            blobs: new Map(),
            inflight: new Map(),
            setStatus,
            onProgress,
            onError,
            onEnd,
        };
        active = run;
        if (!list.length) {
            const hadRaw = stripOoc && expandSegments(rawList, { stripOoc: false }).length > 0;
            fail(run, new Error(hadRaw ? NO_TEXT_AFTER_OOC_ERROR : NO_TEXT_ERROR));
            return false;
        }
        if (!model) {
            fail(run, new Error(MISSING_MODEL_ERROR));
            return false;
        }
        onStart?.({ segments: list, speaker: speaker || list[0]?.speaker || 'Narrator' });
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
        run.playToken += 1;
        for (const [idx, record] of [...run.inflight.entries()]) {
            if (idx !== nextIndex) {
                record.playbackOwned = false;
                abortIfUnused(run, idx, record);
            }
        }
        player.pause();
        run.index = nextIndex;
        playQueueSegment(run, nextIndex);
        return true;
    }

    async function getBlob(clip, signal) {
        const current = settings();
        const stripOoc = !!current.stripOocBlocks;
        const raw = cleanText(clip?.text, { stripOoc: false });
        const cleaned = stripOoc ? cleanText(clip?.text, { stripOoc: true }) : raw;
        if (!cleaned) throw new Error(raw && stripOoc ? NO_TEXT_AFTER_OOC_ERROR : NO_TEXT_ERROR);
        const apiKey = current.apiKey;
        const model = resolveModel(current);
        if (!model) throw new Error(MISSING_MODEL_ERROR);
        const chunks = chunkText(cleaned);
        if (chunks.length === 1) {
            const single = { ...clip, text: chunks[0] };
            return (cached(single, model, false) ?? await fetchClip(single, signal, { apiKey, model, stripOoc: false })).blob;
        }
        const chunkSegments = chunks.map(chunk => ({ kind: clip.kind ?? 'narr', ...clip, text: chunk }));
        const { blobs } = await getQueueBlobs(chunkSegments, { signal });
        if (signal?.aborted) throw abortError();
        const buffers = await Promise.all(blobs.map(blob => blob.arrayBuffer()));
        if (signal?.aborted) throw abortError();
        const latest = settings();
        const currentModel = resolveModel(latest);
        if (currentModel !== model) {
            throw new Error(currentModel ? 'เปลี่ยนโมเดลแล้ว · แตะส่งออกอีกครั้ง' : MISSING_MODEL_ERROR);
        }
        if (latest.apiKey !== apiKey) {
            throw new Error('เปลี่ยน API Key แล้ว · แตะส่งออกอีกครั้ง');
        }
        return stitchWavBuffers(buffers, 180);
    }

    async function getQueueBlobs(segments, { signal, onProgress } = {}) {
        const rawList = Array.isArray(segments) ? segments : [];
        const initial = settings();
        const apiKey = initial.apiKey;
        const model = resolveModel(initial);
        const stripOoc = !!initial.stripOocBlocks;
        const list = active?.queue
            && active.segments === rawList
            && active.model === model
            && active.apiKey === apiKey
            && active.stripOoc === stripOoc
            ? rawList
            : expandSegments(rawList, { stripOoc });
        if (!list.length) {
            const hadRaw = stripOoc && expandSegments(rawList, { stripOoc: false }).length > 0;
            throw new Error(hadRaw ? NO_TEXT_AFTER_OOC_ERROR : NO_TEXT_ERROR);
        }
        if (!model) throw new Error(MISSING_MODEL_ERROR);

        const queueKey = buildQueueKey(list, model, apiKey);
        const matchesRun = candidate => Boolean(
            candidate?.queue
            && candidate.model === model
            && candidate.apiKey === apiKey
            && (candidate.segments === list || candidate.queueKey === queueKey),
        );

        const exportController = new AbortController();
        const onCallerAbort = () => exportController.abort();
        if (signal) {
            if (signal.aborted) exportController.abort();
            else signal.addEventListener('abort', onCallerAbort, { once: true });
        }

        // Pin the active queue only for this export so finished queues never retain blobs in memory.
        const pinnedRun = matchesRun(active) ? active : null;
        const exportEntry = { controller: exportController, run: pinnedRun };
        activeExports.add(exportEntry);

        try {
            const blobs = [];
            for (let i = 0; i < list.length; i++) {
                if (exportController.signal.aborted) throw abortError();
                const segment = list[i];
                onProgress?.({ index: i, total: list.length });

                const run = pinnedRun ?? (matchesRun(active) ? active : null);
                if (run && !exportEntry.run) exportEntry.run = run;

                let blob = run?.blobs.get(i) ?? cached(segment, model, false)?.blob;
                if (!blob && run) {
                    const inflight = run.inflight.get(i);
                    if (inflight) {
                        inflight.exportRefs += 1;
                        let result;
                        try {
                            result = await waitWithSignal(inflight.promise, exportController.signal);
                        } finally {
                            inflight.exportRefs -= 1;
                            abortIfUnused(run, i, inflight);
                        }
                        if (exportController.signal.aborted) throw abortError();
                        if (result?.entry?.blob) {
                            blob = result.entry.blob;
                            run.blobs.set(i, blob);
                        } else if (result?.error && result.error.name !== 'AbortError') {
                            throw result.error;
                        }
                    }
                }
                if (!blob) {
                    const hit = cached(segment, model, false);
                    if (hit) {
                        blob = hit.blob;
                    } else if (run) {
                        const record = startSegmentFetch(run, i, { playback: false });
                        record.exportRefs += 1;
                        let result;
                        try {
                            result = await waitWithSignal(record.promise, exportController.signal);
                        } finally {
                            record.exportRefs -= 1;
                            abortIfUnused(run, i, record);
                        }
                        if (exportController.signal.aborted) throw abortError();
                        if (result?.entry?.blob) blob = result.entry.blob;
                        else throw (result?.error ?? new Error('เตรียมไฟล์เสียงไม่สำเร็จ · ลองใหม่'));
                    } else {
                        const fresh = await fetchClip(segment, exportController.signal, {
                            apiKey,
                            model,
                            stripOoc: false,
                        });
                        if (exportController.signal.aborted) throw abortError();
                        blob = fresh.blob;
                    }
                    if (run) run.blobs.set(i, blob);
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
        } finally {
            activeExports.delete(exportEntry);
            signal?.removeEventListener('abort', onCallerAbort);
        }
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
        cachedBlob: clip => {
            const stripOoc = !!settings().stripOocBlocks;
            const cleaned = cleanText(clip?.text, { stripOoc });
            if (!cleaned || chunkText(cleaned).length !== 1) return undefined;
            return cached({ ...clip, text: cleaned }, resolveModel(settings()), false)?.blob;
        },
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
