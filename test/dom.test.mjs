import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODEL } from '../src/lib.js';
import { createChatControls, createMiniPlayer } from '../src/dom.js';

function createTextNode(text) {
    return {
        nodeType: 3,
        textContent: String(text),
        parentElement: null,
        cloneNode() {
            return createTextNode(this.textContent);
        },
    };
}

function matchesSimpleSelector(node, selector) {
    if (!node || node.nodeType !== 1) return false;
    const trimmed = selector.trim();
    if (!trimmed) return false;
    if (trimmed === 'details:not([open])') {
        return node.tagName === 'DETAILS' && !node.hasAttribute('open');
    }
    if (trimmed.startsWith('.')) {
        return String(node.className).split(/\s+/).includes(trimmed.slice(1));
    }
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        const inner = trimmed.slice(1, -1);
        const eq = inner.indexOf('=');
        if (eq === -1) return node.hasAttribute(inner);
        const attr = inner.slice(0, eq);
        const value = inner.slice(eq + 1).replace(/^"|"$/g, '');
        return node.getAttribute(attr) === value;
    }
    return node.tagName === trimmed.toUpperCase();
}

function matchesSelectorList(node, selectorList) {
    for (const part of selectorList.split(',')) {
        const tokens = part.trim().split(/\s+/).filter(Boolean);
        if (!tokens.length) continue;
        if (tokens.length === 1) {
            if (matchesSimpleSelector(node, tokens[0])) return true;
        } else if (tokens.length === 2) {
            if (matchesSimpleSelector(node, tokens[1]) && node.parentElement?.closest(tokens[0])) return true;
        }
    }
    return false;
}

function createElement(tag) {
    let explicitText;
    const node = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        hidden: false,
        disabled: false,
        type: '',
        title: '',
        style: {},
        dataset: {},
        parentElement: null,
        attributes: new Map(),
        listeners: new Map(),
        children: [],
        get childNodes() {
            return this.children;
        },
        get nextSibling() {
            const siblings = this.parentElement?.children;
            if (!siblings) return null;
            const idx = siblings.indexOf(this);
            return idx >= 0 ? (siblings[idx + 1] ?? null) : null;
        },
        get lastChild() {
            return this.children.at(-1) ?? null;
        },
        get textContent() {
            if (explicitText !== undefined) return explicitText;
            return this.children.map(child => child.textContent ?? '').join('');
        },
        set textContent(value) {
            explicitText = String(value);
            this.children = [];
        },
        setAttribute(name, value) {
            this.attributes.set(name, String(value));
        },
        getAttribute(name) {
            return this.attributes.has(name) ? this.attributes.get(name) : null;
        },
        hasAttribute(name) {
            if (name === 'hidden') return this.hidden || this.attributes.has('hidden');
            return this.attributes.has(name);
        },
        append(...nodes) {
            explicitText = undefined;
            for (const item of nodes) {
                const child = typeof item === 'string' ? createTextNode(item) : item;
                if (child.parentElement) child.remove?.();
                child.parentElement = this;
                this.children.push(child);
            }
        },
        after(item) {
            const parent = this.parentElement;
            if (!parent) return;
            if (item.parentElement) item.remove?.();
            const idx = parent.children.indexOf(this);
            item.parentElement = parent;
            parent.children.splice(idx + 1, 0, item);
        },
        remove() {
            const parent = this.parentElement;
            if (!parent) return;
            const idx = parent.children.indexOf(this);
            if (idx >= 0) parent.children.splice(idx, 1);
            this.parentElement = null;
        },
        replaceWith(text) {
            const parent = this.parentElement;
            if (!parent) return;
            const idx = parent.children.indexOf(this);
            if (idx >= 0) {
                const replacement = createTextNode(text);
                replacement.parentElement = parent;
                parent.children.splice(idx, 1, replacement);
            }
            this.parentElement = null;
        },
        contains(other) {
            let cur = other;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement ?? null;
            }
            return false;
        },
        closest(selectorList) {
            let cur = this;
            while (cur) {
                if (matchesSelectorList(cur, selectorList)) return cur;
                cur = cur.parentElement ?? null;
            }
            return null;
        },
        cloneNode(deep = false) {
            const copy = createElement(this.tagName);
            copy.id = this.id;
            copy.className = this.className;
            copy.hidden = this.hidden;
            for (const [k, v] of this.attributes) copy.attributes.set(k, v);
            if (deep) {
                if (explicitText !== undefined) copy.textContent = explicitText;
                else copy.append(...this.children.map(child => child.cloneNode(true)));
            }
            return copy;
        },
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        },
        async click() {
            const event = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} };
            for (const fn of this.listeners.get('click') ?? []) await fn(event);
        },
        querySelectorAll(selectorList) {
            const out = [];
            const visit = parent => {
                for (const child of parent.children) {
                    if (!child || child.nodeType !== 1) continue;
                    if (matchesSelectorList(child, selectorList)) out.push(child);
                    visit(child);
                }
            };
            visit(this);
            return out;
        },
        querySelector(selectorList) {
            return this.querySelectorAll(selectorList)[0] ?? null;
        },
    };
    return node;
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

function createDomHarness(t) {
    const originalDocument = globalThis.document;
    const originalWindow = globalThis.window;
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const shared = [];
    let isActive = false;
    const body = createElement('body');

    globalThis.document = {
        createElement,
        createTextNode,
        body,
        addEventListener() {},
        querySelector(selector) {
            if (selector === '#send_form') {
                return { getBoundingClientRect: () => ({ top: 680, bottom: 740, height: 60 }) };
            }
            return body.querySelector(selector);
        },
        querySelectorAll(selector) {
            return body.querySelectorAll(selector);
        },
    };
    globalThis.window = {
        innerHeight: 740,
        innerWidth: 390,
        visualViewport: { height: 740, width: 390, offsetLeft: 0, offsetTop: 0, addEventListener() {} },
        addEventListener() {},
        getSelection: () => ({ rangeCount: 0, isCollapsed: true }),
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
        body,
        shared,
        setUserActivation: value => { isActive = value; },
    };
}

test('mini-player positions above #send_form, stitches WAV export, and retains share button on iOS second tap', async t => {
    const { shared, setUserActivation } = createDomHarness(t);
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
    const { shared, setUserActivation } = createDomHarness(t);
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

test('inline quote button and full-message button resolve the same speaker inside <li> blocks', async t => {
    const { body } = createDomHarness(t);
    const narratorVoice = { id: 'narr', label: 'ผู้เล่า', voiceId: 'Charon', style: '' };
    const minaVoice = { id: 'mina', label: 'มีนา', voiceId: 'Kore', style: '' };
    const authorVoice = { id: 'art', label: 'อาร์ต', voiceId: 'Fenrir', style: '' };
    const settings = {
        showQuoteButtons: true,
        showNarrationButtons: true,
        showSelectionPopup: false,
        voices: [narratorVoice, minaVoice, authorVoice],
    };
    const bot = {
        enabled: true,
        narratorVoice: 'narr',
        characterVoice: 'art',
        voiceMap: { มีนา: 'mina', อาร์ต: 'art' },
    };

    const mes = createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', '0');
    mes.setAttribute('ch_name', 'อาร์ต');
    const extraButtons = createElement('div');
    extraButtons.className = 'extraMesButtons';
    const mesText = createElement('div');
    mesText.className = 'mes_text';
    const ul = createElement('ul');
    const li = createElement('li');
    const quote = createElement('q');
    quote.append(createTextNode('สวัสดี'));
    li.append(createTextNode('มีนา: '), quote);
    ul.append(li);
    mesText.append(ul);
    mes.append(extraButtons, mesText);
    body.append(mes);

    const playedClips = [];
    const playedMessages = [];
    const controls = createChatControls({
        state: { settings: () => settings, bot: () => bot },
        getContext: () => ({ chat: [{ name: 'อาร์ต' }] }),
        play: clip => playedClips.push(clip),
        playMessage: message => playedMessages.push(message),
        open() {},
    });

    controls.refresh();
    const quoteBtn = mes.querySelector('.aur-btn-quote');
    const mesBtn = mes.querySelector('.aur-btn-mes');
    assert.ok(quoteBtn);
    assert.ok(mesBtn);

    await quoteBtn.click();
    await mesBtn.click();

    assert.equal(playedClips.length, 1);
    assert.equal(playedMessages.length, 1);
    const queueQuote = playedMessages[0].segments.find(segment => segment.kind === 'quote');
    assert.equal(playedClips[0].speaker, 'มีนา');
    assert.equal(playedClips[0].voice, minaVoice);
    assert.equal(queueQuote.speaker, playedClips[0].speaker);
    assert.equal(queueQuote.voice, playedClips[0].voice);
});
