import { DEFAULT_MODEL, cleanText, isGemini25Model, isVoiceDesignId } from './lib.js';

const INTERACTIONS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const MODELS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
const PASSTHROUGH_MIMES = new Set([
    'audio/mpeg',
    'audio/mp3',
    'audio/ogg',
    'audio/webm',
    'audio/mp4',
    'audio/aac',
    'audio/flac',
    'audio/opus',
]);

function normalizeBase64(data) {
    const compact = String(data).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = compact.length % 4;
    return pad ? compact + '='.repeat(4 - pad) : compact;
}

function decodeBase64(data) {
    if (typeof data !== 'string' || !data.trim()) {
        throw new Error('API ไม่ได้ส่งเสียงกลับมา · ลองใหม่');
    }
    let binary;
    try {
        binary = atob(normalizeBase64(data));
    } catch {
        throw new Error('อ่านข้อมูลเสียงจาก API ไม่สำเร็จ · ลองใหม่');
    }
    return Uint8Array.from(binary, character => character.charCodeAt(0));
}

function hasMagic(bytes, text, offset = 0) {
    if (bytes.length < offset + text.length) return false;
    for (let i = 0; i < text.length; i++) {
        if (bytes[offset + i] !== text.charCodeAt(i)) return false;
    }
    return true;
}

function detectContainerMime(bytes) {
    if (hasMagic(bytes, 'RIFF', 0) && hasMagic(bytes, 'WAVE', 8)) return 'audio/wav';
    if (hasMagic(bytes, 'OggS', 0)) return 'audio/ogg';
    if (hasMagic(bytes, 'fLaC', 0)) return 'audio/flac';
    if (hasMagic(bytes, 'ID3', 0) || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) {
        return 'audio/mpeg';
    }
    if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
        return 'audio/webm';
    }
    if (hasMagic(bytes, 'ftyp', 4)) return 'audio/mp4';
    return null;
}

function wrapPcmAsWav(pcm, mimeType = '') {
    const rateMatch = String(mimeType).match(/(?:^|[;\s])rate=(\d+)/i);
    const sampleRate = rateMatch ? Number.parseInt(rateMatch[1], 10) || 24000 : 24000;
    const chanMatch = String(mimeType).match(/(?:^|[;\s])channels=(\d+)/i);
    const channels = chanMatch ? Number.parseInt(chanMatch[1], 10) || 1 : 1;
    const dataLength = pcm.byteLength;
    const buffer = new ArrayBuffer(44 + dataLength);
    const view = new DataView(buffer);
    const write = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, 'RIFF');
    view.setUint32(4, 36 + dataLength, true);
    write(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, dataLength, true);
    new Uint8Array(buffer, 44).set(pcm);
    return new Blob([buffer], { type: 'audio/wav' });
}

export function decodeAudio(payload) {
    const data = typeof payload === 'string' ? payload : payload?.data;
    const mimeType = typeof payload === 'string' ? '' : String(payload?.mimeType ?? payload?.mime_type ?? '');
    const bytes = decodeBase64(data);
    const detected = detectContainerMime(bytes);
    if (detected) return new Blob([bytes], { type: detected });
    const baseMime = mimeType.split(';')[0].trim().toLowerCase();
    if (PASSTHROUGH_MIMES.has(baseMime)) return new Blob([bytes], { type: baseMime });
    return wrapPcmAsWav(bytes, mimeType);
}

export function decodeWav(data) {
    return decodeAudio(data);
}

function readAudioNode(node, assumeAudio = false) {
    if (!node || typeof node !== 'object') return null;
    if (node.inline_data) {
        const inline = readAudioNode(node.inline_data, assumeAudio);
        if (inline) return inline;
    }
    if (node.inlineData) {
        const inline = readAudioNode(node.inlineData, assumeAudio);
        if (inline) return inline;
    }
    if (node.audio && typeof node.audio === 'object') {
        const nested = readAudioNode(node.audio, true);
        if (nested) return nested;
    }
    const mimeType = String(node.mime_type ?? node.mimeType ?? node.audio_mime_type ?? '').trim();
    const raw = typeof node.data === 'string'
        ? node.data
        : typeof node.audio === 'string'
            ? node.audio
            : typeof node.audio_data === 'string'
                ? node.audio_data
                : '';
    const isAudio = assumeAudio
        || node.type === 'audio'
        || /^audio\//i.test(mimeType)
        || typeof node.audio === 'string'
        || typeof node.audio_data === 'string';
    if (isAudio && raw.trim()) return { data: raw.trim(), mimeType };
    return null;
}

function scanForAudio(node, depth = 0, seen = new WeakSet()) {
    if (!node || typeof node !== 'object' || depth > 6 || seen.has(node)) return null;
    seen.add(node);
    if (Array.isArray(node)) {
        for (const item of node) {
            const found = scanForAudio(item, depth + 1, seen);
            if (found) return found;
        }
        return null;
    }
    const direct = readAudioNode(node, false);
    if (direct) return direct;
    for (const [key, value] of Object.entries(node)) {
        if (!value || typeof value !== 'object') continue;
        if (key === 'output_audio' || key === 'audio') {
            const found = readAudioNode(value, true);
            if (found) return found;
        }
        const nested = scanForAudio(value, depth + 1, seen);
        if (nested) return nested;
    }
    return null;
}

export function extractAudioPayload(result) {
    if (!result || typeof result !== 'object') return null;

    if (result.output_audio) {
        const direct = readAudioNode(result.output_audio, true);
        if (direct) return direct;
    }

    if (Array.isArray(result.outputs)) {
        for (const item of result.outputs) {
            const direct = readAudioNode(item, false);
            if (direct) return direct;
            for (const list of [item?.content, item?.parts]) {
                if (!Array.isArray(list)) continue;
                for (const part of list) {
                    const found = readAudioNode(part, false);
                    if (found) return found;
                }
            }
        }
    }

    if (Array.isArray(result.candidates)) {
        for (const candidate of result.candidates) {
            const parts = candidate?.content?.parts;
            if (!Array.isArray(parts)) continue;
            for (const part of parts) {
                const found = readAudioNode(part, false);
                if (found) return found;
            }
        }
    }

    return scanForAudio(result);
}

export function summarizeAudioResponse(result) {
    if (!result || typeof result !== 'object') return '';
    const parts = [];
    if (typeof result.status === 'string' && result.status) parts.push('status=' + result.status);
    const keys = Object.keys(result).slice(0, 8);
    if (keys.length) parts.push('keys=' + keys.join(','));
    if (Array.isArray(result.outputs)) {
        const items = result.outputs.slice(0, 4).map(item => {
            if (!item || typeof item !== 'object') return typeof item;
            const label = item.type ? String(item.type) : Object.keys(item).slice(0, 4).join('+');
            const mime = item.mime_type ?? item.mimeType;
            return mime ? label + '(' + mime + ')' : label;
        });
        parts.push('outputs=[' + items.join(',') + ']');
    }
    if (typeof result.error?.message === 'string' && result.error.message.trim()) {
        parts.push('error=' + result.error.message.replace(/\s+/g, ' ').trim().slice(0, 80));
    }
    return parts.join('; ').slice(0, 180);
}

export function buildTtsRequest({ apiKey, model, text, voiceId, style }) {
    const cleaned = cleanText(text);
    if (!cleaned) throw new Error('ไม่มีข้อความให้อ่าน');
    const trimmedKey = String(apiKey ?? '').trim();
    if (!trimmedKey) throw new Error('ใส่ API Key ในการตั้งค่า Auralis');
    const resolvedModel = model === undefined ? DEFAULT_MODEL : String(model ?? '').trim();
    if (!resolvedModel) throw new Error('ใส่ชื่อโมเดลเสียงในการเชื่อมต่อ');
    const resolvedVoice = String(voiceId ?? '').trim();
    if (!resolvedVoice) throw new Error('ตรวจ Voice ID ในคลังเสียง');
    const resolvedStyle = String(style ?? '').trim();

    if (isGemini25Model(resolvedModel)) {
        if (isVoiceDesignId(resolvedVoice)) {
            throw new Error('รุ่น 2.5 ไม่รองรับ Voice Design ID (voice_...) · เปลี่ยนเป็นเสียง preset หรือใช้รุ่น 3.8');
        }
        const url = new URL(MODELS_ENDPOINT + encodeURIComponent(resolvedModel) + ':generateContent');
        url.searchParams.set('key', trimmedKey);
        return {
            model: resolvedModel,
            url,
            body: {
                contents: [{ parts: [{ text: resolvedStyle ? `${resolvedStyle}: ${cleaned}` : cleaned }] }],
                generationConfig: {
                    responseModalities: ['AUDIO'],
                    speechConfig: {
                        voiceConfig: {
                            prebuiltVoiceConfig: { voiceName: resolvedVoice },
                        },
                    },
                },
            },
        };
    }

    const content = { type: 'text', text: cleaned };
    if (resolvedStyle) content.annotations = [{ type: 'speech_metadata', style: resolvedStyle }];
    const url = new URL(INTERACTIONS_ENDPOINT);
    url.searchParams.set('key', trimmedKey);
    return {
        model: resolvedModel,
        url,
        body: {
            model: resolvedModel,
            input: [{ type: 'user_input', content: [content] }],
            response_format: { type: 'audio' },
            generation_config: { speech_config: [{ voice: resolvedVoice }] },
        },
    };
}

function httpError(status, model) {
    const hints = {
        400: 'ตรวจ Voice ID โมเดล และข้อความ',
        401: 'ตรวจ API Key ในการเชื่อมต่อ',
        403: 'ตรวจสิทธิ์ API Key ในการเชื่อมต่อ',
        404: 'ตรวจว่าโปรเจกต์เข้าถึงโมเดล ' + (model || DEFAULT_MODEL) + ' ได้',
        429: 'ตรวจโควตา API หรือรอสักครู่แล้วลองใหม่',
    };
    return new Error('API ตอบ ' + status + ' · ' + (hints[status] ?? 'ลองใหม่'));
}

function toAbortError(error) {
    if (error?.name === 'AbortError') return error;
    return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

export async function synthesize({ apiKey, model, text, voiceId, style, signal }) {
    const request = buildTtsRequest({ apiKey, model, text, voiceId, style });
    let response;
    try {
        response = await fetch(request.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify(request.body),
        });
    } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) throw toAbortError(error);
        throw new Error('เชื่อมต่อ Gemini ไม่สำเร็จ · ตรวจอินเทอร์เน็ตแล้วลองใหม่');
    }
    if (!response.ok) {
        if (signal?.aborted) throw toAbortError();
        const body = await response.text().catch(() => '');
        if (signal?.aborted) throw toAbortError();
        const snippet = body.replaceAll(String(apiKey ?? '').trim(), '[redacted]').replace(/\s+/g, ' ').trim().slice(0, 240);
        console.warn('[Auralis] API error', response.status, snippet);
        throw httpError(response.status, request.model);
    }
    let result;
    try {
        result = await response.json();
    } catch (error) {
        if (error?.name === 'AbortError' || signal?.aborted) throw toAbortError(error);
        throw new Error('อ่านคำตอบจาก API ไม่สำเร็จ · ลองใหม่');
    }
    const audioPayload = extractAudioPayload(result);
    if (!audioPayload) {
        const summary = summarizeAudioResponse(result);
        console.warn('[Auralis] Unexpected audio response', summary);
        throw new Error('API ไม่ได้ส่งเสียงกลับมา' + (summary ? ' (' + summary + ')' : '') + ' · ลองใหม่');
    }
    return decodeAudio(audioPayload);
}
