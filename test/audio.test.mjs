import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAudio } from '../src/audio.js';
import { CUSTOM_MODEL_VALUE, DEFAULT_MODEL } from '../src/lib.js';

function createAudioHarness(t, { fetchImpl, playImpl, onPause } = {}) {
    const originalDocument = globalThis.document;
    const originalFetch = globalThis.fetch;
    const listeners = new Map();
    const player = {
        hidden: false,
        loop: false,
        src: '',
        playbackRate: 1,
        defaultPlaybackRate: 1,
        ended: false,
        error: null,
        pause() {
            onPause?.(this);
        },
        load() {},
        removeAttribute(name) {
            if (name === 'src') this.src = '';
        },
        addEventListener(type, fn) {
            listeners.set(type, fn);
        },
        emitEnded() {
            this.ended = true;
            listeners.get('ended')?.();
            this.ended = false;
        },
        play() {
            return playImpl ? playImpl(this) : Promise.resolve();
        },
    };
    const fetchCalls = [];
    const sampleAudio = Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64');

    globalThis.document = {
        createElement(tag) {
            assert.equal(tag, 'audio');
            return player;
        },
        body: { append() {} },
    };
    globalThis.fetch = async (url, options) => {
        const entry = { url: String(url), body: JSON.parse(options.body), signal: options.signal };
        fetchCalls.push(entry);
        if (fetchImpl) return fetchImpl(entry, fetchCalls.length - 1);
        return {
            ok: true,
            status: 200,
            async json() {
                return { outputs: [{ type: 'audio', data: sampleAudio, mime_type: 'audio/L16;codec=pcm;rate=24000' }] };
            },
        };
    };

    t.after(() => {
        globalThis.document = originalDocument;
        globalThis.fetch = originalFetch;
    });

    return { player, fetchCalls };
}

test('empty custom model bypasses default-model cache and reports missing model on play/export', async t => {
    const { fetchCalls } = createAudioHarness(t);
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
    };
    const audio = createAudio(() => settings);
    const clip = { text: 'สวัสดี', voice: { voiceId: 'Charon', style: '' } };

    // Populate cache under DEFAULT_MODEL.
    const defaultBlob = await audio.getBlob(clip);
    assert.ok(defaultBlob instanceof Blob);
    assert.equal(fetchCalls.length, 1);
    assert.ok(audio.cachedBlob(clip));

    // Switch to blank custom model: cache lookup, export, and play must all fail instead of serving DEFAULT_MODEL.
    settings.model = CUSTOM_MODEL_VALUE;
    settings.customModel = '   ';
    assert.equal(audio.cachedBlob(clip), undefined);
    await assert.rejects(() => audio.getBlob(clip), /ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ/);

    const statuses = [];
    const errors = [];
    audio.play(clip, {
        target: {},
        setStatus: status => statuses.push(status),
        onError: error => errors.push(error.message),
    });
    assert.equal(fetchCalls.length, 1);
    assert.equal(statuses.at(-1), 'error');
    assert.match(errors[0], /ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ/);
});

test('cache keeps clips distinct when style and text contain delimiter characters', async t => {
    const { fetchCalls } = createAudioHarness(t);
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
    };
    const audio = createAudio(() => settings);
    const first = { text: 'สวัสดี', voice: { voiceId: 'Charon', style: 'นุ่มนวล::ช้า' } };
    const second = { text: 'ช้า::สวัสดี', voice: { voiceId: 'Charon', style: 'นุ่มนวล' } };

    await audio.getBlob(first);
    assert.equal(fetchCalls.length, 1);
    assert.equal(audio.cachedBlob(second), undefined);

    await audio.getBlob(second);
    assert.equal(fetchCalls.length, 2);
});

test('re-clicking the same preview button replays immediately when style changes, and stops when unchanged', async t => {
    const { fetchCalls } = createAudioHarness(t);
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
    };
    const audio = createAudio(() => settings);
    const button = {};
    const statuses = [];
    const errors = [];
    const playClip = style => audio.play(
        { text: 'สวัสดี', voice: { voiceId: 'Charon', style } },
        {
            target: button,
            setStatus: status => statuses.push(status),
            onError: error => errors.push(error),
        },
    );

    playClip('นุ่มนวล');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(errors.length, 0);
    assert.equal(fetchCalls.length, 1);
    assert.equal(statuses.at(-1), 'playing');

    // Change style and click the same preview button once: must replay immediately with the new style.
    playClip('กระซิบ');
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(errors.length, 0);
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].body.input[0].content[0].annotations[0].style, 'กระซิบ');
    assert.equal(statuses.at(-1), 'playing');

    // Click the same preview button again with the same style: must toggle stop.
    playClip('กระซิบ');
    assert.equal(fetchCalls.length, 2);
    assert.equal(statuses.at(-1), 'idle');
});

test('playQueue plays segments sequentially, prefetches next clip, and skips without double-fetching', async t => {
    const deferred = [];
    const sampleAudio = Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64');
    const { player, fetchCalls } = createAudioHarness(t, {
        fetchImpl: entry => new Promise((resolve, reject) => {
            entry.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
            deferred.push(() => resolve({
                ok: true,
                status: 200,
                async json() {
                    return { outputs: [{ type: 'audio', data: sampleAudio, mime_type: 'audio/L16;codec=pcm;rate=24000' }] };
                },
            }));
        }),
    });
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
    };
    const audio = createAudio(() => settings);
    const segments = [
        { kind: 'narr', text: 'ท่อนหนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'ท่อนสอง', speaker: 'มีนา', voice: { voiceId: 'Kore', style: 'นุ่มนวล' } },
        { kind: 'narr', text: 'ท่อนสาม', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
    ];
    const events = [];
    const endedReasons = [];
    const target = {};

    assert.equal(audio.playQueue(segments, {
        target,
        onProgress: progress => events.push(`${progress.index}:${progress.status}:${progress.speaker}`),
        onEnd: ({ reason }) => endedReasons.push(reason),
        onError: error => { throw error; },
    }), true);
    assert.equal(audio.isQueueActive(), true);
    assert.equal(fetchCalls.length, 1);

    // Resolve segment 0 -> starts playing and immediately prefetches segment 1.
    deferred[0]();
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].body.input[0].content[0].text, 'ท่อนสอง');
    assert.equal(events.at(-1), '0:playing:Narrator');

    // Skip to segment 1 while prefetch is still in flight -> must reuse prefetch without issuing a 3rd call.
    assert.equal(audio.skipNext(), true);
    assert.equal(fetchCalls.length, 2);
    assert.equal(events.at(-1), '1:loading:มีนา');

    // Resolve segment 1 -> starts playing and prefetches segment 2.
    deferred[1]();
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(fetchCalls.length, 3);
    assert.equal(fetchCalls[2].body.input[0].content[0].text, 'ท่อนสาม');
    assert.equal(events.at(-1), '1:playing:มีนา');

    // Stop while segment 2 is prefetching -> aborts prefetch controller cleanly.
    const prefetchSignal = fetchCalls[2].signal;
    audio.stop();
    assert.equal(prefetchSignal.aborted, true);
    assert.equal(audio.isQueueActive(), false);
    assert.deepEqual(endedReasons, ['stop']);

    // Playing through to natural end triggers onEnd({ reason: 'ended' }).
    const twoSegments = segments.slice(0, 2);
    assert.equal(audio.playQueue(twoSegments, {
        target,
        onEnd: ({ reason }) => endedReasons.push(reason),
        onError: error => { throw error; },
    }), true);
    await new Promise(resolve => setTimeout(resolve, 10));
    player.emitEnded();
    await new Promise(resolve => setTimeout(resolve, 10));
    player.emitEnded();
    assert.equal(audio.isQueueActive(), false);
    assert.deepEqual(endedReasons, ['stop', 'ended']);
});

test('skipNext while player.play() is pending ignores stale rejection and keeps the next segment playing', async t => {
    let pendingReject;
    let clipPlayCalls = 0;
    const { player } = createAudioHarness(t, {
        playImpl(audioEl) {
            // Let silent priming play resolve immediately; defer the first real clip's play().
            if (audioEl.loop) return Promise.resolve();
            clipPlayCalls += 1;
            if (clipPlayCalls === 1) {
                return new Promise((_resolve, reject) => {
                    pendingReject = reject;
                });
            }
            return Promise.resolve();
        },
        onPause() {
            if (pendingReject) {
                const reject = pendingReject;
                pendingReject = null;
                reject(Object.assign(new Error('Interrupted by pause'), { name: 'AbortError' }));
            }
        },
    });
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
    };
    const audio = createAudio(() => settings);
    const segments = [
        { kind: 'narr', text: 'ท่อนแรก', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'ท่อนถัดไป', speaker: 'มีนา', voice: { voiceId: 'Kore', style: '' } },
    ];
    const events = [];
    const errors = [];
    const endedReasons = [];

    audio.playQueue(segments, {
        target: {},
        onProgress: progress => events.push(`${progress.index}:${progress.status}`),
        onEnd: ({ reason }) => endedReasons.push(reason),
        onError: error => errors.push(error),
    });
    // Wait for segment 0 fetch to complete and enter pending player.play().
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(clipPlayCalls, 1);

    // Skipping triggers pause() -> rejects segment 0's pending play(); queue must stay alive on segment 1.
    assert.equal(audio.skipNext(), true);
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(errors.length, 0);
    assert.equal(audio.isQueueActive(), true);
    assert.equal(events.at(-1), '1:playing');

    player.emitEnded();
    assert.equal(audio.isQueueActive(), false);
    assert.deepEqual(endedReasons, ['ended']);
});

test('skipNext while export awaits a clip in response.json() keeps the shared fetch alive without errors or refetch', async t => {
    const sampleAudio = Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64');
    let resolveJson0;
    const { fetchCalls } = createAudioHarness(t, {
        fetchImpl: (entry, callIndex) => Promise.resolve({
            ok: true,
            status: 200,
            json: () => new Promise((resolve, reject) => {
                entry.signal?.addEventListener('abort', () => reject(new TypeError('terminated')));
                const payload = { outputs: [{ type: 'audio', data: sampleAudio, mime_type: 'audio/L16;codec=pcm;rate=24000' }] };
                if (callIndex === 0) resolveJson0 = () => resolve(payload);
                else resolve(payload);
            }),
        }),
    });
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: false,
    };
    const audio = createAudio(() => settings);
    const segments = [
        { kind: 'narr', text: 'หนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'สอง', speaker: 'มีนา', voice: { voiceId: 'Kore', style: '' } },
    ];
    const events = [];

    audio.playQueue(segments, {
        target: {},
        onProgress: progress => events.push(`${progress.index}:${progress.status}`),
        onError: error => { throw error; },
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fetchCalls.length, 1);

    // Export joins segment 0 while response.json() is still pending.
    const exportPromise = audio.getQueueBlobs(segments);
    await new Promise(resolve => setTimeout(resolve, 5));

    // Skip to segment 1 while segment 0 is still reading response.json().
    assert.equal(audio.skipNext(), true);
    assert.equal(fetchCalls[0].signal.aborted, false);
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(events.at(-1), '1:playing');
    assert.equal(fetchCalls.length, 2);

    // Finish reading segment 0's response.json() -> export finishes cleanly with 2 total fetches.
    resolveJson0();
    const { blobs } = await exportPromise;
    assert.equal(blobs.length, 2);
    assert.equal(fetchCalls.length, 2);
});

test('stop after queue ends aborts pending export fetches and prevents late cache insertion', async t => {
    const sampleAudio = Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64');
    let resolveSeg0;
    const { player, fetchCalls } = createAudioHarness(t, {
        fetchImpl: (entry, callIndex) => new Promise((resolve, reject) => {
            const payload = {
                ok: true,
                status: 200,
                async json() {
                    return { outputs: [{ type: 'audio', data: sampleAudio, mime_type: 'audio/L16;codec=pcm;rate=24000' }] };
                },
            };
            if (callIndex === 0) {
                resolveSeg0 = () => resolve(payload);
                entry.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
                return;
            }
            resolve(payload);
        }),
    });
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
    };
    const audio = createAudio(() => settings);
    const segments = [
        { kind: 'narr', text: 'ท่อนแรกที่ค้าง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'ท่อนสุดท้าย', speaker: 'มีนา', voice: { voiceId: 'Kore', style: '' } },
    ];

    audio.playQueue(segments, { target: {}, onError: error => { throw error; } });
    const exportController = new AbortController();
    const exportPromise = audio.getQueueBlobs(segments, { signal: exportController.signal });
    await new Promise(resolve => setTimeout(resolve, 5));

    // Skip to last segment while export awaits segment 0, then let playback finish naturally.
    assert.equal(audio.skipNext(), true);
    await new Promise(resolve => setTimeout(resolve, 15));
    player.emitEnded();
    assert.equal(audio.isQueueActive(), false);
    assert.equal(fetchCalls[0].signal.aborted, false);

    // Pressing Stop after queue ended must abort segment 0's in-flight request immediately.
    audio.stop();
    exportController.abort();
    assert.equal(fetchCalls[0].signal.aborted, true);
    await assert.rejects(exportPromise, error => error.name === 'AbortError');

    // Even if a late resolution fires, segment 0 must never enter cache.
    resolveSeg0?.();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(audio.cachedBlob(segments[0]), undefined);
});

test('ended queue without active export does not retain blobs when cacheAudio is off', async t => {
    const { player, fetchCalls } = createAudioHarness(t);
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: false,
    };
    const audio = createAudio(() => settings);
    const segments = [
        { kind: 'narr', text: 'หนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'สอง', speaker: 'มีนา', voice: { voiceId: 'Kore', style: '' } },
    ];

    audio.playQueue(segments, { target: {}, onError: error => { throw error; } });
    await new Promise(resolve => setTimeout(resolve, 15));
    player.emitEnded();
    await new Promise(resolve => setTimeout(resolve, 15));
    player.emitEnded();
    assert.equal(audio.isQueueActive(), false);
    assert.equal(fetchCalls.length, 2);

    // No export was active when queue finished -> blobs were released, so calling getQueueBlobs fetches fresh.
    const { blobs } = await audio.getQueueBlobs(segments);
    assert.equal(blobs.length, 2);
    assert.equal(fetchCalls.length, 4);
});

test('getQueueBlobs keeps access to already-played blobs when queue ends mid-export with cacheAudio off', async t => {
    const sampleAudio = Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64');
    let resolveExportSeg0;
    const { player, fetchCalls } = createAudioHarness(t, {
        fetchImpl: (entry, callIndex) => new Promise((resolve, reject) => {
            entry.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
            const ok = () => resolve({
                ok: true,
                status: 200,
                async json() {
                    return { outputs: [{ type: 'audio', data: sampleAudio, mime_type: 'audio/L16;codec=pcm;rate=24000' }] };
                },
            });
            if (callIndex === 0) {
                // First segment hangs so we can skip it before it resolves.
                return;
            }
            if (callIndex === 2) {
                // Export's fetch for skipped segment 0 waits until after playback ends.
                resolveExportSeg0 = ok;
                return;
            }
            ok();
        }),
    });
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: false,
    };
    const audio = createAudio(() => settings);
    const segments = [
        { kind: 'narr', text: 'ท่อนแรก', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'ท่อนสุดท้าย', speaker: 'มีนา', voice: { voiceId: 'Kore', style: '' } },
    ];

    audio.playQueue(segments, { target: {}, onError: error => { throw error; } });
    // Skip segment 0 so segment 1 fetches and plays.
    assert.equal(audio.skipNext(), true);
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(fetchCalls.length, 2);

    // Start export -> needs segment 0 (callIndex 2), while segment 1 is already in the queue's blobs.
    const exportPromise = audio.getQueueBlobs(segments);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fetchCalls.length, 3);

    // Queue finishes naturally while export is still loading segment 0.
    player.emitEnded();
    assert.equal(audio.isQueueActive(), false);

    // Resolve segment 0 -> export must reuse segment 1's blob instead of fetching a 4th time.
    resolveExportSeg0();
    const { blobs } = await exportPromise;
    assert.equal(blobs.length, 2);
    assert.equal(fetchCalls.length, 3);
});

test('getQueueBlobs shares in-flight fetch for the currently loading segment without duplicate API calls', async t => {
    const deferred = [];
    const sampleAudio = Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64');
    const { fetchCalls } = createAudioHarness(t, {
        fetchImpl: entry => new Promise((resolve, reject) => {
            entry.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
            deferred.push(() => resolve({
                ok: true,
                status: 200,
                async json() {
                    return { outputs: [{ type: 'audio', data: sampleAudio, mime_type: 'audio/L16;codec=pcm;rate=24000' }] };
                },
            }));
        }),
    });
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: false,
    };
    const audio = createAudio(() => settings);
    const segments = [
        { kind: 'narr', text: 'หนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'สอง', speaker: 'มีนา', voice: { voiceId: 'Kore', style: '' } },
    ];

    audio.playQueue(segments, { target: {}, onError: error => { throw error; } });
    assert.equal(fetchCalls.length, 1);

    // Tap export immediately while segment 0 is still loading: must NOT issue a duplicate fetch for segment 0.
    const exportPromise = audio.getQueueBlobs(segments);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fetchCalls.length, 1);

    // Resolve segment 0 -> starts playback + prefetches segment 1, and export reuses segment 1's prefetch too.
    deferred[0]();
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(fetchCalls.length, 2);

    deferred[1]();
    const { blobs } = await exportPromise;
    assert.equal(blobs.length, 2);
    assert.equal(fetchCalls.length, 2);
});

test('getQueueBlobs reuses active queue blobs even when cacheAudio is off and fetches only missing clips', async t => {
    const { fetchCalls } = createAudioHarness(t);
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: false,
    };
    const audio = createAudio(() => settings);
    const segments = [
        { kind: 'narr', text: 'หนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'สอง', speaker: 'มีนา', voice: { voiceId: 'Kore', style: '' } },
        { kind: 'narr', text: 'สาม', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
    ];

    audio.playQueue(segments, { target: {}, onError: error => { throw error; } });
    await new Promise(resolve => setTimeout(resolve, 20));
    // Segment 0 played + segment 1 prefetched = 2 fetches so far.
    assert.equal(fetchCalls.length, 2);

    const { blobs } = await audio.getQueueBlobs(segments);
    assert.equal(blobs.length, 3);
    // Only segment 2 needed a new fetch!
    assert.equal(fetchCalls.length, 3);
    assert.equal(fetchCalls[2].body.input[0].content[0].text, 'สาม');
});

test('long single clip expands into sequential queue with prefetch, toggle, style replay, cache reuse, and stitched WAV export', async t => {
    const deferred = [];
    const sampleAudio = Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64');
    const { player, fetchCalls } = createAudioHarness(t, {
        fetchImpl: entry => new Promise((resolve, reject) => {
            entry.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
            deferred.push(() => resolve({
                ok: true,
                status: 200,
                async json() {
                    return { outputs: [{ type: 'audio', data: sampleAudio, mime_type: 'audio/L16;codec=pcm;rate=24000' }] };
                },
            }));
        }),
    });
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
        stripOocBlocks: true,
    };
    const audio = createAudio(() => settings);
    const longText = 'วันนี้ฝนตกหนักมากในเมืองเก่าเสียงหยดน้ำกระทบหลังคาดังต่อเนื่อง. '.repeat(12).trim();
    assert.ok(longText.length > 450);

    const target = {};
    const started = [];
    const progress = [];
    const ended = [];
    const errors = [];

    assert.equal(audio.play({
        kind: 'narr',
        speaker: 'Narrator',
        text: longText,
        voice: { voiceId: 'Charon', style: 'นุ่มนวล' },
    }, {
        target,
        onStart: session => started.push(session),
        onProgress: info => progress.push(info),
        onEnd: info => ended.push(info.reason),
        onError: error => errors.push(error),
    }), true);

    assert.equal(audio.isQueueActive(), true);
    assert.equal(started.length, 1);
    assert.ok(started[0].segments.length >= 2);
    assert.equal(fetchCalls.length, 1);

    // Resolve chunk 0 -> prefetches chunk 1 automatically.
    deferred[0]();
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(fetchCalls.length, 2);
    assert.equal(progress.at(-1).status, 'playing');

    // Change style on same target -> restarts queue instead of toggling stop.
    assert.equal(audio.play({
        kind: 'narr',
        speaker: 'Narrator',
        text: longText,
        voice: { voiceId: 'Charon', style: 'กระซิบ' },
    }, {
        target,
        onStart: session => started.push(session),
        onEnd: info => ended.push(info.reason),
        onError: error => errors.push(error),
    }), true);
    assert.equal(fetchCalls[1].signal.aborted, true);
    assert.equal(started.length, 2);
    assert.equal(fetchCalls.length, 3);
    assert.equal(fetchCalls[2].body.input[0].content[0].annotations[0].style, 'กระซิบ');

    // Re-tap same target with same style -> toggles stop and aborts active fetch.
    const activeSignal = fetchCalls[2].signal;
    assert.equal(audio.play({
        kind: 'narr',
        speaker: 'Narrator',
        text: longText,
        voice: { voiceId: 'Charon', style: 'กระซิบ' },
    }, { target }), false);
    assert.equal(activeSignal.aborted, true);
    assert.equal(audio.isQueueActive(), false);
    assert.equal(errors.length, 0);

    // Export via getBlob stitches cached chunk 0 + remaining chunks into one valid WAV.
    const exportPromise = audio.getBlob({
        kind: 'narr',
        speaker: 'Narrator',
        text: longText,
        voice: { voiceId: 'Charon', style: 'นุ่มนวล' },
    });
    let exportDone = false;
    exportPromise.finally(() => { exportDone = true; });
    let cursor = 3;
    while (!exportDone) {
        while (cursor < deferred.length) {
            deferred[cursor++]();
        }
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    const stitched = await exportPromise;
    assert.equal(stitched.type, 'audio/wav');
    const out = new Uint8Array(await stitched.arrayBuffer());
    assert.equal(String.fromCharCode(...out.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...out.slice(8, 12)), 'WAVE');
    assert.ok(out.byteLength > 44 + 4);
    assert.ok(player);
});

test('getBlob on long clip honors abort and mid-flight model/apiKey guards', async t => {
    const sampleAudio = Buffer.from([0x10, 0x00, 0x20, 0x00]).toString('base64');
    let resolvePending;
    const { fetchCalls } = createAudioHarness(t, {
        fetchImpl: entry => new Promise((resolve, reject) => {
            entry.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
            resolvePending = () => resolve({
                ok: true,
                status: 200,
                async json() {
                    return { outputs: [{ type: 'audio', data: sampleAudio, mime_type: 'audio/L16;codec=pcm;rate=24000' }] };
                },
            });
        }),
    });
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
        stripOocBlocks: true,
    };
    const audio = createAudio(() => settings);
    const longText = 'ข้อความทดสอบสำหรับการส่งออกหลายท่อนที่ยาวพอให้แบ่งออกเป็นสองช่วงขึ้นไป. '.repeat(12).trim();
    const clip = { kind: 'narr', speaker: 'Narrator', text: longText, voice: { voiceId: 'Charon', style: '' } };

    const controller = new AbortController();
    const abortedExport = audio.getBlob(clip, controller.signal);
    assert.equal(fetchCalls.length, 1);
    controller.abort();
    await assert.rejects(abortedExport, error => error.name === 'AbortError');

    const modelChangeExport = audio.getBlob(clip);
    settings.model = 'gemini-2.5-flash-preview-tts';
    resolvePending();
    await assert.rejects(modelChangeExport, /เปลี่ยนโมเดลแล้ว/);
});

test('pure-OOC clip aborts before calling API when stripOocBlocks is enabled', async t => {
    const { fetchCalls } = createAudioHarness(t);
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        cacheAudio: true,
        stripOocBlocks: true,
    };
    const audio = createAudio(() => settings);
    const clip = { text: '((OOC: จบฉาก))', voice: { voiceId: 'Charon', style: '' } };
    const statuses = [];
    const errors = [];

    assert.equal(audio.play(clip, {
        target: {},
        setStatus: status => statuses.push(status),
        onError: error => errors.push(error.message),
    }), false);
    assert.equal(fetchCalls.length, 0);
    assert.equal(statuses.at(-1), 'error');
    assert.equal(errors[0], 'ไม่มีข้อความให้อ่านหลังข้าม OOC');
    await assert.rejects(() => audio.getBlob(clip), /ไม่มีข้อความให้อ่านหลังข้าม OOC/);
    assert.equal(fetchCalls.length, 0);
});
