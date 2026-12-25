import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTtsRequest, decodeAudio, decodeWav, extractAudioPayload, summarizeAudioResponse, synthesize } from '../src/api.js';

function encodeBase64(bytes) {
    return Buffer.from(bytes).toString('base64');
}

function makeRiffWav(pcmBytes = [1, 2, 3, 4]) {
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
    view.setUint32(24, 24000, true);
    view.setUint32(28, 48000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, pcmBytes.length, true);
    new Uint8Array(buffer, 44).set(pcmBytes);
    return new Uint8Array(buffer);
}

test('buildTtsRequest routes Gemini 3.8 models to Interactions API with speech_metadata style', () => {
    const req = buildTtsRequest({
        apiKey: 'secret-key',
        model: 'gemini-3.8-flash-lite-tts',
        text: '**สวัสดี**',
        voiceId: 'voice_abc123',
        style: 'กระซิบ',
    });
    assert.equal(req.url.origin + req.url.pathname, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    assert.equal(req.url.searchParams.get('key'), 'secret-key');
    assert.deepEqual(req.body, {
        model: 'gemini-3.8-flash-lite-tts',
        input: [{
            type: 'user_input',
            content: [{
                type: 'text',
                text: 'สวัสดี',
                annotations: [{ type: 'speech_metadata', style: 'กระซิบ' }],
            }],
        }],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice: 'voice_abc123' }] },
    });

    const noStyle = buildTtsRequest({
        apiKey: 'secret-key',
        text: 'สวัสดี',
        voiceId: 'Charon',
        style: '   ',
    });
    assert.equal(noStyle.model, 'gemini-3.8-flash-tts');
    assert.equal(noStyle.body.input[0].content[0].annotations, undefined);
});

test('buildTtsRequest routes Gemini 2.5 models to generateContent and rejects voice design IDs', () => {
    const req = buildTtsRequest({
        apiKey: 'secret-key',
        model: 'gemini-2.5-flash-preview-tts',
        text: 'สวัสดีครับ',
        voiceId: 'Charon',
        style: 'นุ่มนวล',
    });
    assert.equal(
        req.url.origin + req.url.pathname,
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent',
    );
    assert.deepEqual(req.body, {
        contents: [{ parts: [{ text: 'นุ่มนวล: สวัสดีครับ' }] }],
        generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
                voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: 'Charon' },
                },
            },
        },
    });

    assert.throws(() => buildTtsRequest({
        apiKey: 'secret-key',
        model: 'gemini-2.5-pro-preview-tts',
        text: 'สวัสดี',
        voiceId: 'voice_n2maxtvum207',
    }), /รุ่น 2\.5 ไม่รองรับ Voice Design ID/);

    assert.throws(() => buildTtsRequest({
        apiKey: 'secret-key',
        model: '',
        text: 'สวัสดี',
        voiceId: 'Charon',
    }), /ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ/);
});

test('synthesize preserves AbortError when aborted while reading response.json()', async t => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });

    const controller = new AbortController();
    globalThis.fetch = async (_url, { signal }) => ({
        ok: true,
        status: 200,
        json: () => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new TypeError('terminated')));
        }),
    });

    const pending = synthesize({
        apiKey: 'secret-key',
        text: 'สวัสดี',
        voiceId: 'Charon',
        signal: controller.signal,
    });
    await new Promise(resolve => setTimeout(resolve, 5));
    controller.abort();

    await assert.rejects(pending, error => error.name === 'AbortError');
});

test('extractAudioPayload reads Interactions API outputs, nested content, output_audio, and candidates', () => {
    const b64 = encodeBase64([10, 20, 30, 40]);

    assert.deepEqual(
        extractAudioPayload({ outputs: [{ type: 'audio', data: b64, mime_type: 'audio/wav' }] }),
        { data: b64, mimeType: 'audio/wav' },
    );

    assert.deepEqual(
        extractAudioPayload({
            outputs: [
                {
                    type: 'model_output',
                    content: [{ type: 'audio', data: b64, mime_type: 'audio/L16;codec=pcm;rate=24000' }],
                },
            ],
        }),
        { data: b64, mimeType: 'audio/L16;codec=pcm;rate=24000' },
    );

    assert.deepEqual(
        extractAudioPayload({ output_audio: { data: b64, mime_type: 'audio/wav' } }),
        { data: b64, mimeType: 'audio/wav' },
    );

    assert.deepEqual(
        extractAudioPayload({
            candidates: [
                { content: { parts: [{ inlineData: { data: b64, mimeType: 'audio/L16;codec=pcm;rate=24000' } }] } },
            ],
        }),
        { data: b64, mimeType: 'audio/L16;codec=pcm;rate=24000' },
    );
});

test('summarizeAudioResponse describes missing audio shapes without leaking payload data', () => {
    const response = {
        id: 'inter_123',
        status: 'completed',
        outputs: [{ type: 'text', text: 'sensitive transcript' }],
    };
    assert.equal(extractAudioPayload(response), null);
    const summary = summarizeAudioResponse(response);
    assert.match(summary, /status=completed/);
    assert.match(summary, /keys=id,status,outputs/);
    assert.match(summary, /outputs=\[text\]/);
    assert.equal(summary.includes('sensitive transcript'), false);
});

test('decodeAudio preserves RIFF WAV bytes and wraps raw PCM with a valid 44-byte WAV header', async () => {
    const wav = makeRiffWav([5, 6, 7, 8]);
    const wavBlob = decodeWav(encodeBase64(wav));
    assert.equal(wavBlob.type, 'audio/wav');
    assert.deepEqual(new Uint8Array(await wavBlob.arrayBuffer()), wav);

    const pcm = Uint8Array.from([0x10, 0x00, 0x20, 0x00, 0x30, 0x00]);
    const urlSafe = encodeBase64(pcm).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const wrapped = decodeAudio({ data: urlSafe, mimeType: 'audio/L16;codec=pcm;rate=24000' });
    assert.equal(wrapped.type, 'audio/wav');
    const out = new Uint8Array(await wrapped.arrayBuffer());
    const view = new DataView(out.buffer);
    assert.equal(out.byteLength, 44 + pcm.byteLength);
    assert.equal(String.fromCharCode(...out.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...out.slice(8, 12)), 'WAVE');
    assert.equal(view.getUint32(24, true), 24000);
    assert.equal(view.getUint16(22, true), 1);
    assert.equal(view.getUint32(40, true), pcm.byteLength);
    assert.deepEqual(out.slice(44), pcm);
});

test('decodeAudio passes through encoded audio containers and rejects empty data', async () => {
    const mp3 = Uint8Array.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]);
    const blob = decodeAudio({ data: encodeBase64(mp3), mimeType: 'audio/mpeg' });
    assert.equal(blob.type, 'audio/mpeg');
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), mp3);

    assert.throws(() => decodeAudio(''), /API ไม่ได้ส่งเสียงกลับมา/);
    assert.throws(() => decodeAudio('!!!not-base64!!!'), /อ่านข้อมูลเสียงจาก API ไม่สำเร็จ/);
});
