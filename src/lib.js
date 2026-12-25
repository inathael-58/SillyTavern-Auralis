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
