import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODEL } from '../src/lib.js';
import { createState } from '../src/state.js';

function createTestState(context) {
    const SillyTavern = { getContext: () => context };
    return createState(() => SillyTavern.getContext());
}

test('prefers extensionSettings when both settings containers exist', () => {
    const data = { apiKey: 'current', showQuoteButtons: false };
    const legacy = { apiKey: 'legacy' };
    const state = createTestState({
        extensionSettings: { auralis: data },
        extension_settings: { auralis: legacy },
    });

    assert.equal(state.settings(), data);
    assert.equal(data.showQuoteButtons, false);
    assert.deepEqual(legacy, { apiKey: 'legacy' });
});

test('falls back to extension_settings when extensionSettings is absent', () => {
    const extension_settings = {};
    const context = { extension_settings };
    const state = createTestState(context);

    const data = state.settings();

    assert.equal(extension_settings.auralis, data);
    assert.equal(context.extensionSettings, undefined);
});

test('hydrates model, playbackRate, voices, bots, and toggles in an empty extensionSettings container', () => {
    const extensionSettings = {};
    const state = createTestState({ extensionSettings });

    const data = state.settings();

    assert.equal(extensionSettings.auralis, data);
    assert.deepEqual(data, {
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
        voices: [],
        bots: {},
    });
});

test('stripOocBlocks defaults to true when undefined and preserves explicit false', () => {
    const missing = createTestState({ extensionSettings: { auralis: { apiKey: 'k' } } });
    assert.equal(missing.settings().stripOocBlocks, true);

    const disabled = createTestState({ extensionSettings: { auralis: { stripOocBlocks: false } } });
    assert.equal(disabled.settings().stripOocBlocks, false);
});

test('normalizes invalid model and playbackRate values on hydration', () => {
    const extensionSettings = {
        auralis: { model: '   ', customModel: 123, playbackRate: 9 },
    };
    const state = createTestState({ extensionSettings });

    const data = state.settings();

    assert.equal(data.model, DEFAULT_MODEL);
    assert.equal(data.customModel, '');
    assert.equal(data.playbackRate, 1);
});

test('creates extensionSettings and can save when the host has no save callback', () => {
    const context = {};
    const state = createTestState(context);

    const data = state.settings();

    assert.equal(context.extensionSettings.auralis, data);
    assert.doesNotThrow(() => state.save());
});

test('currentBot returns null when no chat is open', () => {
    const state = createTestState({ getCurrentChatId: () => '', groupId: '42' });

    assert.equal(state.currentBot(), null);
});

test('currentBot ignores an empty groupId in a solo chat', () => {
    const state = createTestState({
        getCurrentChatId: () => 'solo-chat',
        groupId: '',
        characterId: 0,
        characters: [{ avatar: 'character.png' }],
    });

    assert.equal(state.currentBot(), 'character:character.png');
});

test('currentBot uses the group ID in a group chat', () => {
    const state = createTestState({
        getCurrentChatId: () => 'group-chat',
        groupId: '42',
        characterId: 0,
        characters: [{ avatar: 'character.png' }],
    });

    assert.equal(state.currentBot(), 'group:42');
});

test('bot reads defaults and copies saved entries without writing or saving', t => {
    const key = 'character:character.png';
    const entry = { enabled: true, voiceMap: { Narrator: 'voice-1' } };
    const bots = { [key]: entry };
    const saveSettingsDebounced = t.mock.fn();
    const state = createTestState({
        extensionSettings: { auralis: { bots } },
        saveSettingsDebounced,
    });

    assert.deepEqual(state.bot('character:new.png'), {
        enabled: false,
        narratorVoice: '',
        characterVoice: '',
        voiceMap: {},
    });
    const bot = state.bot(key);
    assert.equal(bot.enabled, true);
    assert.deepEqual(bot.voiceMap, { Narrator: 'voice-1' });
    bot.enabled = false;
    bot.voiceMap.Narrator = 'voice-2';

    assert.deepEqual(bots, { [key]: { enabled: true, voiceMap: { Narrator: 'voice-1' } } });
    assert.equal(saveSettingsDebounced.mock.callCount(), 0);
});

test('updateBot persists changes and saves once', t => {
    const key = 'character:character.png';
    const extensionSettings = {};
    const saveSettingsDebounced = t.mock.fn();
    const state = createTestState({ extensionSettings, saveSettingsDebounced });

    assert.equal(state.updateBot(key, bot => {
        bot.enabled = true;
        bot.narratorVoice = 'voice-1';
    }), true);

    assert.deepEqual(extensionSettings.auralis.bots[key], {
        enabled: true,
        narratorVoice: 'voice-1',
        characterVoice: '',
        voiceMap: {},
    });
    assert.equal(saveSettingsDebounced.mock.callCount(), 1);
});

test('updateBot discards changes and skips saving when the callback returns false', t => {
    const key = 'group:42';
    const bots = { [key]: { enabled: true, voiceMap: { Narrator: 'voice-1' } } };
    const saveSettingsDebounced = t.mock.fn();
    const state = createTestState({
        extensionSettings: { auralis: { bots } },
        saveSettingsDebounced,
    });

    assert.equal(state.updateBot(key, bot => {
        bot.enabled = false;
        bot.voiceMap.Narrator = 'voice-2';
        return false;
    }), false);

    assert.deepEqual(bots, { [key]: { enabled: true, voiceMap: { Narrator: 'voice-1' } } });
    assert.equal(saveSettingsDebounced.mock.callCount(), 0);
});
