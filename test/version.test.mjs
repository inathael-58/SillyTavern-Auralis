import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TTS_MODELS, isNewerVersion } from '../src/lib.js';

test('manifest.json version matches VERSION in index.js and all reload FILES exist', () => {
    const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
    const indexSrc = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

    const versionMatch = indexSrc.match(/const VERSION = '([^']+)';/);
    assert.ok(versionMatch, 'index.js must declare const VERSION');
    assert.equal(manifest.version, versionMatch[1], 'manifest.json version must match index.js VERSION');
    assert.equal(manifest.version, '0.2.3', 'expected release version 0.2.3');
    assert.equal(manifest.js, 'index.js');
    assert.equal(manifest.css, 'style.css');

    const filesMatch = indexSrc.match(/const FILES = \[([\s\S]*?)\];/);
    assert.ok(filesMatch, 'index.js must declare const FILES');
    const files = [...filesMatch[1].matchAll(/'([^']+)'/g)].map(match => match[1]);
    assert.ok(files.includes('manifest.json'));
    assert.ok(files.includes('theme-palette.js'));
    assert.ok(files.includes('diagnostics.js'));
    for (const file of files) {
        assert.equal(
            fs.existsSync(new URL('../' + file, import.meta.url)),
            true,
            'Reload file missing on disk: ' + file,
        );
    }
});

test('index.js subscribes to character, user, and updated message render events', () => {
    const indexSrc = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
    for (const eventName of ['CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_UPDATED']) {
        assert.ok(indexSrc.includes(`'${eventName}'`), 'Missing message event subscription: ' + eventName);
    }
});

test('model selector option labels stay within 20 chars for iPhone WebKit', () => {
    for (const option of TTS_MODELS) {
        assert.ok(Array.from(option.label).length <= 20, 'Option label too long: ' + option.label);
    }
});

test('isNewerVersion compares semver strings accurately', () => {
    assert.equal(isNewerVersion('0.2.3', '0.2.2'), true);
    assert.equal(isNewerVersion('0.2.1', '0.2.0'), true);
    assert.equal(isNewerVersion('0.10.0', '0.2.9'), true);
    assert.equal(isNewerVersion('v0.2.1', '0.2.0'), true);
    assert.equal(isNewerVersion('0.2.1', '0.2.1'), false);
    assert.equal(isNewerVersion('0.2.0', '0.2.1'), false);
    assert.equal(isNewerVersion('', '0.2.1'), false);
});
