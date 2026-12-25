import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODEL } from '../src/lib.js';
import { createMiniPlayer } from '../src/dom.js';

function createElement(tag) {
    return {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        hidden: false,
        disabled: false,
        type: '',
        title: '',
        textContent: '',
        style: {},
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
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        },
        async click() {
            const event = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} };
            for (const fn of this.listeners.get('click') ?? []) await fn(event);
        },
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

function createMiniPlayerHarness(t) {
    const originalDocument = globalThis.document;
    const originalWindow = globalThis.window;
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const shared = [];
    let isActive = false;

    globalThis.document = {
        createElement,
        createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
        body: createElement('body'),
        querySelector: selector => (selector === '#send_form'
            ? { getBoundingClientRect: () => ({ top: 680, bottom: 740, height: 60 }) }
            : null),
    };
    globalThis.window = {
        innerHeight: 740,
        visualViewport: { height: 740, addEventListener() {} },
        addEventListener() {},
        requestAnimationFrame: fn => { fn(); return 1; },
    };
    Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
            userAgent: 'iPhone',
            platform: 'iPhone',
            maxTouchPoints: 5,
            canShare: () => true,
            get userActivation() { return { isActive }; },
            share: async payload => {
                shared.push(payload);
            },
        },
    });

    t.after(() => {
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else delete globalThis.navigator;
    });

    return {
        shared,
        setUserActivation: value => { isActive = value; },
    };
}

test('mini-player positions above #send_form, stitches WAV export, and retains share button on iOS second tap', async t => {
    const { shared, setUserActivation } = createMiniPlayerHarness(t);
    const settings = { apiKey: 'key', model: DEFAULT_MODEL, customModel: '' };
    const segments = [
        { kind: 'narr', text: 'หนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
        { kind: 'quote', text: 'สอง', speaker: 'มีนา', voice: { voiceId: 'Kore', style: '' } },
    ];
    let getQueueCalls = 0;
    let resolveBlobs;
    const audio = {
        skipNext() {},
        stop() {},
        getQueueBlobs() {
            getQueueCalls += 1;
            return new Promise(resolve => { resolveBlobs = resolve; });
        },
    };

    const player = createMiniPlayer({ state: { settings: () => settings }, audio });
    player.show({ segments, speaker: 'มีนา' });
    assert.equal(player.isVisible(), true);
    assert.equal(player.element.style.bottom, 'max(68px, env(safe-area-inset-bottom))');
    assert.equal(player.element.querySelector('.aur-player-progress').textContent, '1/2');

    const exportBtn = player.element.querySelector('.aur-player-export');
    const status = player.element.querySelector('.aur-status');

    // Tap export while iOS userActivation expires during fetch, and playback finishes mid-export.
    setUserActivation(false);
    const firstClick = exportBtn.click();
    assert.equal(getQueueCalls, 1);
    player.onQueueEnd({ reason: 'ended' });
    assert.equal(player.isVisible(), true);

    resolveBlobs({
        blobs: [makeWavBlob([1, 2, 3, 4], 1000), makeWavBlob([5, 6, 7, 8], 1000)],
        model: DEFAULT_MODEL,
        apiKey: 'key',
    });
    await firstClick;

    assert.equal(shared.length, 0);
    assert.equal(player.isVisible(), true);
    assert.match(status.textContent, /แตะส่งออกอีกครั้ง/);

    // Second tap has fresh iOS userActivation -> shares stitched WAV without re-fetching and hides finished bar.
    setUserActivation(true);
    await exportBtn.click();
    assert.equal(getQueueCalls, 1);
    assert.equal(shared.length, 1);
    assert.equal(player.isVisible(), false);
    const bytes = new Uint8Array(await shared[0].files[0].arrayBuffer());
    assert.equal(String.fromCharCode(...bytes.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...bytes.slice(8, 12)), 'WAVE');
});

test('mini-player export discards stitched output if model changes mid-flight', async t => {
    const { shared, setUserActivation } = createMiniPlayerHarness(t);
    setUserActivation(true);
    const settings = { apiKey: 'key', model: DEFAULT_MODEL, customModel: '' };
    const segments = [
        { kind: 'narr', text: 'หนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
    ];
    let resolveBlobs;
    const audio = {
        skipNext() {},
        stop() {},
        getQueueBlobs: () => new Promise(resolve => { resolveBlobs = resolve; }),
    };

    const player = createMiniPlayer({ state: { settings: () => settings }, audio });
    player.show({ segments, speaker: 'Narrator' });
    const exportBtn = player.element.querySelector('.aur-player-export');
    const status = player.element.querySelector('.aur-status');

    const pending = exportBtn.click();
    settings.model = 'gemini-2.5-flash-preview-tts';
    resolveBlobs({ blobs: [makeWavBlob([1, 2, 3, 4], 1000)], model: DEFAULT_MODEL, apiKey: 'key' });
    await pending;

    assert.equal(shared.length, 0);
    assert.match(status.textContent, /เปลี่ยนโมเดลแล้ว/);
});
