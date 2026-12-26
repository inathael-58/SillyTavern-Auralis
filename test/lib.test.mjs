import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CUSTOM_MODEL_VALUE,
    DEFAULT_MODEL,
    buildCacheKey,
    cleanText,
    collectMessageSegments,
    extractMessageSegments,
    extractQuotePreceding,
    extractQuoteSpeaker,
    isGemini25Model,
    isVoiceDesignId,
    normalizePlaybackRate,
    resolveModel,
    resolveSpeaker,
    stitchWavBuffers,
    wavFilename,
} from '../src/lib.js';

const voices = ['first', 'npc', 'author', 'main', 'narrator'].map(id => ({ id }));
const bot = { narratorVoice: 'narrator', characterVoice: 'main', voiceMap: { มีนา: 'npc', อาร์ต: 'author' } };
const resolve = input => resolveSpeaker({ bot, voices, ...input });

function textNode(value) {
    return { nodeType: 3, textContent: value, parentElement: null };
}

function el(tag, attrs = {}, children = []) {
    const node = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        className: attrs.class ?? '',
        hidden: attrs.hidden === true,
        attributes: attrs,
        parentElement: null,
        childNodes: [],
    };
    node.childNodes = children.map(child => {
        const item = typeof child === 'string' ? textNode(child) : child;
        item.parentElement = node;
        return item;
    });
    return node;
}

function makeWav(pcmBytes, { sampleRate = 24000, channels = 1, bitsPerSample = 16, extraChunk = null } = {}) {
    const blockAlign = channels * (bitsPerSample / 8);
    const extraBytes = extraChunk ? 8 + extraChunk.data.length + (extraChunk.data.length & 1) : 0;
    const buffer = new ArrayBuffer(44 + extraBytes + pcmBytes.length);
    const view = new DataView(buffer);
    const out = new Uint8Array(buffer);
    const write = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, 'RIFF');
    view.setUint32(4, 36 + extraBytes + pcmBytes.length, true);
    write(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    let offset = 36;
    if (extraChunk) {
        write(offset, extraChunk.id);
        view.setUint32(offset + 4, extraChunk.data.length, true);
        out.set(extraChunk.data, offset + 8);
        offset += extraBytes;
    }
    write(offset, 'data');
    view.setUint32(offset + 4, pcmBytes.length, true);
    out.set(pcmBytes, offset + 8);
    return buffer;
}

test('cleans markup and emphasis while preserving Thai text and punctuation', () => {
    const text = '**สวัสดี** _มีนา_ \x60ไปกันเถอะ\x60!\n\t<hud>ซ่อน</hud> <code>secret</code> <!-- secret --> \x60\x60\x60js\nsecret\n\x60\x60\x60';
    assert.equal(cleanText(text), 'สวัสดี มีนา ไปกันเถอะ!');
    assert.equal(cleanText('<think>ไม่ต้องอ่าน</think>   '), '');
    assert.equal(cleanText(null), '');
});

test('resolves explicit speaker, nearby mapped name, then mapped author', () => {
    assert.deepEqual(resolve({ explicit: ' มีนา ', preceding: 'อาร์ต:', author: 'อาร์ต' }), {
        speaker: 'มีนา', voice: voices[1],
    });
    assert.equal(resolve({ preceding: 'เขาพูด มีนา： ', author: 'อาร์ต' }).voice, voices[1]);
    assert.equal(resolve({ preceding: 'อีกชื่อมีนา:', author: 'อาร์ต' }).voice, voices[2]);
});

test('falls back to default character voice then first library voice', () => {
    assert.equal(resolve({ author: 'คนอื่น' }).voice, voices[3]);
    assert.equal(resolve({ bot: { ...bot, characterVoice: 'deleted' } }).voice, voices[0]);
    assert.equal(resolve({ voices: [] }).voice, undefined);
});

test('uses the narrator voice for narration regardless of author or nearby names', () => {
    assert.deepEqual(resolve({ narration: true, explicit: 'มีนา', author: 'อาร์ต' }), {
        speaker: 'Narrator', voice: voices[4],
    });
    assert.equal(resolve({ narration: true, bot: { ...bot, narratorVoice: '' } }).voice, voices[0]);
});

test('extractMessageSegments preserves reading order, speaker rules, and EXCLUDED filters', () => {
    const root = el('div', { class: 'mes_text' }, [
        el('think', {}, ['ห้ามอ่านความคิด']),
        el('details', {}, [el('p', {}, ['ซ่อนใน details ปิด'])]),
        el('details', { open: '' }, [el('p', {}, ['เปิดอยู่จึงอ่านได้'])]),
        el('p', {}, [
            'มีนาหันมายิ้ม ',
            el('span', { 'data-speaker': 'มีนา' }, [el('q', {}, ['สวัสดีค่ะ', el('br'), 'พี่'])]),
            ' ก่อนเงียบไป',
            el('button', { class: 'aur-btn' }, ['อ่าน']),
        ]),
        el('p', {}, [
            'มีนา: ',
            el('q', {}, ['ไปกันเถอะ']),
        ]),
        el('p', {}, [
            el('q', {}, ['ประโยคของคนส่ง']),
            el('span', { 'aria-hidden': 'true' }, ['ซ่อนไว้']),
            el('div', { hidden: true }, ['ซ่อนอีกอัน']),
            el('table', {}, ['ตาราง']),
        ]),
    ]);

    const segments = extractMessageSegments(root, { author: 'อาร์ต', bot, voices });
    assert.deepEqual(segments, [
        { kind: 'narr', text: 'เปิดอยู่จึงอ่านได้', speaker: 'Narrator', voice: voices[4] },
        { kind: 'narr', text: 'มีนาหันมายิ้ม', speaker: 'Narrator', voice: voices[4] },
        { kind: 'quote', text: 'สวัสดีค่ะ พี่', speaker: 'มีนา', voice: voices[1] },
        { kind: 'narr', text: 'ก่อนเงียบไป', speaker: 'Narrator', voice: voices[4] },
        { kind: 'narr', text: 'มีนา:', speaker: 'Narrator', voice: voices[4] },
        { kind: 'quote', text: 'ไปกันเถอะ', speaker: 'มีนา', voice: voices[1] },
        { kind: 'quote', text: 'ประโยคของคนส่ง', speaker: 'อาร์ต', voice: voices[2] },
    ]);

    assert.deepEqual(extractMessageSegments(el('div', {}, [el('hud', {}, ['สถานะ'])]), { bot, voices }), []);
});

test('collectMessageSegments anchors the last narrated text or inline element around quotes and breaks', () => {
    const first = textNode('N1 ');
    const quote = el('q', {}, ['Q1']);
    const emphasis = el('em', {}, [first, el('br'), quote, ' N2', el('br'), 'N3']);
    const root = el('div', {}, [el('p', {}, [emphasis])]);

    const segments = collectMessageSegments(root);
    assert.deepEqual(segments.map(({ kind, text }) => [kind, text]), [
        ['narr', 'N1'],
        ['quote', 'Q1'],
        ['narr', 'N2 N3'],
    ]);
    assert.equal(segments[0].anchorNode, first);
    assert.equal(segments[0].trailingSpaceNodes[0], first);
    assert.equal(segments[1].anchorNode, quote);
    assert.equal(segments[2].anchorNode, emphasis);
});

test('extractMessageSegments reads a multiline narration run as one clip', () => {
    const root = el('div', {}, [el('p', {}, ['N1', el('br'), 'N2'])]);
    assert.deepEqual(extractMessageSegments(root, { bot, voices }), [
        { kind: 'narr', text: 'N1 N2', speaker: 'Narrator', voice: voices[4] },
    ]);
});

test('extractQuoteSpeaker walks up past empty data-speaker attributes and stops at root', () => {
    const blankQuote = el('q', { 'data-speaker': '   ' }, ['สวัสดี']);
    const mesText = el('div', { class: 'mes_text' }, [
        el('p', { 'data-speaker': 'มีนา' }, [blankQuote]),
    ]);
    el('div', { class: 'mes', 'data-speaker': 'อาร์ต' }, [mesText]);

    assert.equal(extractQuoteSpeaker(blankQuote, mesText), 'มีนา');

    const unlabelledQuote = el('q', { 'data-speaker': '' }, ['ไม่มีชื่อ']);
    const unlabelledText = el('div', { class: 'mes_text' }, [el('p', {}, [unlabelledQuote])]);
    el('div', { class: 'mes', 'data-speaker': 'อาร์ต' }, [unlabelledText]);
    assert.equal(extractQuoteSpeaker(unlabelledQuote, unlabelledText), '');
});

test('extractQuotePreceding matches extractMessageSegments across li, blockquote, p, and excluded nodes', () => {
    const liQuote = el('q', {}, ['สวัสดี']);
    const blockquoteQuote = el('q', {}, ['ว่าไง']);
    const secondInP = el('q', {}, ['สอง']);
    const directQuote = el('q', {}, ['ลอยอยู่']);
    const root = el('div', { class: 'mes_text' }, [
        el('ul', {}, [
            el('li', {}, ['มีนา: ', el('span', { hidden: true }, ['อาร์ต: ']), liQuote]),
        ]),
        el('blockquote', {}, ['อาร์ต: ', blockquoteQuote]),
        el('p', {}, ['มีนา: ', el('q', {}, ['หนึ่ง']), ' อาร์ต: ', secondInP]),
        el('p', {}, ['มีนา:']),
        directQuote,
    ]);

    assert.equal(extractQuotePreceding(liQuote, root), 'มีนา:');
    assert.equal(extractQuotePreceding(blockquoteQuote, root), 'อาร์ต:');
    assert.equal(extractQuotePreceding(secondInP, root), 'มีนา: อาร์ต:');
    assert.equal(extractQuotePreceding(directQuote, root), '');

    const segments = extractMessageSegments(root, { author: 'คนอื่น', bot, voices })
        .filter(segment => segment.kind === 'quote');
    assert.deepEqual(
        [liQuote, blockquoteQuote, secondInP, directQuote].map(q => resolve({
            preceding: extractQuotePreceding(q, root),
            author: 'คนอื่น',
        })),
        [segments[0], segments[1], segments[3], segments[4]].map(({ speaker, voice }) => ({ speaker, voice })),
    );
});

test('stitchWavBuffers joins PCM WAV buffers with a silence gap and supports extra RIFF chunks', async () => {
    const first = makeWav([1, 2, 3, 4], { sampleRate: 1000, extraChunk: { id: 'JUNK', data: [9, 8, 7] } });
    const second = makeWav([5, 6, 7, 8], { sampleRate: 1000 });

    const stitched = stitchWavBuffers([first, second], 10);
    assert.equal(stitched.type, 'audio/wav');
    const out = new Uint8Array(await stitched.arrayBuffer());
    const view = new DataView(out.buffer);
    const expectedGapBytes = 10 * 2; // 10ms at 1000 Hz, mono 16-bit
    assert.equal(String.fromCharCode(...out.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...out.slice(8, 12)), 'WAVE');
    assert.equal(view.getUint32(24, true), 1000);
    assert.equal(view.getUint32(40, true), 4 + expectedGapBytes + 4);
    assert.deepEqual(Array.from(out.slice(44, 48)), [1, 2, 3, 4]);
    assert.deepEqual(Array.from(out.slice(48, 48 + expectedGapBytes)), new Array(expectedGapBytes).fill(0));
    assert.deepEqual(Array.from(out.slice(48 + expectedGapBytes)), [5, 6, 7, 8]);

    // Single clip emits standard 44-byte WAV with no silence appended.
    const single = stitchWavBuffers([first], 180);
    const singleBytes = new Uint8Array(await single.arrayBuffer());
    assert.equal(singleBytes.byteLength, 48);
    assert.deepEqual(Array.from(singleBytes.slice(44)), [1, 2, 3, 4]);
});

test('stitchWavBuffers rejects empty input, non-WAV buffers, and mismatched audio formats', () => {
    assert.throws(() => stitchWavBuffers([]), /ไม่มีไฟล์เสียงสำหรับรวม/);
    assert.throws(() => stitchWavBuffers([Uint8Array.from([0x49, 0x44, 0x33, 0x03])]), /ไม่ใช่รูปแบบ WAV PCM/);

    const rate24k = makeWav([1, 2, 3, 4], { sampleRate: 24000 });
    const rate16k = makeWav([5, 6, 7, 8], { sampleRate: 16000 });
    assert.throws(() => stitchWavBuffers([rate24k, rate16k]), /รูปแบบเสียงของคลิปไม่ตรงกัน/);
});

test('includes model, voice, style, and cleaned text in collision-safe cache keys', () => {
    assert.equal(
        buildCacheKey('gemini-3.8-flash-lite-tts', 'Charon', 'calm', 'สวัสดี'),
        JSON.stringify(['gemini-3.8-flash-lite-tts', 'Charon', 'calm', 'สวัสดี']),
    );
    assert.equal(
        buildCacheKey('', 'voice_123', undefined, 'สวัสดี'),
        JSON.stringify(['', 'voice_123', '', 'สวัสดี']),
    );
    assert.equal(
        buildCacheKey('Charon', 'calm', 'สวัสดี'),
        JSON.stringify(['Charon', 'calm', 'สวัสดี']),
    );
    assert.notEqual(
        buildCacheKey(DEFAULT_MODEL, 'Charon', 'นุ่มนวล::ช้า', 'สวัสดี'),
        buildCacheKey(DEFAULT_MODEL, 'Charon', 'นุ่มนวล', 'ช้า::สวัสดี'),
    );
});

test('resolves models, detects Gemini 2.5 and voice design IDs, and normalizes playback rates', () => {
    assert.equal(resolveModel({}), DEFAULT_MODEL);
    assert.equal(resolveModel({ model: 'gemini-3.8-flash-lite-tts' }), 'gemini-3.8-flash-lite-tts');
    assert.equal(resolveModel({ model: CUSTOM_MODEL_VALUE, customModel: ' gemini-3.9-tts ' }), 'gemini-3.9-tts');
    assert.equal(resolveModel({ model: CUSTOM_MODEL_VALUE, customModel: '   ' }), '');

    assert.equal(isGemini25Model('gemini-2.5-flash-preview-tts'), true);
    assert.equal(isGemini25Model('gemini-2.5-pro-preview-tts'), true);
    assert.equal(isGemini25Model('gemini-3.8-flash-tts'), false);

    assert.equal(isVoiceDesignId('voice_n2maxtvum207'), true);
    assert.equal(isVoiceDesignId('Charon'), false);

    assert.equal(normalizePlaybackRate(1.15), 1.15);
    assert.equal(normalizePlaybackRate('0.85'), 0.85);
    assert.equal(normalizePlaybackRate(2.5), 1);
    assert.equal(normalizePlaybackRate(undefined), 1);
});

test('builds a timestamped wav filename safe for Thai names and paths', () => {
    const date = new Date(2026, 0, 2, 3, 4, 5);
    assert.equal(wavFilename(' มีนา / ผู้เล่า: * ', date), 'auralis_มีนา_ผู้เล่า_20260102_030405.wav');
    assert.equal(wavFilename('../', date), 'auralis_clip_20260102_030405.wav');
});
