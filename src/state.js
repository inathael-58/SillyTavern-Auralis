import { DEFAULT_MODEL, normalizePlaybackRate } from './lib.js';

const DEFAULTS = {
    apiKey: '',
    model: DEFAULT_MODEL,
    customModel: '',
    playbackRate: 1,
    showQuoteButtons: true,
    showNarrationButtons: true,
    showSelectionPopup: true,
    cacheAudio: true,
    stripOocBlocks: true,
    defaultEnabledForNewBots: false,
};

export function createState(getContext) {
    function settings() {
        const context = getContext();
        const extensions = context.extensionSettings ?? context.extension_settings ?? (context.extensionSettings = {});
        const data = extensions.auralis ??= {};
        for (const [name, value] of Object.entries(DEFAULTS)) data[name] ??= value;
        if (typeof data.model !== 'string' || !data.model.trim()) data.model = DEFAULT_MODEL;
        if (typeof data.customModel !== 'string') data.customModel = '';
        data.playbackRate = normalizePlaybackRate(data.playbackRate);
        if (!Array.isArray(data.voices)) data.voices = [];
        data.bots ??= {};
        return data;
    }

    function currentBot() {
        const context = getContext();
        if (!context.getCurrentChatId?.()) return null;
        if (context.groupId) return 'group:' + context.groupId;
        const character = context.characters?.[context.characterId];
        if (character) return 'character:' + (character.avatar || context.characterId);
        return null;
    }

    function bot(key = currentBot()) {
        if (!key) return null;
        const data = settings();
        const entry = data.bots[key];
        return {
            enabled: entry?.enabled ?? data.defaultEnabledForNewBots,
            narratorVoice: entry?.narratorVoice ?? '',
            characterVoice: entry?.characterVoice ?? '',
            voiceMap: { ...entry?.voiceMap },
        };
    }

    function updateBot(key, change) {
        const entry = bot(key);
        if (!entry || change(entry) === false) return false;
        const { bots } = settings();
        bots[key] = { ...bots[key], ...entry };
        save();
        return true;
    }

    function save() {
        getContext().saveSettingsDebounced?.();
    }

    return { settings, currentBot, bot, updateBot, save };
}
