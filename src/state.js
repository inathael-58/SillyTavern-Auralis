const DEFAULTS = {
    apiKey: '',
    showQuoteButtons: true,
    showNarrationButtons: true,
    showSelectionPopup: true,
    cacheAudio: true,
    defaultEnabledForNewBots: false,
};

export function createState(getContext) {
    function settings() {
        const extensions = getContext().extension_settings;
        const data = extensions.auralis ??= {};
        for (const [name, value] of Object.entries(DEFAULTS)) data[name] ??= value;
        if (!Array.isArray(data.voices)) data.voices = [];
        data.bots ??= {};
        return data;
    }

    function currentBot() {
        const context = getContext();
        if (!context.getCurrentChatId?.()) return null;
        if (context.groupId != null) return 'group:' + context.groupId;
        const character = context.characters?.[context.characterId];
        if (character) return 'character:' + (character.avatar || context.characterId);
        return null;
    }

    function bot(key = currentBot()) {
        if (!key) return null;
        const data = settings();
        const entry = data.bots[key] ??= {};
        if (entry.enabled == null) {
            entry.enabled = data.defaultEnabledForNewBots;
            save();
        }
        entry.narratorVoice ??= '';
        entry.characterVoice ??= '';
        entry.voiceMap ??= {};
        return entry;
    }

    function save() {
        getContext().saveSettingsDebounced();
    }

    return { settings, currentBot, bot, save };
}
