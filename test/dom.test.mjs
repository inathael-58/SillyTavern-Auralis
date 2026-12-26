import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODEL } from '../src/lib.js';
import { createChatControls, createMiniPlayer } from '../src/dom.js';

function insertAfter(node) {
    const parent = this.parentElement;
    if (!parent) return;
    if (node.parentElement) node.remove?.();
    const index = parent.childNodes.indexOf(this);
    node.parentElement = parent;
    parent.childNodes.splice(index + 1, 0, node);
}

function removeNode() {
    const siblings = this.parentElement?.childNodes;
    const index = siblings?.indexOf(this) ?? -1;
    if (index >= 0) siblings.splice(index, 1);
    this.parentElement = null;
}

function createTextNode(text) {
    return {
        nodeType: 3,
        textContent: String(text),
        parentElement: null,
        get nextSibling() {
            const siblings = this.parentElement?.childNodes;
            const index = siblings?.indexOf(this) ?? -1;
            return index >= 0 ? (siblings[index + 1] ?? null) : null;
        },
        after: insertAfter,
        remove: removeNode,
        splitText(offset) {
            const tail = createTextNode(this.textContent.slice(offset));
            this.textContent = this.textContent.slice(0, offset);
            this.after(tail);
            return tail;
        },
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
        after: insertAfter,
        remove: removeNode,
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
    const originalResizeObserver = globalThis.ResizeObserver;
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const shared = [];
    const observers = [];
    const pendingFrames = new Map();
    let nextFrameId = 1;
    let isActive = false;
    let sendFormRect = { top: 680, bottom: 740, height: 60 };
    const sendForm = { getBoundingClientRect: () => sendFormRect };
    const body = createElement('body');

    globalThis.ResizeObserver = class MockResizeObserver {
        constructor(callback) {
            this.callback = callback;
            this.targets = new Set();
            observers.push(this);
        }

        observe(target) {
            this.targets.add(target);
        }

        disconnect() {
            this.targets.clear();
        }

        trigger() {
            if (this.targets.size) this.callback();
        }
    };

    globalThis.document = {
        createElement,
        createTextNode,
        body,
        addEventListener() {},
        querySelector(selector) {
            if (selector === '#send_form') return sendForm;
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
        requestAnimationFrame: fn => {
            const id = nextFrameId++;
            pendingFrames.set(id, fn);
            queueMicrotask(() => {
                if (!pendingFrames.has(id)) return;
                pendingFrames.delete(id);
                fn();
            });
            return id;
        },
        cancelAnimationFrame: id => {
            pendingFrames.delete(id);
        },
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
        pendingFrames.clear();
        globalThis.document = originalDocument;
        globalThis.window = originalWindow;
        globalThis.ResizeObserver = originalResizeObserver;
        if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
        else delete globalThis.navigator;
    });

    return {
        body,
        shared,
        sendForm,
        observers,
        flushFrames: () => new Promise(resolve => setTimeout(resolve, 0)),
        setSendFormRect: rect => { sendFormRect = rect; },
        setUserActivation: value => { isActive = value; },
    };
}

const segmentCases = [
    {
        name: 'places the narration button between two quote buttons',
        content: [['q', 'Q1'], ' N1 ', ['q', 'Q2']],
        layout: [['q', 'Q1'], 'quote:0', ' N1', 'narr:1', ' ', ['q', 'Q2'], 'quote:2'],
        order: ['Q1', 'N1', 'Q2'],
    },
    {
        name: 'gives narration on both sides of a quote separate buttons',
        content: ['N1 ', ['q', 'Q1'], ' N2'],
        layout: ['N1', 'narr:0', ' ', ['q', 'Q1'], 'quote:1', ' N2', 'narr:2'],
        order: ['N1', 'Q1', 'N2'],
    },
    {
        name: 'skips a whitespace-only gap between quotes',
        content: [['q', 'Q1'], ' ', ['q', 'Q2']],
        layout: [['q', 'Q1'], 'quote:0', ' ', ['q', 'Q2'], 'quote:1'],
        order: ['Q1', 'Q2'],
    },
    {
        name: 'anchors narration after its final inline emphasis element',
        content: ['Some ', ['em', 'narration'], ' ', ['q', 'Q1']],
        layout: ['Some ', ['em', 'narration'], 'narr:0', ' ', ['q', 'Q1'], 'quote:1'],
        order: ['Some narration', 'Q1'],
    },
    {
        name: 'keeps narration across a line break in one clip',
        content: ['N1', ['br'], 'N2'],
        layout: ['N1', ['br'], 'N2', 'narr:0'],
        order: ['N1 N2'],
    },
    {
        name: 'places the narration button before a line break leading to dialogue',
        content: ['N1 ', ['br'], ['q', 'Q1'], ['br'], 'N2'],
        layout: ['N1', 'narr:0', ' ', ['br'], ['q', 'Q1'], 'quote:1', ['br'], 'N2', 'narr:2'],
        order: ['N1', 'Q1', 'N2'],
    },
    {
        name: 'keeps spaces from inline formatting between the narration button and quote',
        content: [['em', ['strong', 'N1 '], ' '], ['q', 'Q1']],
        layout: [['em', ['strong', 'N1']], 'narr:0', ' ', ' ', ['q', 'Q1'], 'quote:1'],
        order: ['N1', 'Q1'],
    },
    {
        name: 'puts narration buttons outside formatting when the narration ends there',
        content: [['em', 'N1 ', ['q', 'Q1'], ' N2', ['br'], 'N3']],
        layout: [['em', 'N1', 'narr:0', ' ', ['q', 'Q1'], 'quote:1', ' N2', ['br'], 'N3'], 'narr:2'],
        order: ['N1', 'Q1', 'N2 N3'],
    },
    {
        name: 'does not move a narration button past a line break inside formatting',
        content: [['em', 'N1 ', ['br']], ['q', 'Q1']],
        layout: [['em', 'N1', 'narr:0', ' ', ['br']], ['q', 'Q1'], 'quote:1'],
        order: ['N1', 'Q1'],
    },
];

function appendSegmentContent(parent, content) {
    for (const item of content) {
        if (typeof item === 'string') {
            parent.append(item);
        } else {
            const [tag, ...children] = item;
            const element = createElement(tag);
            appendSegmentContent(element, children);
            parent.append(element);
        }
    }
}

function segmentLayout(parent) {
    return parent.childNodes.map(node => {
        if (node.nodeType === 3) return node.textContent;
        if (node.tagName !== 'BUTTON') return [node.tagName.toLowerCase(), ...segmentLayout(node)];
        const kind = node.className.includes('aur-btn-quote') ? 'quote' : 'narr';
        return kind + ':' + node.dataset.aurSegmentId;
    });
}

for (const { name, content, layout, order } of segmentCases) {
    test(name, async t => {
        const { body } = createDomHarness(t);
        const message = createElement('div');
        message.className = 'mes';
        const extraButtons = createElement('div');
        extraButtons.className = 'extraMesButtons';
        const mesText = createElement('div');
        mesText.className = 'mes_text';
        const paragraph = createElement('p');
        appendSegmentContent(paragraph, content);
        mesText.append(paragraph);
        message.append(extraButtons, mesText);
        body.append(message);

        const played = [];
        const queued = [];
        const settings = { showQuoteButtons: true, showNarrationButtons: true, voices: [] };
        const controls = createChatControls({
            state: { settings: () => settings, bot: () => ({ enabled: true, voiceMap: {} }) },
            getContext: () => ({}),
            play: clip => played.push(clip.text),
            playMessage: ({ segments }) => queued.push(...segments.map(segment => segment.text)),
            open() {},
        });
        const originalText = paragraph.textContent;
        controls.refresh();
        assert.deepEqual(segmentLayout(paragraph), layout);
        assert.equal(paragraph.textContent, originalText);
        const buttons = paragraph.querySelectorAll('.aur-btn');
        controls.refresh();
        assert.deepEqual(segmentLayout(paragraph), layout);
        assert.deepEqual(paragraph.querySelectorAll('.aur-btn'), buttons);

        for (const control of buttons) await control.click();
        await message.querySelector('.aur-btn-mes').click();
        assert.deepEqual(played, order);
        assert.deepEqual(queued, order);

        settings.showNarrationButtons = false;
        controls.refresh();
        assert.equal(paragraph.querySelectorAll('.aur-btn-narr').length, 0);
        settings.showNarrationButtons = true;
        controls.refresh();
        assert.deepEqual(segmentLayout(paragraph), layout);
    });
}

test('mini-player positions above #send_form, stitches WAV export, and retains share button on iOS second tap', async t => {
    const { shared, flushFrames, setUserActivation } = createDomHarness(t);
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
    await flushFrames();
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

test('mini-player repositions via ResizeObserver when #send_form grows and disconnects on hide', async t => {
    const { sendForm, observers, flushFrames, setSendFormRect } = createDomHarness(t);
    const settings = { apiKey: 'key', model: DEFAULT_MODEL, customModel: '' };
    const segments = [
        { kind: 'narr', text: 'หนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
    ];
    const audio = { skipNext() {}, stop() {}, getQueueBlobs: async () => ({ blobs: [] }) };

    const player = createMiniPlayer({ state: { settings: () => settings }, audio });
    player.show({ segments, speaker: 'Narrator' });
    await flushFrames();
    assert.equal(player.element.style.bottom, 'max(68px, env(safe-area-inset-bottom))');
    assert.equal(observers.length, 1);
    assert.equal(observers[0].targets.has(sendForm), true);

    // #send_form grows from 60px to 140px with unchanged viewport height.
    setSendFormRect({ top: 600, bottom: 740, height: 140 });
    observers[0].trigger();
    await flushFrames();
    assert.equal(player.element.style.bottom, 'max(148px, env(safe-area-inset-bottom))');

    player.hide();
    assert.equal(observers[0].targets.size, 0);
});

test('mini-player updates or clears export status when export is externally aborted after queue end', async t => {
    createDomHarness(t);
    const settings = { apiKey: 'key', model: DEFAULT_MODEL, customModel: '' };
    const segments = [
        { kind: 'narr', text: 'หนึ่ง', speaker: 'Narrator', voice: { voiceId: 'Charon', style: '' } },
    ];
    let rejectBlobs;
    const audio = {
        skipNext() {},
        stop() {
            rejectBlobs?.(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        },
        getQueueBlobs(_segments, { onProgress } = {}) {
            onProgress?.({ index: 0, total: 1 });
            return new Promise((_resolve, reject) => { rejectBlobs = reject; });
        },
    };

    const player = createMiniPlayer({ state: { settings: () => settings }, audio });
    player.show({ segments, speaker: 'Narrator' });
    const exportBtn = player.element.querySelector('.aur-player-export');
    const status = player.element.querySelector('.aur-status');

    // Start export, let queue finish naturally, then change model and call audio.stop() as settings-ui does.
    const firstExport = exportBtn.click();
    assert.match(status.textContent, /กำลังเตรียมไฟล์เสียง/);
    player.onQueueEnd({ reason: 'ended' });
    settings.model = 'gemini-2.5-flash-preview-tts';
    audio.stop();
    await firstExport;

    assert.equal(exportBtn.disabled, false);
    assert.match(status.textContent, /เปลี่ยนโมเดลแล้ว/);

    // External abort without settings change clears stale preparing message.
    const secondExport = exportBtn.click();
    assert.match(status.textContent, /กำลังเตรียมไฟล์เสียง/);
    audio.stop();
    await secondExport;

    assert.equal(exportBtn.disabled, false);
    assert.equal(status.textContent, '');
});

test('mini-player export discards stitched output if model changes mid-flight or during blob.arrayBuffer()', async t => {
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

    // Also verify model/API key changes while blob.arrayBuffer() is pending never invoke navigator.share().
    settings.model = DEFAULT_MODEL;
    let resolveBuffer;
    const wavBuffer = await makeWavBlob([1, 2, 3, 4], 1000).arrayBuffer();
    const slowBlob = {
        arrayBuffer: () => new Promise(resolve => { resolveBuffer = () => resolve(wavBuffer); }),
    };
    audio.getQueueBlobs = async () => ({ blobs: [slowBlob], model: DEFAULT_MODEL, apiKey: 'key' });

    const secondPending = exportBtn.click();
    await new Promise(resolve => setTimeout(resolve, 5));
    settings.apiKey = 'new-key';
    resolveBuffer();
    await secondPending;

    assert.equal(shared.length, 0);
    assert.match(status.textContent, /เปลี่ยน API Key แล้ว/);
});

test('inline quote button and full-message button resolve the same speaker inside <li> blocks and empty data-speaker', async t => {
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
    const wrappedP = createElement('p');
    wrappedP.setAttribute('data-speaker', 'มีนา');
    const emptySpeakerQuote = createElement('q');
    emptySpeakerQuote.setAttribute('data-speaker', '');
    emptySpeakerQuote.append(createTextNode('ว่าไง'));
    wrappedP.append(emptySpeakerQuote);
    mesText.append(ul, wrappedP);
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
    const quoteBtns = mes.querySelectorAll('.aur-btn-quote');
    const mesBtn = mes.querySelector('.aur-btn-mes');
    assert.equal(quoteBtns.length, 2);
    assert.ok(mesBtn);

    await quoteBtns[0].click();
    await quoteBtns[1].click();
    await mesBtn.click();

    assert.equal(playedClips.length, 2);
    assert.equal(playedMessages.length, 1);
    const queueQuotes = playedMessages[0].segments.filter(segment => segment.kind === 'quote');
    assert.equal(queueQuotes.length, 2);
    for (let i = 0; i < 2; i++) {
        assert.equal(playedClips[i].speaker, 'มีนา');
        assert.equal(playedClips[i].voice, minaVoice);
        assert.equal(queueQuotes[i].speaker, playedClips[i].speaker);
        assert.equal(queueQuotes[i].voice, playedClips[i].voice);
    }
});

test('pure-OOC blocks omit inline speaker buttons when stripOocBlocks is true and update on toggle refresh', async t => {
    const { body } = createDomHarness(t);
    const mes = createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', '1');
    const extraButtons = createElement('div');
    extraButtons.className = 'extraMesButtons';
    const mesText = createElement('div');
    mesText.className = 'mes_text';

    const oocP = createElement('p');
    oocP.append('((OOC: จบตอนที่ 1))');
    const oocQuoteP = createElement('p');
    const oocQuote = createElement('q');
    oocQuote.append('[OOC: บันทึก]');
    oocQuoteP.append(oocQuote);
    const mixedP = createElement('p');
    mixedP.append('สวัสดี ((OOC: พัก))');
    const normalParenP = createElement('p');
    normalParenP.append('(เขาถอนหายใจเบาๆ)');

    mesText.append(oocP, oocQuoteP, mixedP, normalParenP);
    mes.append(extraButtons, mesText);
    body.append(mes);

    const played = [];
    const queued = [];
    const settings = {
        showQuoteButtons: true,
        showNarrationButtons: true,
        showSelectionPopup: false,
        stripOocBlocks: true,
        voices: [],
    };
    const controls = createChatControls({
        state: { settings: () => settings, bot: () => ({ enabled: true, voiceMap: {} }) },
        getContext: () => ({}),
        play: clip => played.push(clip.text),
        playMessage: message => queued.push(message),
        open() {},
    });

    controls.refresh();
    assert.equal(oocP.querySelectorAll('.aur-btn').length, 0);
    assert.equal(oocQuoteP.querySelectorAll('.aur-btn').length, 0);
    assert.equal(mixedP.querySelectorAll('.aur-btn-narr').length, 1);
    assert.equal(normalParenP.querySelectorAll('.aur-btn-narr').length, 1);

    await mixedP.querySelector('.aur-btn-narr').click();
    await mes.querySelector('.aur-btn-mes').click();
    assert.deepEqual(played, ['สวัสดี']);
    assert.deepEqual(queued[0].segments.map(segment => segment.text), ['สวัสดี', '(เขาถอนหายใจเบาๆ)']);

    // Turn stripOocBlocks off and refresh -> pure-OOC buttons appear and mixed text keeps OOC.
    settings.stripOocBlocks = false;
    controls.refresh();
    assert.equal(oocP.querySelectorAll('.aur-btn-narr').length, 1);
    assert.equal(oocQuoteP.querySelectorAll('.aur-btn-quote').length, 1);
    await mixedP.querySelector('.aur-btn-narr').click();
    assert.equal(played.at(-1), 'สวัสดี ((OOC: พัก))');

    // Turn stripOocBlocks back on and refresh -> pure-OOC buttons are removed again.
    settings.stripOocBlocks = true;
    controls.refresh();
    assert.equal(oocP.querySelectorAll('.aur-btn').length, 0);
    assert.equal(oocQuoteP.querySelectorAll('.aur-btn').length, 0);
});

test('pure-OOC message sets emptyAfterOoc and selection popup strips or flags OOC text', async t => {
    const { body } = createDomHarness(t);
    const originalNode = globalThis.Node;
    const docListeners = new Map();
    const mockDoc = globalThis.document;
    const originalAdd = mockDoc.addEventListener;
    globalThis.Node = { ELEMENT_NODE: 1 };
    mockDoc.addEventListener = (type, fn) => docListeners.set(type, fn);
    t.after(() => {
        globalThis.Node = originalNode;
        mockDoc.addEventListener = originalAdd;
    });

    const mes = createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', '2');
    const extraButtons = createElement('div');
    extraButtons.className = 'extraMesButtons';
    const mesText = createElement('div');
    mesText.className = 'mes_text';
    const oocP = createElement('p');
    oocP.append('((OOC: ข้อความนี้มีแต่ OOC))');
    mesText.append(oocP);
    mes.append(extraButtons, mesText);
    body.append(mes);

    let selectedFragmentText = '((OOC: เลือกเฉพาะ OOC))';
    globalThis.window.getSelection = () => ({
        rangeCount: 1,
        isCollapsed: false,
        getRangeAt: () => ({
            startContainer: mesText,
            endContainer: mesText,
            cloneContents() {
                const clone = createElement('div');
                clone.append(selectedFragmentText);
                return clone;
            },
            cloneRange() {
                return this;
            },
            getBoundingClientRect: () => ({ left: 10, top: 100, bottom: 120, width: 100, height: 20 }),
        }),
    });

    const played = [];
    const queued = [];
    const settings = {
        showQuoteButtons: true,
        showNarrationButtons: true,
        showSelectionPopup: true,
        stripOocBlocks: true,
        voices: [],
    };
    const controls = createChatControls({
        state: { settings: () => settings, bot: () => ({ enabled: true, voiceMap: {} }) },
        getContext: () => ({}),
        play: clip => played.push(clip),
        playMessage: message => queued.push(message),
        open() {},
    });

    controls.refresh();
    await mes.querySelector('.aur-btn-mes').click();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].segments.length, 0);
    assert.equal(queued[0].emptyAfterOoc, true);

    const popup = body.querySelector('.aur-selection');
    docListeners.get('selectionchange')?.();
    await popup.click();
    assert.equal(played.at(-1).text, '');
    assert.equal(played.at(-1).emptyAfterOoc, true);

    selectedFragmentText = 'ข้อความ ((OOC: ซ่อน)) จริง';
    docListeners.get('selectionchange')?.();
    await popup.click();
    assert.equal(played.at(-1).text, 'ข้อความ จริง');
    assert.equal(played.at(-1).emptyAfterOoc, undefined);
});

test('cross-tag and multi-paragraph OOC blocks omit all inline buttons and queue segments when stripOocBlocks is true', async t => {
    const { body } = createDomHarness(t);
    const mes = createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', '3');
    const extraButtons = createElement('div');
    extraButtons.className = 'extraMesButtons';
    const mesText = createElement('div');
    mesText.className = 'mes_text';

    const crossTagP = createElement('p');
    const hiddenQuote = createElement('q');
    hiddenQuote.append('ข้ามบทนี้');
    crossTagP.append('((OOC: ', hiddenQuote, '))');

    const multiP1 = createElement('p');
    multiP1.append('((OOC: หนึ่ง');
    const multiP2 = createElement('p');
    multiP2.append('สอง))');

    mesText.append(crossTagP, multiP1, multiP2);
    mes.append(extraButtons, mesText);
    body.append(mes);

    const queued = [];
    const settings = {
        showQuoteButtons: true,
        showNarrationButtons: true,
        showSelectionPopup: false,
        stripOocBlocks: true,
        voices: [],
    };
    const controls = createChatControls({
        state: { settings: () => settings, bot: () => ({ enabled: true, voiceMap: {} }) },
        getContext: () => ({}),
        play() {},
        playMessage: message => queued.push(message),
        open() {},
    });

    controls.refresh();
    assert.equal(mesText.querySelectorAll('.aur-btn-quote').length, 0);
    assert.equal(mesText.querySelectorAll('.aur-btn-narr').length, 0);
    await mes.querySelector('.aur-btn-mes').click();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].segments.length, 0);
    assert.equal(queued[0].emptyAfterOoc, true);

    settings.stripOocBlocks = false;
    controls.refresh();
    assert.equal(mesText.querySelectorAll('.aur-btn-quote').length, 1);
    assert.ok(mesText.querySelectorAll('.aur-btn-narr').length >= 3);

    settings.stripOocBlocks = true;
    controls.refresh();
    assert.equal(mesText.querySelectorAll('.aur-btn-quote').length, 0);
    assert.equal(mesText.querySelectorAll('.aur-btn-narr').length, 0);
});

test('selection popup masks selections strictly inside or overlapping OOC spans against original message DOM', async t => {
    const { body } = createDomHarness(t);
    const originalNode = globalThis.Node;
    const docListeners = new Map();
    const mockDoc = globalThis.document;
    const originalAdd = mockDoc.addEventListener;
    globalThis.Node = { ELEMENT_NODE: 1 };
    mockDoc.addEventListener = (type, fn) => docListeners.set(type, fn);
    t.after(() => {
        globalThis.Node = originalNode;
        mockDoc.addEventListener = originalAdd;
    });

    const mes = createElement('div');
    mes.className = 'mes';
    mes.setAttribute('mesid', '4');
    const extraButtons = createElement('div');
    extraButtons.className = 'extraMesButtons';
    const mesText = createElement('div');
    mesText.className = 'mes_text';

    const oocP = createElement('p');
    const hiddenQuote = createElement('q');
    const innerText = createTextNode('ข้ามบทนี้');
    hiddenQuote.append(innerText);
    oocP.append('((OOC: ', hiddenQuote, '))');

    const mixedP = createElement('p');
    const mixedText = createTextNode('ก่อน ((OOC: กลาง)) หลัง');
    mixedP.append(mixedText);

    mesText.append(oocP, mixedP);
    mes.append(extraButtons, mesText);
    body.append(mes);

    let activeRange = {
        startContainer: innerText,
        startOffset: 0,
        endContainer: innerText,
        endOffset: innerText.textContent.length,
        cloneContents() {
            const clone = createElement('div');
            clone.append(innerText.textContent);
            return clone;
        },
        cloneRange() {
            return this;
        },
        getBoundingClientRect: () => ({ left: 10, top: 100, bottom: 120, width: 100, height: 20 }),
    };
    globalThis.window.getSelection = () => ({
        rangeCount: 1,
        isCollapsed: false,
        getRangeAt: () => activeRange,
    });

    const played = [];
    const settings = {
        showQuoteButtons: true,
        showNarrationButtons: true,
        showSelectionPopup: true,
        stripOocBlocks: true,
        voices: [],
    };
    const controls = createChatControls({
        state: { settings: () => settings, bot: () => ({ enabled: true, voiceMap: {} }) },
        getContext: () => ({}),
        play: clip => played.push(clip),
        playMessage() {},
        open() {},
    });

    controls.refresh();
    const popup = body.querySelector('.aur-selection');

    // Selecting only 'ข้ามบทนี้' inside ((OOC: <q>ข้ามบทนี้</q>)) must flag emptyAfterOoc.
    docListeners.get('selectionchange')?.();
    await popup.click();
    assert.equal(played.at(-1).text, '');
    assert.equal(played.at(-1).emptyAfterOoc, true);

    // Turning stripOocBlocks off allows reading the selected text.
    settings.stripOocBlocks = false;
    controls.refresh();
    await popup.click();
    assert.equal(played.at(-1).text, 'ข้ามบทนี้');
    assert.equal(played.at(-1).emptyAfterOoc, undefined);

    // Selecting partially into OOC keeps only prose outside OOC.
    settings.stripOocBlocks = true;
    activeRange = {
        startContainer: mixedText,
        startOffset: 0,
        endContainer: mixedText,
        endOffset: 14, // 'ก่อน ((OOC: กล'
        cloneContents() {
            const clone = createElement('div');
            clone.append(mixedText.textContent.slice(0, 14));
            return clone;
        },
        cloneRange() {
            return this;
        },
        getBoundingClientRect: () => ({ left: 10, top: 140, bottom: 160, width: 100, height: 20 }),
    };
    docListeners.get('selectionchange')?.();
    await popup.click();
    assert.equal(played.at(-1).text, 'ก่อน');
    assert.equal(played.at(-1).emptyAfterOoc, undefined);
});
