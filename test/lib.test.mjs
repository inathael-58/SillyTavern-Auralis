import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CUSTOM_MODEL_VALUE,
    DEFAULT_MAX_CHUNK_CHARS,
    DEFAULT_MODEL,
    buildCacheKey,
    chunkText,
    cleanText,
    collectMessageSegments,
    expandSegments,
    extractMessageSegments,
    extractQuotePreceding,
    extractQuoteSpeaker,
    extractQuoteText,
    extractRangeText,
    isGemini25Model,
    isVoiceDesignId,
    normalizePlaybackRate,
    resolveModel,
    resolveSpeaker,
    stitchWavBuffers,
    stripOocText,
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

test('stripOocText removes explicit OOC markers while preserving normal parens, brackets, and spacing', () => {
    assert.equal(stripOocText('((ขอพักฉากนี้ก่อนนะ))'), '');
    assert.equal(stripOocText('((OOC: พักสักครู่))'), '');
    assert.equal(stripOocText('(OOC: พักก่อน)'), '');
    assert.equal(stripOocText('(ooc - side note)'), '');
    assert.equal(stripOocText('(OOC：โน้ตแบบโคลอนเต็ม)'), '');
    assert.equal(stripOocText('(OOC)'), '');
    assert.equal(stripOocText('[OOC: จบฉาก]'), '');
    assert.equal(stripOocText('[ooc - end]'), '');
    assert.equal(stripOocText('[OOC：จบ]'), '');
    assert.equal(stripOocText('[OOC]'), '');
    assert.equal(stripOocText('สวัสดี((OOC: โน้ต\nหลายบรรทัด))ครับ'), 'สวัสดีครับ');
    assert.equal(stripOocText('Hello ((OOC: nested (detail))) world'), 'Hello world');
    assert.equal(stripOocText('ก่อน (OOC: หมายเหตุ (ย่อย)) หลัง'), 'ก่อน หลัง');
    assert.equal(stripOocText('ก่อน [OOC: รายละเอียด [ย่อย]] หลัง'), 'ก่อน หลัง');
    assert.equal(stripOocText('บรรทัดหนึ่ง\n((OOC: ข้าม))\nบรรทัดสอง'), 'บรรทัดหนึ่ง\nบรรทัดสอง');
    assert.equal(stripOocText('  ((OOC: เว้นวรรค))  '), '');

    // Normal narrative parentheses, brackets, and similar words must remain intact.
    assert.equal(stripOocText('(เขาถอนหายใจเบาๆ)'), '(เขาถอนหายใจเบาๆ)');
    assert.equal(stripOocText('[ห้องสมุดชั้นสอง]'), '[ห้องสมุดชั้นสอง]');
    assert.equal(stripOocText('(OOC ย่อมาจาก Out of Character)'), '(OOC ย่อมาจาก Out of Character)');
    assert.equal(stripOocText('[OOC stands for Out of Character]'), '[OOC stands for Out of Character]');
    assert.equal(stripOocText('(oocyte) และ [room]'), '(oocyte) และ [room]');
    assert.equal(stripOocText('ข้อความปกติ (ยังมีอยู่) [ครบถ้วน]'), 'ข้อความปกติ (ยังมีอยู่) [ครบถ้วน]');
    assert.equal(stripOocText('((ไม่ปิดวงเล็บ'), '((ไม่ปิดวงเล็บ');
});

test('unclosed OOC openers keep earlier text intact and still evaluate later closed blocks separately', () => {
    const cases = [
        ['[OOC: ยังไม่จบ', 'ข้อความปกติ', '[OOC: พัก]'],
        ['(OOC: ยังไม่จบ', 'ข้อความปกติ', '(OOC: พัก)'],
        ['((ยังไม่จบ', 'ข้อความปกติ', '((พัก))'],
        ['((OOC: ยังไม่จบ', 'ข้อความปกติ', '((OOC: พัก))'],
    ];

    for (const [first, middle, last] of cases) {
        assert.equal(stripOocText(`${first}\n\n${middle}\n\n${last}`), `${first}\n\n${middle}`);
        const root = el('div', { class: 'mes_text' }, [
            el('p', {}, [first]),
            el('p', {}, [middle]),
            el('p', {}, [last]),
        ]);
        assert.deepEqual(
            extractMessageSegments(root, { author: 'อาร์ต', bot, voices, stripOoc: true }).map(s => [s.kind, s.text]),
            [['narr', first], ['narr', middle]],
        );
    }

    const normalAfterUnclosed = [
        ['[OOC: ยังไม่จบ', 'ข้อความปกติ', '[ห้องสมุดชั้นสอง]'],
        ['(OOC: ยังไม่จบ', 'ข้อความปกติ', '(เขาถอนหายใจเบาๆ)'],
    ];
    for (const [first, middle, last] of normalAfterUnclosed) {
        assert.equal(stripOocText(`${first}\n\n${middle}\n\n${last}`), `${first}\n\n${middle}\n\n${last}`);
        const root = el('div', { class: 'mes_text' }, [
            el('p', {}, [first]),
            el('p', {}, [middle]),
            el('p', {}, [last]),
        ]);
        assert.deepEqual(
            extractMessageSegments(root, { author: 'อาร์ต', bot, voices, stripOoc: true }).map(s => [s.kind, s.text]),
            [['narr', first], ['narr', middle], ['narr', last]],
        );
    }
});

test('single-pass OOC matcher preserves ordinary nested parens and stays linear on ~60k unclosed openers', () => {
    assert.equal(stripOocText('((x + 1) * (y + 2))'), '((x + 1) * (y + 2))');
    assert.equal(stripOocText('(((OOC: พัก)) ต่อ)'), '( ต่อ)');
    assert.equal(cleanText('(((OOC: พัก)) ต่อ)', { stripOoc: true }), '( ต่อ)');

    const stressCases = [
        ['[OOC: เปิดค้าง ', '[OOC: ปิดท้าย]'],
        ['(OOC: เปิดค้าง ', '(OOC: ปิดท้าย)'],
        ['((เปิดค้าง ', '((ปิดท้าย))'],
    ];

    for (const [opener, trailer] of stressCases) {
        const prefix = opener.repeat(4000);
        const full = prefix + trailer;
        assert.ok(full.length >= 40_000);
        assert.equal(stripOocText(full), prefix.trimEnd());

        const root = el('div', { class: 'mes_text' }, [
            el('p', {}, [prefix]),
            el('p', {}, [trailer]),
        ]);
        const start = performance.now();
        const segments = collectMessageSegments(root, { stripOoc: true });
        const elapsed = performance.now() - start;
        assert.equal(segments.length, 1);
        assert.equal(segments[0].text, prefix.trimEnd());
        assert.ok(elapsed < 150, `Expected linear-time scan (<150ms) for ${opener}, got ${elapsed.toFixed(1)}ms`);
    }
});

test('double-paren OOC preserves inner single closing parens and extractRangeText scales linearly across 8,000 ranges', () => {
    assert.equal(stripOocText('ก่อน ((OOC: 1) พัก 2) เล่นต่อ)) หลัง'), 'ก่อน หลัง');
    assert.equal(stripOocText('ก่อน ((OOC: 1) ใช้ ((x+1) + (y+2)) ต่อ)) หลัง'), 'ก่อน หลัง');
    const listRoot = el('div', { class: 'mes_text' }, [
        el('p', {}, ['ก่อน ((OOC: 1) พัก 2) เล่นต่อ)) หลัง']),
    ]);
    assert.deepEqual(
        extractMessageSegments(listRoot, { author: 'อาร์ต', bot, voices, stripOoc: true }).map(s => [s.kind, s.text]),
        [['narr', 'ก่อน หลัง']],
    );
    const combinedRoot = el('div', { class: 'mes_text' }, [
        el('p', {}, ['ก่อน ((OOC: 1) ใช้ ((x+1) + (y+2)) ต่อ)) หลัง']),
    ]);
    assert.deepEqual(
        extractMessageSegments(combinedRoot, { author: 'อาร์ต', bot, voices, stripOoc: true }).map(s => [s.kind, s.text]),
        [['narr', 'ก่อน หลัง']],
    );
    assert.equal(
        stripOocText('((OOC: ยังไม่จบ\n\nก่อน ((OOC: 1) ใช้ ((x+1) + (y+2)) ต่อ)) หลัง'),
        '((OOC: ยังไม่จบ\n\nก่อน หลัง',
    );
    assert.equal(stripOocText('((OOC: พัก) ต่อ)'), '( ต่อ)');
    assert.equal(stripOocText('((1) ข้อหนึ่ง (ย่อย) 2) ข้อสอง))'), '');
    assert.equal(stripOocText('((ขอพักนะ :) เดี๋ยวมาต่อ))'), '');
    assert.equal(
        stripOocText('((ยังไม่จบ 1) สวัสดี\n\nข้อความปกติ\n\n((พัก))'),
        '((ยังไม่จบ 1) สวัสดี\n\nข้อความปกติ',
    );
    assert.equal(stripOocText('((x + 1) * (y + 2))'), '((x + 1) * (y + 2))');
    assert.equal(stripOocText('(((OOC: พัก)) ต่อ)'), '( ต่อ)');

    const paragraphs = [];
    for (let i = 0; i < 8000; i++) {
        paragraphs.push(el('p', {}, ['((OOC: x)) ค']));
    }
    const bigRoot = el('div', { class: 'mes_text' }, paragraphs);
    const fullRange = {
        startContainer: bigRoot,
        startOffset: 0,
        endContainer: bigRoot,
        endOffset: bigRoot.childNodes.length,
    };
    const t0 = performance.now();
    const extracted = extractRangeText(bigRoot, fullRange, { stripOoc: true });
    const elapsed = performance.now() - t0;
    assert.equal(extracted, Array(8000).fill('ค').join(' '));
    assert.ok(elapsed < 150, `Expected linear-time extractRangeText (<150ms) across 8,000 ranges, got ${elapsed.toFixed(1)}ms`);
});

test('cleanText keeps OOC by default and strips OOC including wrapped HTML/markdown when enabled', () => {
    const sample = 'สวัสดี <em>((OOC: จบ))</em> (*OOC:* ซ่อน) (เขาถอนหายใจเบาๆ)';
    assert.equal(cleanText(sample), 'สวัสดี ((OOC: จบ)) (OOC: ซ่อน) (เขาถอนหายใจเบาๆ)');
    assert.equal(cleanText(sample, { stripOoc: true }), 'สวัสดี (เขาถอนหายใจเบาๆ)');
    assert.equal(cleanText('<p>((OOC: จบตอน))</p>', { stripOoc: true }), '');
});

test('chunkText handles short input, Thai sentences, run-on Thai words, surrogates, and no-Segmenter fallback', () => {
    assert.deepEqual(chunkText('   '), []);
    assert.deepEqual(chunkText('สั้นๆ', DEFAULT_MAX_CHUNK_CHARS), ['สั้นๆ']);

    const sentences = [
        'มีนาเดินเข้ามาในห้องสมุดเงียบๆ. ',
        'แสงแดดยามบ่ายส่องผ่านหน้าต่างบานใหญ่. ',
        'เธอยิ้มเล็กน้อยก่อนวางหนังสือลงบนโต๊ะไม้.',
    ].join('');
    const sentChunks = chunkText(sentences, 60);
    assert.ok(sentChunks.length >= 2);
    for (const chunk of sentChunks) {
        assert.ok(chunk.length > 0 && chunk.length <= 60);
    }
    assert.equal(sentChunks.join(' ').replace(/\s+/g, ' '), sentences.replace(/\s+/g, ' '));

    const runOn = 'วันนี้อากาศแจ่มใสมากเลยนะครับผมจึงเดินเล่นริมแม่น้ำอย่างสบายใจ'.repeat(5);
    const wordChunks = chunkText(runOn, 50);
    assert.ok(wordChunks.length >= 3);
    const expectedWords = Array.from(new Intl.Segmenter('th', { granularity: 'word' }).segment(runOn), part => part.segment);
    let rebuilt = '';
    for (const chunk of wordChunks) {
        assert.ok(chunk.length > 0 && chunk.length <= 50);
        rebuilt += chunk;
    }
    assert.equal(rebuilt, runOn);
    // Ensure every split boundary aligns with a Thai word boundary.
    const validBoundaries = new Set([0]);
    let pos = 0;
    for (const word of expectedWords) {
        pos += word.length;
        validBoundaries.add(pos);
    }
    let cursor = 0;
    for (const chunk of wordChunks) {
        cursor += chunk.length;
        assert.equal(validBoundaries.has(cursor), true, 'Split occurred mid-word at offset ' + cursor);
    }

    const longUrl = 'https://example.com/' + 'a'.repeat(80);
    const urlChunks = chunkText(longUrl, 30);
    assert.ok(urlChunks.length >= 3);
    assert.equal(urlChunks.join(''), longUrl);
    for (const chunk of urlChunks) assert.ok(chunk.length <= 30);

    const emojis = '😀'.repeat(12);
    const emojiChunks = chunkText(emojis, 5);
    for (const chunk of emojiChunks) {
        assert.ok(chunk.length > 0 && chunk.length <= 5);
        // No lone UTF-16 surrogates.
        assert.equal(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(chunk), false);
    }
    assert.equal(emojiChunks.join(''), emojis);

    // Fallback when Intl.Segmenter is unavailable.
    const originalSegmenter = Intl.Segmenter;
    try {
        Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true, writable: true });
        const fallback = chunkText('alpha beta gamma delta epsilon zeta', 15);
        assert.ok(fallback.length >= 2);
        for (const chunk of fallback) assert.ok(chunk.length > 0 && chunk.length <= 15);
    } finally {
        Object.defineProperty(Intl, 'Segmenter', { value: originalSegmenter, configurable: true, writable: true });
    }
});

test('extractMessageSegments and collectMessageSegments omit pure-OOC blocks when stripOoc is true', () => {
    const quote = el('q', {}, ['ไปกันเถอะ']);
    const root = el('div', { class: 'mes_text' }, [
        el('p', {}, ['((OOC: จบตอนที่ 1))']),
        el('p', {}, [el('q', {}, ['[OOC: ทดสอบ]'])]),
        el('p', {}, ['มีนา: ((OOC: note)) ', quote]),
        el('p', {}, ['(เขาถอนหายใจเบาๆ)']),
    ]);

    assert.equal(extractQuotePreceding(quote, root, { stripOoc: true }), 'มีนา:');
    assert.equal(extractQuotePreceding(quote, root, { stripOoc: false }), 'มีนา: ((OOC: note))');

    const stripped = extractMessageSegments(root, { author: 'อาร์ต', bot, voices, stripOoc: true });
    assert.deepEqual(stripped, [
        { kind: 'narr', text: 'มีนา:', speaker: 'Narrator', voice: voices[4] },
        { kind: 'quote', text: 'ไปกันเถอะ', speaker: 'มีนา', voice: voices[1] },
        { kind: 'narr', text: '(เขาถอนหายใจเบาๆ)', speaker: 'Narrator', voice: voices[4] },
    ]);

    const kept = collectMessageSegments(root, { stripOoc: false });
    assert.equal(kept.length, 5);
    assert.equal(kept[0].text, '((OOC: จบตอนที่ 1))');
    assert.equal(kept[1].text, '[OOC: ทดสอบ]');
});

test('masks OOC spanning quote tags and multiple paragraphs before segmentation', () => {
    const crossTag = el('div', { class: 'mes_text' }, [
        el('p', {}, ['((OOC: ', el('q', {}, ['ข้ามบทนี้']), '))']),
    ]);
    assert.deepEqual(collectMessageSegments(crossTag, { stripOoc: true }), []);
    assert.deepEqual(extractMessageSegments(crossTag, { author: 'อาร์ต', bot, voices, stripOoc: true }), []);
    assert.equal(collectMessageSegments(crossTag, { stripOoc: false }).length, 3);

    const multiPara = el('div', { class: 'mes_text' }, [
        el('p', {}, ['ก่อน']),
        el('p', {}, ['((OOC: ย่อหน้าหนึ่ง']),
        el('p', {}, [el('q', {}, ['บทพูดใน OOC'])]),
        el('p', {}, ['ย่อหน้าสอง))']),
        el('p', {}, ['หลัง']),
    ]);
    assert.deepEqual(
        extractMessageSegments(multiPara, { author: 'อาร์ต', bot, voices, stripOoc: true }).map(s => [s.kind, s.text]),
        [['narr', 'ก่อน'], ['narr', 'หลัง']],
    );

    const mixedInline = el('div', { class: 'mes_text' }, [
        el('p', {}, ['สวัสดี ((OOC: ', el('q', {}, ['ข้ามบทนี้']), ')) แล้วเจอกัน']),
    ]);
    assert.deepEqual(
        collectMessageSegments(mixedInline, { stripOoc: true }).map(s => [s.kind, s.text]),
        [['narr', 'สวัสดี แล้วเจอกัน']],
    );

    const speakerQuote = el('q', {}, ['ไปกันเถอะ']);
    const crossBeforeSpeaker = el('div', { class: 'mes_text' }, [
        el('p', {}, ['((OOC: เกริ่น']),
        el('p', {}, ['จบ)) มีนา: ', speakerQuote]),
    ]);
    assert.equal(extractQuotePreceding(speakerQuote, crossBeforeSpeaker, { stripOoc: true }), 'มีนา:');
    const speakerSegs = extractMessageSegments(crossBeforeSpeaker, { author: 'อาร์ต', bot, voices, stripOoc: true });
    assert.deepEqual(speakerSegs, [
        { kind: 'narr', text: 'มีนา:', speaker: 'Narrator', voice: voices[4] },
        { kind: 'quote', text: 'ไปกันเถอะ', speaker: 'มีนา', voice: voices[1] },
    ]);

    const partialQuote = el('q', {}, ['เริ่มต้น ', el('em', {}, ['((OOC:']), ' กลาง']);
    const partialRoot = el('div', { class: 'mes_text' }, [
        el('p', {}, [partialQuote, ' จบ)) ท้าย']),
    ]);
    assert.equal(extractQuoteText(partialQuote, partialRoot, { stripOoc: true }), 'เริ่มต้น');
    assert.equal(extractQuoteText(partialQuote, partialRoot, { stripOoc: false }), 'เริ่มต้น ((OOC: กลาง');
});

test('preserves raw fenced code blocks for cleanText when OOC is present in the same message', () => {
    const inlineFence = el('div', { class: 'mes_text' }, [
        el('p', {}, ['ก่อน ```คำในโค้ด``` ((OOC: ข้าม)) หลัง']),
    ]);
    assert.deepEqual(
        extractMessageSegments(inlineFence, { author: 'อาร์ต', bot, voices, stripOoc: true }).map(s => [s.kind, s.text]),
        [['narr', 'ก่อน หลัง']],
    );

    const multilineFence = el('div', { class: 'mes_text' }, [
        el('p', {}, ['ก่อน ```js', el('br'), 'คำในโค้ด', el('br'), '``` ((OOC: ข้าม)) หลัง']),
    ]);
    assert.deepEqual(
        extractMessageSegments(multilineFence, { author: 'อาร์ต', bot, voices, stripOoc: true }).map(s => [s.kind, s.text]),
        [['narr', 'ก่อน หลัง']],
    );

    const parenInFence = el('div', { class: 'mes_text' }, [
        el('p', {}, ['ก่อน ```((not ooc``` หลัง ((OOC: จริง))']),
    ]);
    assert.deepEqual(
        extractMessageSegments(parenInFence, { author: 'อาร์ต', bot, voices, stripOoc: true }).map(s => [s.kind, s.text]),
        [['narr', 'ก่อน หลัง']],
    );

    const emphasizedOoc = el('div', { class: 'mes_text' }, [
        el('p', {}, ['สวัสดี (*OOC:* พัก) (*OOC* ย่อมาจาก Out of Character)']),
    ]);
    assert.deepEqual(
        collectMessageSegments(emphasizedOoc, { stripOoc: true }).map(s => [s.kind, s.text]),
        [['narr', 'สวัสดี (*OOC* ย่อมาจาก Out of Character)'.replace(/\*/g, '')]],
    );
});

test('extractRangeText masks selections inside, crossing, or across multi-paragraph OOC blocks', () => {
    const innerText = textNode('ข้ามบทนี้');
    const quote = el('q', {}, [innerText]);
    const crossP = el('p', {}, ['((OOC: ', quote, '))']);
    const crossRoot = el('div', { class: 'mes_text' }, [crossP]);

    const innerRange = { startContainer: innerText, startOffset: 0, endContainer: innerText, endOffset: innerText.textContent.length };
    assert.equal(extractRangeText(crossRoot, innerRange, { stripOoc: true }), '');
    assert.equal(extractRangeText(crossRoot, innerRange, { stripOoc: false }), 'ข้ามบทนี้');

    const elementRange = { startContainer: crossP, startOffset: 1, endContainer: crossP, endOffset: 2 };
    assert.equal(extractRangeText(crossRoot, elementRange, { stripOoc: true }), '');
    assert.equal(extractRangeText(crossRoot, elementRange, { stripOoc: false }), 'ข้ามบทนี้');

    const partialNode = textNode('ก่อน ((OOC: กลาง)) หลัง');
    const partialRoot = el('div', { class: 'mes_text' }, [el('p', {}, [partialNode])]);
    assert.equal(extractRangeText(partialRoot, {
        startContainer: partialNode,
        startOffset: 0,
        endContainer: partialNode,
        endOffset: 14,
    }, { stripOoc: true }), 'ก่อน');
    assert.equal(extractRangeText(partialRoot, {
        startContainer: partialNode,
        startOffset: 12,
        endContainer: partialNode,
        endOffset: partialNode.textContent.length,
    }, { stripOoc: true }), 'หลัง');

    const multiNode2 = textNode('สอง))');
    const multiRoot = el('div', { class: 'mes_text' }, [
        el('p', {}, ['((OOC: หนึ่ง']),
        el('p', {}, [multiNode2]),
    ]);
    assert.equal(extractRangeText(multiRoot, {
        startContainer: multiNode2,
        startOffset: 0,
        endContainer: multiNode2,
        endOffset: 3,
    }, { stripOoc: true }), '');

    const normalNode = textNode('(เขาถอนหายใจเบาๆ)');
    const normalRoot = el('div', { class: 'mes_text' }, [el('p', {}, [normalNode])]);
    assert.equal(extractRangeText(normalRoot, {
        startContainer: normalNode,
        startOffset: 1,
        endContainer: normalNode,
        endOffset: normalNode.textContent.length - 1,
    }, { stripOoc: true }), 'เขาถอนหายใจเบาๆ');
});

test('expandSegments chunks long segments while preserving metadata and skipping pure-OOC entries', () => {
    const voice = { id: 'v1', voiceId: 'Charon', style: 'นุ่มนวล' };
    const segments = [
        { kind: 'narr', text: '((OOC: skip me))', speaker: 'Narrator', voice },
        { kind: 'quote', text: 'ประโยคทดสอบหนึ่ง. ประโยคทดสอบสอง. ประโยคทดสอบสาม.', speaker: 'มีนา', voice, style: 'กระซิบ' },
    ];
    const expanded = expandSegments(segments, { stripOoc: true, maxChars: 25 });
    assert.ok(expanded.length >= 2);
    for (const item of expanded) {
        assert.equal(item.kind, 'quote');
        assert.equal(item.speaker, 'มีนา');
        assert.equal(item.voice, voice);
        assert.equal(item.style, 'กระซิบ');
        assert.ok(item.text.length <= 25);
    }
});
