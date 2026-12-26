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
export const DEFAULT_MAX_CHUNK_CHARS = 450;
export const NO_TEXT_ERROR = 'ไม่มีข้อความให้อ่าน';
export const NO_TEXT_AFTER_OOC_ERROR = 'ไม่มีข้อความให้อ่านหลังข้าม OOC';

const OOC_PAREN_RE = /\(\s*[*_]*ooc[*_]*(?=\s*(?:\)|[:：\-–—]))/iy;
const OOC_BRACKET_RE = /\[\s*[*_]*ooc[*_]*(?=\s*(?:\]|[:：\-–—]))/iy;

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

function joinAfterRemoval(left, right) {
    if (!left) return right.replace(/^(?:[ \t]*\r?\n)*[ \t]*/, '');
    if (!right) return left.replace(/[ \t]*(?:\r?\n[ \t]*)*$/, '');

    const leftLineEnd = /[ \t]*\r?\n[ \t]*$/.test(left);
    const rightLineStart = /^[ \t]*\r?\n/.test(right);
    if (leftLineEnd && rightLineStart) {
        if (/\r?\n[ \t]*\r?\n[ \t]*$/.test(left)) {
            return left.replace(/[ \t]*$/, '') + right.replace(/^(?:[ \t]*\r?\n)+/, '');
        }
        return left.replace(/[ \t]*$/, '') + right.replace(/^[ \t]*\r?\n/, '');
    }
    if (leftLineEnd) return left.replace(/[ \t]*$/, '') + right.replace(/^[ \t]+/, '');
    if (rightLineStart) return left.replace(/[ \t]+$/, '') + right;

    const leftSpace = /[ \t]+$/.test(left);
    const rightSpace = /^[ \t]+/.test(right);
    if (leftSpace && rightSpace) return left.replace(/[ \t]+$/, ' ') + right.replace(/^[ \t]+/, '');
    if (leftSpace) return left.replace(/[ \t]+$/, ' ') + right;
    if (rightSpace) return left + right.replace(/^[ \t]+/, ' ');
    return left + right;
}

function findOocRanges(source) {
    const hasParen = source.includes('(') && source.includes(')');
    const hasBracket = source.includes('[') && source.includes(']');
    if (!hasParen && !hasBracket) return [];

    const n = source.length;
    const parenMatch = hasParen ? new Int32Array(n).fill(-1) : null;
    const bracketMatch = hasBracket ? new Int32Array(n).fill(-1) : null;
    const parenStack = parenMatch ? [] : null;
    const bracketStack = bracketMatch ? [] : null;

    for (let j = 0; j < n; j++) {
        const ch = source[j];
        if (parenMatch) {
            if (ch === '(') parenStack.push(j);
            else if (ch === ')' && parenStack.length) parenMatch[parenStack.pop()] = j + 1;
        }
        if (bracketMatch) {
            if (ch === '[') bracketStack.push(j);
            else if (ch === ']' && bracketStack.length) bracketMatch[bracketStack.pop()] = j + 1;
        }
    }

    const hasDoubleParen = hasParen && source.includes('((') && source.includes('))');
    const doubleMatch = hasDoubleParen ? new Int32Array(n).fill(-1) : null;
    if (doubleMatch) {
        const dpStack = [];
        for (let j = 0; j < n; j++) {
            const ch = source[j];
            if (ch === '(') {
                if (source[j + 1] === '(') {
                    dpStack.push(j);
                    j += 1;
                } else {
                    dpStack.push(-1);
                }
            } else if (ch === ')' && dpStack.length) {
                if (dpStack[dpStack.length - 1] === -1) {
                    dpStack.pop();
                } else if (source[j + 1] === ')') {
                    doubleMatch[dpStack.pop()] = j + 2;
                    j += 1;
                }
            }
        }
    }

    const ranges = [];
    let i = 0;
    while (i < n) {
        const ch = source[i];
        let end = -1;

        if (ch === '(' && parenMatch) {
            if (source[i + 1] === '(') {
                if (doubleMatch && doubleMatch[i] !== -1) {
                    end = doubleMatch[i];
                } else if (parenMatch[i] !== -1 && parenMatch[i] === parenMatch[i + 1] + 1) {
                    end = parenMatch[i];
                }
            }
            if (end === -1 && parenMatch[i] !== -1) {
                OOC_PAREN_RE.lastIndex = i;
                if (OOC_PAREN_RE.test(source)) end = parenMatch[i];
            }
        } else if (ch === '[' && bracketMatch) {
            const closeEnd = bracketMatch[i];
            if (closeEnd !== -1) {
                OOC_BRACKET_RE.lastIndex = i;
                if (OOC_BRACKET_RE.test(source)) end = closeEnd;
            }
        }

        if (end !== -1) {
            ranges.push([i, end]);
            i = end;
        } else {
            i += 1;
        }
    }

    return ranges;
}

export function stripOocText(text) {
    const source = String(text ?? '');
    if (!source) return '';

    const ranges = findOocRanges(source);
    if (!ranges.length) return source;

    const pieces = [];
    let cursor = 0;
    for (const [start, end] of ranges) {
        pieces.push(source.slice(cursor, start));
        cursor = end;
    }
    pieces.push(source.slice(cursor));

    if (!/\S/.test(pieces[0])) pieces[0] = '';
    if (!/\S/.test(pieces[pieces.length - 1])) pieces[pieces.length - 1] = '';

    let out = pieces[0];
    for (let index = 1; index < pieces.length; index++) {
        out = joinAfterRemoval(out, pieces[index]);
    }
    return out;
}

export function cleanText(text, { stripOoc = false } = {}) {
    let cleaned = String(text ?? '')
        .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
        .replace(/(?:\x60{3,}|~{3,})[\s\S]*?(?:\x60{3,}|~{3,}|$)/g, ' ')
        .replace(/<(hud|code|pre|script|style|think|hidden|details)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
        .replace(/<(?:\/?[a-z][\w:-]*)\b[^>]*>/gi, ' ')
        .replace(/[*_\x60]/g, '');
    if (stripOoc) cleaned = stripOocText(cleaned);
    return cleaned.replace(/\s+/g, ' ').trim();
}

function splitCodePoints(token, limit) {
    const chunks = [];
    let current = '';
    for (const char of Array.from(token)) {
        if (current && current.length + char.length > limit) {
            const trimmed = current.trim();
            if (trimmed) chunks.push(trimmed);
            current = char;
        } else {
            current += char;
        }
    }
    const tail = current.trim();
    if (tail) chunks.push(tail);
    return chunks;
}

function packSegments(pieces, limit, onOversized) {
    const chunks = [];
    let current = '';

    for (const rawPiece of pieces) {
        if (!rawPiece) continue;
        if (!current) {
            const start = rawPiece.trimStart();
            if (!start) continue;
            const trimmedStart = start.trim();
            if (trimmedStart.length > limit) {
                chunks.push(...onOversized(trimmedStart, limit));
            } else {
                current = start;
            }
            continue;
        }

        if ((current + rawPiece).trim().length <= limit) {
            current += rawPiece;
            continue;
        }

        const flushed = current.trim();
        if (flushed) chunks.push(flushed);
        current = '';

        const start = rawPiece.trimStart();
        if (!start) continue;
        const trimmedStart = start.trim();
        if (trimmedStart.length > limit) {
            chunks.push(...onOversized(trimmedStart, limit));
        } else {
            current = start;
        }
    }

    const tail = current.trim();
    if (tail) chunks.push(tail);
    return chunks;
}

export function chunkText(text, maxChars = DEFAULT_MAX_CHUNK_CHARS) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) return [];

    const parsed = Number(maxChars);
    const limit = Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : DEFAULT_MAX_CHUNK_CHARS;
    if (trimmed.length <= limit) return [trimmed];

    const hasSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function';
    const splitWords = sentence => {
        const words = hasSegmenter
            ? Array.from(new Intl.Segmenter('th', { granularity: 'word' }).segment(sentence), part => part.segment)
            : sentence.split(/(\s+)/);
        return packSegments(words, limit, splitCodePoints);
    };

    if (!hasSegmenter) return splitWords(trimmed);

    const sentences = Array.from(
        new Intl.Segmenter('th', { granularity: 'sentence' }).segment(trimmed),
        part => part.segment,
    );
    return packSegments(sentences, limit, splitWords);
}

export function expandSegments(segments, { stripOoc = false, maxChars = DEFAULT_MAX_CHUNK_CHARS } = {}) {
    const out = [];
    for (const segment of Array.isArray(segments) ? segments : []) {
        const cleaned = cleanText(segment?.text, { stripOoc });
        if (!cleaned) continue;
        for (const chunk of chunkText(cleaned, maxChars)) {
            out.push({ ...segment, text: chunk });
        }
    }
    return out;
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

function maskNonProseForOocScan(flat) {
    const blank = match => ' '.repeat(match.length);
    return flat
        .replace(/<!--[\s\S]*?(?:-->|$)/g, blank)
        .replace(/(?:\x60{3,}|~{3,})[\s\S]*?(?:\x60{3,}|~{3,}|$)/g, blank)
        .replace(/<(hud|code|pre|script|style|think|hidden|details)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, blank);
}

function sliceOutsideRanges(raw, nodeStart, localStart, localEnd, ranges, cursor = { index: 0 }) {
    const start = Math.max(0, Math.min(raw.length, localStart));
    const end = Math.max(start, Math.min(raw.length, localEnd));
    if (start === end) return '';
    if (!ranges?.length) return raw.slice(start, end);

    const absStart = nodeStart + start;
    const absEnd = nodeStart + end;
    let i = cursor.index;
    while (i < ranges.length && ranges[i][1] <= absStart) i += 1;
    cursor.index = i;

    let pos = absStart;
    let kept = '';
    while (i < ranges.length) {
        const [rStart, rEnd] = ranges[i];
        if (rStart >= absEnd) break;
        if (rStart > pos) kept += raw.slice(pos - nodeStart, rStart - nodeStart);
        if (rEnd > pos) pos = rEnd;
        if (rEnd <= absEnd) {
            i += 1;
            cursor.index = i;
        } else {
            break;
        }
    }
    if (pos < absEnd) kept += raw.slice(pos - nodeStart, absEnd - nodeStart);
    return kept;
}

function analyzeOocDom(root) {
    const flatParts = [];
    const entries = [];
    const nodeMap = new Map();
    let offset = 0;

    function flatten(node, isRoot = false) {
        if (!node) return;
        if (node.nodeType === 3) {
            const raw = node.textContent ?? node.nodeValue ?? '';
            if (raw) {
                const entry = { node, raw, start: offset, end: offset + raw.length };
                entries.push(entry);
                nodeMap.set(node, entry);
                flatParts.push(raw);
                offset += raw.length;
            }
            return;
        }
        if (node.nodeType !== 1) return;
        if (!isRoot && isExcludedElement(node)) return;
        const tag = String(node.tagName ?? '').toLowerCase();
        if (tag === 'br') {
            flatParts.push(' ');
            offset += 1;
            return;
        }
        const isBlock = !isRoot && BLOCK_TAGS.has(tag);
        if (isBlock) {
            flatParts.push('\n');
            offset += 1;
        }
        for (const child of childList(node)) flatten(child, false);
        if (isBlock) {
            flatParts.push('\n');
            offset += 1;
        }
    }

    flatten(root, true);
    const ranges = findOocRanges(maskNonProseForOocScan(flatParts.join('')));
    if (!ranges.length) return null;
    return { entries, nodeMap, ranges };
}

function buildOocMask(root) {
    const analysis = analyzeOocDom(root);
    if (!analysis) return null;

    const { entries, ranges } = analysis;
    const mask = new Map();
    const cursor = { index: 0 };
    for (const entry of entries) {
        mask.set(entry.node, sliceOutsideRanges(entry.raw, entry.start, 0, entry.raw.length, ranges, cursor));
    }
    return mask;
}

export function extractRangeText(root, range, { stripOoc = false } = {}) {
    if (!root || !range) return '';
    const { startContainer, startOffset, endContainer, endOffset } = range;
    if (!startContainer || !endContainer) return '';
    if (typeof startOffset !== 'number' || typeof endOffset !== 'number') return '';
    if (startContainer === endContainer && startOffset >= endOffset) return '';

    const analysis = stripOoc ? analyzeOocDom(root) : null;
    const rangeCursor = { index: 0 };
    const parts = [];
    let inRange = false;
    let done = false;

    function visit(node, excluded, isRoot = false) {
        if (!node || done) return;
        const nextExcluded = excluded || (!isRoot && isExcludedElement(node));

        if (node.nodeType === 3) {
            const raw = node.textContent ?? node.nodeValue ?? '';
            const isStart = node === startContainer;
            const isEnd = node === endContainer;
            if (!inRange && !isStart) {
                if (isEnd) done = true;
                return;
            }
            const localStart = isStart ? Math.max(0, Math.min(raw.length, startOffset)) : 0;
            const localEnd = isEnd ? Math.max(localStart, Math.min(raw.length, endOffset)) : raw.length;
            if (isStart) inRange = true;
            if (!nextExcluded && localEnd > localStart) {
                const entry = analysis?.nodeMap.get(node);
                parts.push(entry
                    ? sliceOutsideRanges(entry.raw, entry.start, localStart, localEnd, analysis.ranges, rangeCursor)
                    : raw.slice(localStart, localEnd));
            }
            if (isEnd) {
                inRange = false;
                done = true;
            }
            return;
        }

        if (node.nodeType !== 1) return;
        const tag = String(node.tagName ?? '').toLowerCase();
        const isStart = node === startContainer;
        const isEnd = node === endContainer;
        const children = childList(node);
        const startIdx = isStart ? Math.max(0, Math.min(children.length, startOffset)) : -1;
        const endIdx = isEnd ? Math.max(0, Math.min(children.length, endOffset)) : -1;
        const isBlock = !isRoot && BLOCK_TAGS.has(tag);

        if (tag === 'br') {
            if (isStart) inRange = true;
            if (inRange && !nextExcluded) parts.push(' ');
            if (isEnd) {
                inRange = false;
                done = true;
            }
            return;
        }

        if (isBlock && inRange && !nextExcluded) parts.push(' ');

        for (let idx = 0; idx <= children.length; idx++) {
            if (isStart && idx === startIdx) inRange = true;
            if (isEnd && idx === endIdx) {
                inRange = false;
                done = true;
                return;
            }
            if (idx < children.length) {
                visit(children[idx], nextExcluded, false);
                if (done) return;
            }
        }

        if (isBlock && inRange && !nextExcluded) parts.push(' ');
    }

    visit(root, false, true);
    return cleanText(parts.join(''));
}

function collectPlainText(node, parts, mask = null) {
    if (!node) return;
    if (node.nodeType === 3) {
        parts.push(mask ? (mask.get(node) ?? '') : (node.textContent ?? node.nodeValue ?? ''));
        return;
    }
    if (node.nodeType !== 1 || isExcludedElement(node)) return;
    const tag = String(node.tagName ?? '').toLowerCase();
    if (tag === 'br') {
        parts.push(' ');
        return;
    }
    for (const child of childList(node)) collectPlainText(child, parts, mask);
}

export function extractQuoteText(quote, root = null, { stripOoc = false } = {}) {
    if (!quote) return '';
    const mask = stripOoc ? buildOocMask(root ?? quote) : null;
    const parts = [];
    for (const child of childList(quote)) collectPlainText(child, parts, mask);
    return cleanText(parts.join(''));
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

export function extractQuotePreceding(quote, root = null, { stripOoc = false } = {}) {
    if (!quote) return '';
    let container = quote.parentElement ?? quote.parentNode ?? null;
    while (container && container !== root) {
        const tag = String(container.tagName ?? '').toLowerCase();
        if (BLOCK_TAGS.has(tag)) break;
        container = container.parentElement ?? container.parentNode ?? null;
    }
    if (!container) return '';

    const mask = stripOoc ? buildOocMask(root ?? container) : null;
    const parts = [];
    let found = false;

    function walk(node, isContainer) {
        if (!node || found) return;
        if (node === quote) {
            found = true;
            return;
        }
        if (node.nodeType === 3) {
            parts.push(mask ? (mask.get(node) ?? '') : (node.textContent ?? node.nodeValue ?? ''));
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

export function collectMessageSegments(root, { stripOoc = false } = {}) {
    const mask = stripOoc ? buildOocMask(root) : null;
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
            const raw = node.textContent ?? node.nodeValue ?? '';
            const value = mask ? (mask.get(node) ?? '') : raw;
            if (value) {
                narrBuffer.push(value);
                blockPreceding.push(value);
                if (value.trim()) {
                    anchorNode = node;
                    trailingSpaceNodes = raw === raw.trimEnd() ? [] : [node];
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
            const parts = [];
            for (const child of childList(node)) collectPlainText(child, parts, mask);
            const text = cleanText(parts.join(''));
            if (text) {
                flushNarration(true);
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

export function extractMessageSegments(root, { author, bot, voices = [], stripOoc = false } = {}) {
    if (!bot) return [];
    return collectMessageSegments(root, { stripOoc }).map(({ kind, text, explicit, preceding }) => ({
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
