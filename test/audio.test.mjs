import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAudio } from '../src/audio.js';
import { CUSTOM_MODEL_VALUE, DEFAULT_MODEL } from '../src/lib.js';

function createAudioHarness(t) {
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
        pause() {},
        load() {},
        removeAttribute(name) {
            if (name === 'src') this.src = '';
        },
        addEventListener(type, fn) {
            listeners.set(type, fn);
        },
        play() {
            return Promise.resolve();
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
        fetchCalls.push({ url: String(url), body: JSON.parse(options.body) });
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
