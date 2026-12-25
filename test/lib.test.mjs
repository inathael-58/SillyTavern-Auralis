import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCacheKey, cleanText, resolveSpeaker, wavFilename } from '../src/lib.js';

const voices = ['first', 'npc', 'author', 'main', 'narrator'].map(id => ({ id }));
const bot = { narratorVoice: 'narrator', characterVoice: 'main', voiceMap: { มีนา: 'npc', อาร์ต: 'author' } };
const resolve = input => resolveSpeaker({ bot, voices, ...input });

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

test('includes voice, style, and cleaned text in the cache key', () => {
    assert.equal(buildCacheKey('Charon', 'calm', 'สวัสดี'), 'Charon::calm::สวัสดี');
    assert.equal(buildCacheKey('voice_123', undefined, 'สวัสดี'), 'voice_123::::สวัสดี');
});

test('builds a timestamped wav filename safe for Thai names and paths', () => {
    const date = new Date(2026, 0, 2, 3, 4, 5);
    assert.equal(wavFilename(' มีนา / ผู้เล่า: * ', date), 'auralis_มีนา_ผู้เล่า_20260102_030405.wav');
    assert.equal(wavFilename('../', date), 'auralis_clip_20260102_030405.wav');
});
