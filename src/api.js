import { cleanText } from './lib.js';

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const MODEL = 'gemini-3.8-flash-tts';

export function decodeWav(data) {
    if (typeof data !== 'string' || !data) throw new Error('API ไม่ได้ส่งเสียงกลับมา · ลองใหม่');
    let binary;
    try {
        binary = atob(data);
    } catch {
        throw new Error('อ่านข้อมูลเสียงจาก API ไม่สำเร็จ · ลองใหม่');
    }
    return new Blob([Uint8Array.from(binary, character => character.charCodeAt(0))], { type: 'audio/wav' });
}

function httpError(status) {
    const hints = {
        400: 'ตรวจ Voice ID และข้อความ',
        401: 'ตรวจ API Key ในการเชื่อมต่อ',
        403: 'ตรวจสิทธิ์ API Key ในการเชื่อมต่อ',
        404: 'ตรวจว่าโปรเจกต์เข้าถึง Gemini 3.8 Flash TTS ได้',
        429: 'ตรวจโควตา API หรือรอสักครู่แล้วลองใหม่',
    };
    return new Error('API ตอบ ' + status + ' · ' + (hints[status] ?? 'ลองใหม่'));
}

export async function synthesize({ apiKey, text, voiceId, style, signal }) {
    const cleaned = cleanText(text);
    if (!cleaned) throw new Error('ไม่มีข้อความให้อ่าน');
    if (!apiKey?.trim()) throw new Error('ใส่ API Key ในการตั้งค่า Auralis');
    if (!voiceId?.trim()) throw new Error('ตรวจ Voice ID ในคลังเสียง');
    const content = { type: 'text', text: cleaned };
    if (style?.trim()) content.annotations = [{ type: 'speech_metadata', style: style.trim() }];
    const url = new URL(ENDPOINT);
    url.searchParams.set('key', apiKey.trim());
    let response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
                model: MODEL,
                input: [{ type: 'user_input', content: [content] }],
                response_format: { type: 'audio' },
                generation_config: { speech_config: [{ voice: voiceId.trim() }] },
            }),
        });
    } catch (error) {
        if (error.name === 'AbortError') throw error;
        throw new Error('เชื่อมต่อ Gemini ไม่สำเร็จ · ตรวจอินเทอร์เน็ตแล้วลองใหม่');
    }
    if (!response.ok) {
        const body = await response.text().catch(() => '');
        const snippet = body.replaceAll(apiKey.trim(), '[redacted]').replace(/\s+/g, ' ').trim().slice(0, 240);
        console.warn('[Auralis] API error', response.status, snippet);
        throw httpError(response.status);
    }
    let result;
    try {
        result = await response.json();
    } catch {
        throw new Error('อ่านคำตอบจาก API ไม่สำเร็จ · ลองใหม่');
    }
    return decodeWav(result?.output_audio?.data);
}
