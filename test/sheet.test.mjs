import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CUSTOM_MODEL_VALUE, DEFAULT_MODEL } from '../src/lib.js';
import { createSheet } from '../src/sheet.js';

function createElement(tag) {
    return {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        hidden: false,
        disabled: false,
        type: '',
        value: '',
        placeholder: '',
        textContent: '',
        dataset: {},
        attributes: new Map(),
        listeners: new Map(),
        children: [],
        setAttribute(name, value) {
            this.attributes.set(name, String(value));
        },
        getAttribute(name) {
            return this.attributes.get(name);
        },
        append(...nodes) {
            this.children.push(...nodes);
        },
        replaceChildren(...nodes) {
            this.children = [...nodes];
        },
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        },
        async click() {
            const event = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} };
            for (const fn of this.listeners.get('click') ?? []) await fn(event);
        },
        focus() {},
        querySelector(selector) {
            const isClass = selector.startsWith('.');
            const target = isClass ? selector.slice(1) : selector.toUpperCase();
            for (const child of this.children) {
                if (!child || typeof child !== 'object' || !child.tagName) continue;
                const matched = isClass
                    ? String(child.className).split(/\s+/).includes(target)
                    : child.tagName === target;
                if (matched) return child;
                const nested = child.querySelector?.(selector);
                if (nested) return nested;
            }
            return null;
        },
    };
}

function createSheetHarness(t) {
    const originalDocument = globalThis.document;
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const shared = [];

    globalThis.document = {
        createElement,
        createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
        body: createElement('body'),
        addEventListener() {},
    };
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            userAgent: 'iPhone',
            platform: 'iPhone',
            maxTouchPoints: 5,
            canShare: () => true,
            userActivation: { isActive: true },
            share: async payload => {
                shared.push(payload);
            },
        },
    });

    t.after(() => {
        globalThis.document = originalDocument;
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else delete globalThis.navigator;
    });

    return { shared };
}

test('sheet export discards in-flight audio when model changes before getBlob resolves', async t => {
    const { shared } = createSheetHarness(t);
    const voice = { id: 'v1', label: 'Charon', voiceId: 'Charon', style: '' };
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        voices: [voice],
    };

    let resolveFirst;
    const blob38 = new Blob(['from-3.8'], { type: 'audio/wav' });
    const blob25 = new Blob(['from-2.5'], { type: 'audio/wav' });
    const getBlobModels = [];
    const audio = {
        play() {},
        setPlaybackRate() {},
        cachedBlob: () => undefined,
        getBlob() {
            const activeModel = settings.model === CUSTOM_MODEL_VALUE ? settings.customModel.trim() : settings.model;
            getBlobModels.push(activeModel);
            if (getBlobModels.length === 1) {
                return new Promise(resolve => { resolveFirst = resolve; });
            }
            return Promise.resolve(blob25);
        },
    };

    const sheet = createSheet({
        state: { settings: () => settings, save() {} },
        audio,
        onError: error => { throw error; },
    });
    sheet.open({ speaker: 'Narrator', text: 'สวัสดี', voice });

    const download = sheet.frame.querySelector('.aur-primary');
    const status = sheet.frame.querySelector('.aur-status');

    // Start export under 3.8, switch to 2.5 while in flight, then let 3.8 resolve.
    const firstClick = download.click();
    assert.equal(getBlobModels.length, 1);
    assert.equal(download.disabled, true);

    settings.model = 'gemini-2.5-flash-preview-tts';
    resolveFirst(blob38);
    await firstClick;

    assert.equal(shared.length, 0);
    assert.equal(download.disabled, false);
    assert.match(status.textContent, /เปลี่ยนโมเดลแล้ว/);

    // Next click must fetch under 2.5 and share the fresh 2.5 file instead of the discarded 3.8 blob.
    await download.click();
    assert.deepEqual(getBlobModels, [DEFAULT_MODEL, 'gemini-2.5-flash-preview-tts']);
    assert.equal(shared.length, 1);
    assert.equal(await shared[0].files[0].text(), 'from-2.5');
});

test('sheet export shows missing-model message when switched to blank custom model mid-flight', async t => {
    const { shared } = createSheetHarness(t);
    const voice = { id: 'v1', label: 'Charon', voiceId: 'Charon', style: '' };
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        voices: [voice],
    };

    let resolveFirst;
    const audio = {
        play() {},
        setPlaybackRate() {},
        cachedBlob: () => undefined,
        getBlob: () => new Promise(resolve => { resolveFirst = resolve; }),
    };

    const sheet = createSheet({
        state: { settings: () => settings, save() {} },
        audio,
        onError: error => { throw error; },
    });
    sheet.open({ speaker: 'Narrator', text: 'สวัสดี', voice });

    const download = sheet.frame.querySelector('.aur-primary');
    const status = sheet.frame.querySelector('.aur-status');

    const pending = download.click();
    settings.model = CUSTOM_MODEL_VALUE;
    settings.customModel = '   ';
    resolveFirst(new Blob(['stale'], { type: 'audio/wav' }));
    await pending;

    assert.equal(shared.length, 0);
    assert.equal(download.disabled, false);
    assert.match(status.textContent, /ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ/);
});

function makeWavBlob(pcmBytes, sampleRate = 24000) {
    const buffer = new ArrayBuffer(44 + pcmBytes.length);
    const view = new DataView(buffer);
    const write = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, 'RIFF');
    view.setUint32(4, 36 + pcmBytes.length, true);
    write(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, pcmBytes.length, true);
    new Uint8Array(buffer, 44).set(pcmBytes);
    return new Blob([buffer], { type: 'audio/wav' });
}

test('sheet aborts play and export before calling API for pure-OOC clip when stripOocBlocks is enabled', async t => {
    const { shared } = createSheetHarness(t);
    const voice = { id: 'v1', label: 'Charon', voiceId: 'Charon', style: '' };
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        stripOocBlocks: true,
        voices: [voice],
    };
    let calls = 0;
    const audio = {
        play() { calls += 1; },
        setPlaybackRate() {},
        cachedBlob: () => undefined,
        getBlob() { calls += 1; },
        getQueueBlobs() { calls += 1; },
    };
    const sheet = createSheet({
        state: { settings: () => settings, save() {} },
        audio,
        onError: error => { throw error; },
    });
    sheet.open({ speaker: 'Narrator', text: '((OOC: จบตอนที่ 1))', voice });

    const previewBtn = sheet.frame.querySelector('.aur-voice-option');
    const download = sheet.frame.querySelector('.aur-primary');
    const status = sheet.frame.querySelector('.aur-status');

    await previewBtn.click();
    assert.equal(calls, 0);
    assert.equal(status.textContent, 'ไม่มีข้อความให้อ่านหลังข้าม OOC');

    status.textContent = '';
    await download.click();
    assert.equal(calls, 0);
    assert.equal(shared.length, 0);
    assert.equal(status.textContent, 'ไม่มีข้อความให้อ่านหลังข้าม OOC');
});

test('sheet routes long-clip play to miniPlayer and stitches long export with iOS two-tap retention', async t => {
    const { shared } = createSheetHarness(t);
    const voice = { id: 'v1', label: 'Charon', voiceId: 'Charon', style: '' };
    const settings = {
        apiKey: 'secret-key',
        model: DEFAULT_MODEL,
        customModel: '',
        playbackRate: 1,
        stripOocBlocks: true,
        voices: [voice],
    };
    const longText = 'ประโยคยาวสำหรับทดสอบแผ่นตัวเลือกเสียงและการรวมไฟล์เสียงหลายท่อน. '.repeat(12).trim();
    assert.ok(longText.length > 450);

    const miniEvents = [];
    const forwardedErrors = [];
    let queueFetchCount = 0;
    let resolveBlobs;
    let sheet;
    const miniPlayer = {
        hide: () => miniEvents.push('hide'),
        show: session => miniEvents.push(`show:${session.segments.length}:open=${sheet.isOpen()}`),
        setProgress: info => miniEvents.push(`progress:${info.index}`),
        onQueueEnd: info => miniEvents.push(`end:${info.reason}`),
    };
    const audio = {
        play(clip, options) {
            if (clip.text === longText) {
                options.onStart?.({ segments: [{ text: 'a' }, { text: 'b' }], speaker: 'Narrator' });
                options.onError?.(new Error('คิวล้มเหลว'));
            }
        },
        setPlaybackRate() {},
        cachedBlob: () => undefined,
        getQueueBlobs(segments, { onProgress }) {
            queueFetchCount += 1;
            onProgress?.({ index: 0, total: segments.length });
            return new Promise(resolve => { resolveBlobs = () => resolve({ blobs: segments.map((_, i) => makeWavBlob([i, 1, 2, 3], 1000)) }); });
        },
    };
    sheet = createSheet({
        state: { settings: () => settings, save() {} },
        audio,
        miniPlayer,
        onError: (where, error) => forwardedErrors.push([where, error.message]),
    });

    // Short clip (no onStart) keeps the sheet open for voice/style comparison.
    sheet.open({ speaker: 'Narrator', text: 'สวัสดี', voice });
    await sheet.frame.querySelector('.aur-voice-option').click();
    assert.equal(sheet.isOpen(), true);
    assert.deepEqual(miniEvents, ['hide']);

    // Long clip auto-closes the sheet before showing miniPlayer and forwards post-close errors.
    miniEvents.length = 0;
    sheet.open({ speaker: 'Narrator', text: longText, voice });
    await sheet.frame.querySelector('.aur-voice-option').click();
    assert.equal(sheet.isOpen(), false);
    assert.deepEqual(miniEvents, ['hide', 'show:2:open=false']);
    assert.deepEqual(forwardedErrors, [['เล่นเสียงไม่ได้', 'คิวล้มเหลว']]);

    sheet.open({ speaker: 'Narrator', text: longText, voice });
    const download = sheet.frame.querySelector('.aur-primary');
    const status = sheet.frame.querySelector('.aur-status');

    // Simulate iOS userActivation expiring while stitching.
    Object.defineProperty(globalThis.navigator, 'userActivation', { configurable: true, value: { isActive: false } });
    const firstExport = download.click();
    assert.equal(queueFetchCount, 1);
    resolveBlobs();
    await firstExport;
    assert.equal(shared.length, 0);
    assert.match(status.textContent, /แตะส่งออกอีกครั้ง/);

    // Second tap reuses stitched blob without refetching.
    Object.defineProperty(globalThis.navigator, 'userActivation', { configurable: true, value: { isActive: true } });
    await download.click();
    assert.equal(queueFetchCount, 1);
    assert.equal(shared.length, 1);
    const bytes = new Uint8Array(await shared[0].files[0].arrayBuffer());
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...bytes.slice(8, 12)), 'WAVE');
});
