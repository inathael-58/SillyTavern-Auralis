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
