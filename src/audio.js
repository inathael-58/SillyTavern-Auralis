import { synthesize } from './api.js';
import { buildCacheKey, cleanText, normalizePlaybackRate, resolveModel, wavFilename } from './lib.js';

const CACHE_LIMIT = 40;
const MISSING_MODEL_ERROR = 'ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ';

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

    async function fetchClip(clip, signal) {
        const current = settings();
        const apiKey = current.apiKey;
        const model = resolveModel(current);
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

    function stop() {
        if (!active) return;
        const previous = active;
        active = undefined;
        previous.controller.abort();
        player.pause();
        player.loop = false;
        player.removeAttribute('src');
        player.load();
        if (previous.revokeOnStop) URL.revokeObjectURL(previous.entry.url);
        previous.setStatus('idle');
    }

    function fail(run, error) {
        if (active !== run) return;
        stop();
        run.setStatus('error');
        run.onError(error);
    }

    function start(run, entry) {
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
            }
        }).catch(() => fail(run, new Error('เล่นเสียงไม่ได้ · แตะเพื่อลองใหม่')));
    }

    player.addEventListener('ended', () => {
        if (player.ended) stop();
    });
    player.addEventListener('error', () => {
        if (active?.entry && player.error) fail(active, new Error('เปิดไฟล์เสียงไม่ได้ · ลองใหม่'));
    });

    function play(clip, { target, setStatus = () => {}, onError }) {
        const current = settings();
        const apiKey = current.apiKey;
        const model = resolveModel(current);
        const key = model ? clipKey(clip, model) : '';
        if (active?.target === target && active.key === key) {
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
        fetchClip(clip, run.controller.signal).then(fresh => {
            if (active !== run) return;
            if (resolveModel(settings()) !== model || settings().apiKey !== apiKey) {
                stop();
                return;
            }
            start(run, fresh);
        }).catch(error => fail(run, error));
    }

    async function getBlob(clip, signal) {
        const model = resolveModel(settings());
        if (!model) throw new Error(MISSING_MODEL_ERROR);
        return (cached(clip, model) ?? await fetchClip(clip, signal)).blob;
    }

    return {
        play,
        stop,
        clearCache,
        getBlob,
        setPlaybackRate: applyPlaybackRate,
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
