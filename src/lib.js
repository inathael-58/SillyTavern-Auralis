export const DEFAULT_MODEL = 'gemini-3.8-flash-tts';
export const CUSTOM_MODEL_VALUE = '__custom__';

export const TTS_MODELS = Object.freeze([
    Object.freeze({ value: 'gemini-3.8-flash-tts', label: '3.8 Flash TTS' }),
    Object.freeze({ value: 'gemini-3.8-flash-lite-tts', label: '3.8 Flash Lite' }),
    Object.freeze({ value: 'gemini-2.5-flash-preview-tts', label: '2.5 Flash TTS' }),
    Object.freeze({ value: 'gemini-2.5-pro-preview-tts', label: '2.5 Pro TTS' }),
    Object.freeze({ value: CUSTOM_MODEL_VALUE, label: 'กำหนดเอง' }),
]);

export const PLAYBACK_RATES = Object.freeze([0.85, 1, 1.15, 1.25]);
export const STYLE_PRESETS = Object.freeze(['กระซิบ', 'นุ่มนวล', 'เข้มขรึม', 'เศร้า', 'ตื่นเต้น']);

const EXCLUDED_TAGS = new Set([
    'script',
    'style',
    'hud',
    'code',
    'pre',
    'think',
    'iframe',
    'svg',
    'table',
    'template',
    'noscript',
]);

const BLOCK_TAGS = new Set([
    'p',
    'div',
    'blockquote',
    'li',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'section',
    'article',
    'summary',
]);

export function cleanText(text) {
    return String(text ?? '')
        .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
        .replace(/(?:\x60{3,}|~{3,})[\s\S]*?(?:\x60{3,}|~{3,}|$)/g, ' ')
        .replace(/<(hud|code|pre|script|style|think|hidden|details)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
        .replace(/<(?:\/?[a-z][\w:-]*)\b[^>]*>/gi, ' ')
        .replace(/[*_\x60]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function resolveModel(settings) {
    const selected = typeof settings?.model === 'string' ? settings.model.trim() : '';
    if (selected === CUSTOM_MODEL_VALUE) {
        return typeof settings?.customModel === 'string' ? settings.customModel.trim() : '';
    }
    return selected || DEFAULT_MODEL;
}

export function isGemini25Model(model) {
    return /^gemini-2\.5-/i.test(String(model ?? '').trim());
}

export function isVoiceDesignId(voiceId) {
    return /^voice_/i.test(String(voiceId ?? '').trim());
}

export function normalizePlaybackRate(rate) {
    const value = Number(rate);
    return PLAYBACK_RATES.includes(value) ? value : 1;
}

export function resolveSpeaker({ explicit, preceding, author, narration = false, bot, voices }) {
    const findVoice = id => voices.find(voice => voice.id === id);
    if (narration) {
        return { speaker: 'Narrator', voice: findVoice(bot.narratorVoice) ?? voices[0] };
    }

    const names = Object.keys(bot.voiceMap);
    const before = String(preceding ?? '').trimEnd().replace(/[:：]\s*$/, '').trimEnd();
    const nearby = names
        .filter(name => {
            if (before === name) return true;
            if (!before.endsWith(name)) return false;
            return /[\s\p{P}]/u.test(before.charAt(before.length - name.length - 1));
        })
        .sort((a, b) => b.length - a.length)[0];
    const speaker = explicit?.trim() || nearby || author?.trim() || 'ตัวละคร';
    const mapped = Object.hasOwn(bot.voiceMap, speaker) ? findVoice(bot.voiceMap[speaker]) : undefined;
    return { speaker, voice: mapped ?? findVoice(bot.characterVoice) ?? voices[0] };
}

function getAttr(node, name) {
    if (typeof node?.getAttribute === 'function') return node.getAttribute(name);
    if (node?.attributes && typeof node.attributes === 'object') {
        if (typeof node.attributes.get === 'function') return node.attributes.get(name) ?? null;
        if (Object.hasOwn(node.attributes, name)) return node.attributes[name];
    }
    return null;
}

function hasAttr(node, name) {
    if (typeof node?.hasAttribute === 'function') return node.hasAttribute(name);
    return getAttr(node, name) != null;
}

function hasClass(node, name) {
    if (node?.classList?.contains) return node.classList.contains(name);
    return String(node?.className ?? '').split(/\s+/).includes(name);
}

function isExcludedElement(node) {
    const tag = String(node?.tagName ?? '').toLowerCase();
    if (!tag) return false;
    if (EXCLUDED_TAGS.has(tag)) return true;
    if (tag === 'details' && !hasAttr(node, 'open')) return true;
    if (node.hidden === true || hasAttr(node, 'hidden')) return true;
    if (getAttr(node, 'aria-hidden') === 'true') return true;
    if (hasClass(node, 'aur-btn')) return true;
    return false;
}

function childList(node) {
    if (!node) return [];
    if (node.childNodes && typeof node.childNodes[Symbol.iterator] === 'function') {
        return Array.from(node.childNodes);
    }
    if (Array.isArray(node.children)) return node.children;
    return [];
}

function collectPlainText(node, parts) {
    if (!node) return;
    if (node.nodeType === 3) {
        parts.push(node.textContent ?? node.nodeValue ?? '');
        return;
    }
    if (node.nodeType !== 1 || isExcludedElement(node)) return;
    const tag = String(node.tagName ?? '').toLowerCase();
    if (tag === 'br') {
        parts.push(' ');
        return;
    }
    for (const child of childList(node)) collectPlainText(child, parts);
}

export function extractQuoteSpeaker(quote, root = null) {
    let cur = quote;
    while (cur) {
        const value = getAttr(cur, 'data-speaker')?.trim();
        if (value) return value;
        if (cur === root) break;
        cur = cur.parentElement ?? cur.parentNode ?? null;
    }
    return '';
}

export function extractQuotePreceding(quote, root = null) {
    if (!quote) return '';
    let container = quote.parentElement ?? quote.parentNode ?? null;
    while (container && container !== root) {
        const tag = String(container.tagName ?? '').toLowerCase();
        if (BLOCK_TAGS.has(tag)) break;
        container = container.parentElement ?? container.parentNode ?? null;
    }
    if (!container) return '';

    const parts = [];
    let found = false;

    function walk(node, isContainer) {
        if (!node || found) return;
        if (node === quote) {
            found = true;
            return;
        }
        if (node.nodeType === 3) {
            parts.push(node.textContent ?? node.nodeValue ?? '');
            return;
        }
        if (node.nodeType !== 1) return;
        if (!isContainer && isExcludedElement(node)) return;
        const tag = String(node.tagName ?? '').toLowerCase();
        if (tag === 'br') {
            parts.push(' ');
            return;
        }
        if (tag === 'q') return;
        if (!isContainer && BLOCK_TAGS.has(tag)) return;
        for (const child of childList(node)) {
            walk(child, false);
            if (found) return;
        }
    }

    walk(container, true);
    return found ? cleanText(parts.join('')) : '';
}

export function collectMessageSegments(root) {
    const segments = [];
    let narrBuffer = [];
    let blockPreceding = [];
    let anchorNode;
    let trailingSpaceNodes = [];
    let endsWithBreak = false;

    function flushNarration(beforeQuote = false) {
        const text = cleanText(narrBuffer.join(''));
        if (text) {
            segments.push({
                kind: 'narr',
                text,
                anchorNode,
                trailingSpaceNodes: beforeQuote || endsWithBreak ? trailingSpaceNodes : [],
            });
        }
        narrBuffer = [];
        anchorNode = undefined;
        trailingSpaceNodes = [];
        endsWithBreak = false;
    }

    function walk(node, inheritedSpeaker, isRoot = false) {
        if (!node) return;
        if (node.nodeType === 3) {
            const value = node.textContent ?? node.nodeValue ?? '';
            if (value) {
                narrBuffer.push(value);
                blockPreceding.push(value);
                if (value.trim()) {
                    anchorNode = node;
                    trailingSpaceNodes = value === value.trimEnd() ? [] : [node];
                    endsWithBreak = false;
                } else if (anchorNode && !endsWithBreak) {
                    trailingSpaceNodes.push(node);
                }
            }
            return;
        }
        if (node.nodeType !== 1) return;
        if (!isRoot && isExcludedElement(node)) return;

        const tag = String(node.tagName ?? '').toLowerCase();
        const speakerAttr = getAttr(node, 'data-speaker');
        const nextSpeaker = speakerAttr?.trim() || inheritedSpeaker;

        if (tag === 'br') {
            narrBuffer.push(' ');
            blockPreceding.push(' ');
            endsWithBreak = true;
            return;
        }

        if (tag === 'q') {
            flushNarration(true);
            const parts = [];
            for (const child of childList(node)) collectPlainText(child, parts);
            const text = cleanText(parts.join(''));
            if (text) {
                segments.push({
                    kind: 'quote',
                    text,
                    anchorNode: node,
                    explicit: nextSpeaker,
                    preceding: cleanText(blockPreceding.join('')),
                });
            }
            return;
        }

        const isBlock = !isRoot && BLOCK_TAGS.has(tag);
        if (isBlock) {
            flushNarration();
            const previousPreceding = blockPreceding;
            blockPreceding = [];
            for (const child of childList(node)) walk(child, nextSpeaker, false);
            flushNarration();
            blockPreceding = previousPreceding;
            return;
        }

        const previousAnchor = anchorNode;
        for (const child of childList(node)) walk(child, nextSpeaker, false);
        // Keep the button outside formatting unless that would move it past a line break.
        if (!isRoot && !endsWithBreak && anchorNode && anchorNode !== previousAnchor) anchorNode = node;
    }

    walk(root, '', true);
    flushNarration();
    return segments;
}

export function extractMessageSegments(root, { author, bot, voices = [] } = {}) {
    if (!bot) return [];
    return collectMessageSegments(root).map(({ kind, text, explicit, preceding }) => ({
        kind,
        text,
        ...resolveSpeaker({ narration: kind === 'narr', explicit, preceding, author, bot, voices }),
    }));
}

function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    return null;
}

function readAscii(bytes, offset, length) {
    let out = '';
    for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i]);
    return out;
}

function parseWavBuffer(input) {
    const bytes = toUint8Array(input);
    if (!bytes || bytes.byteLength < 12 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
        throw new Error('รวมไฟล์เสียงไม่ได้ · พบคลิปที่ไม่ใช่รูปแบบ WAV PCM');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let audioFormat = 0;
    let channels = 0;
    let sampleRate = 0;
    let bitsPerSample = 0;
    let pcm = null;

    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
        const id = readAscii(bytes, offset, 4);
        const size = view.getUint32(offset + 4, true);
        const start = offset + 8;
        const chunkLen = Math.min(size, Math.max(0, bytes.byteLength - start));
        if (id === 'fmt ' && chunkLen >= 16) {
            audioFormat = view.getUint16(start, true);
            channels = view.getUint16(start + 2, true);
            sampleRate = view.getUint32(start + 4, true);
            bitsPerSample = view.getUint16(start + 14, true);
        } else if (id === 'data') {
            pcm = bytes.subarray(start, start + chunkLen);
        }
        offset = start + size + (size & 1);
    }

    if (audioFormat !== 1 || !channels || !sampleRate || !bitsPerSample || bitsPerSample % 8 !== 0 || !pcm) {
        throw new Error('รวมไฟล์เสียงไม่ได้ · พบคลิปที่ไม่ใช่รูปแบบ WAV PCM');
    }
    const blockAlign = channels * (bitsPerSample / 8);
    const alignedLength = pcm.byteLength - (pcm.byteLength % blockAlign);
    return {
        channels,
        sampleRate,
        bitsPerSample,
        blockAlign,
        pcm: pcm.subarray(0, alignedLength),
    };
}

export function stitchWavBuffers(wavArrayBuffers, gapMs = 180) {
    if (!Array.isArray(wavArrayBuffers) || !wavArrayBuffers.length) {
        throw new Error('ไม่มีไฟล์เสียงสำหรับรวม');
    }
    const clips = wavArrayBuffers.map(parseWavBuffer);
    const { channels, sampleRate, bitsPerSample, blockAlign } = clips[0];
    for (let i = 1; i < clips.length; i++) {
        const clip = clips[i];
        if (clip.channels !== channels || clip.sampleRate !== sampleRate || clip.bitsPerSample !== bitsPerSample) {
            throw new Error('รวมไฟล์เสียงไม่ได้ · รูปแบบเสียงของคลิปไม่ตรงกัน');
        }
    }

    const safeGapMs = Number.isFinite(Number(gapMs)) ? Math.max(0, Number(gapMs)) : 180;
    const gapFrames = clips.length > 1 ? Math.round((sampleRate * safeGapMs) / 1000) : 0;
    const gapBytes = gapFrames * blockAlign;

    let totalData = gapBytes * (clips.length - 1);
    for (const clip of clips) totalData += clip.pcm.byteLength;

    const buffer = new ArrayBuffer(44 + totalData);
    const view = new DataView(buffer);
    const write = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, 'RIFF');
    view.setUint32(4, 36 + totalData, true);
    write(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    write(36, 'data');
    view.setUint32(40, totalData, true);

    const out = new Uint8Array(buffer);
    let cursor = 44;
    for (let i = 0; i < clips.length; i++) {
        out.set(clips[i].pcm, cursor);
        cursor += clips[i].pcm.byteLength;
        if (i < clips.length - 1 && gapBytes > 0) {
            if (bitsPerSample === 8) out.fill(0x80, cursor, cursor + gapBytes);
            cursor += gapBytes;
        }
    }
    return new Blob([buffer], { type: 'audio/wav' });
}

export function buildCacheKey(first, second, third, fourth) {
    if (arguments.length === 3) {
        return JSON.stringify([first ?? '', second ?? '', third ?? '']);
    }
    return JSON.stringify([first ?? '', second ?? '', third ?? '', fourth ?? '']);
}

export function wavFilename(speaker, date = new Date()) {
    const pad = value => String(value).padStart(2, '0');
    const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('');
    const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join('');
    const safe = Array.from(String(speaker ?? '').normalize('NFC')
        .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '_')
        .replace(/^_+|_+$/g, '')).slice(0, 60).join('');
    return ['auralis', safe || 'clip', day, time].join('_') + '.wav';
}

export function isNewerVersion(remote, current) {
    const parse = value => String(value ?? '').trim().replace(/^v/i, '').split('.').map(part => Number.parseInt(part, 10) || 0);
    const next = parse(remote);
    const prev = parse(current);
    for (let i = 0; i < Math.max(next.length, prev.length); i++) {
        const diff = (next[i] ?? 0) - (prev[i] ?? 0);
        if (diff !== 0) return diff > 0;
    }
    return false;
}
