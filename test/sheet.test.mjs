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
