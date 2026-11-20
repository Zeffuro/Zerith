import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const voicePath = '/assets/runtime-voice.wav';
const voiceSeconds = 35;
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64');

function silentRecording(seconds) {
    const dataBytes = seconds * 16_000;
    const bytes = Buffer.alloc(44 + dataBytes);
    bytes.write('RIFF');
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(8_000, 24);
    bytes.writeUInt32LE(16_000, 28);
    bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36);
    bytes.writeUInt32LE(dataBytes, 40);
    return bytes.toString('base64');
}

test('inspects native Preview audio through loading, pause, advance, and stop', async ({ page }) => {
    await page.addInitScript(length => {
        const decode = OfflineAudioContext.prototype.decodeAudioData;
        OfflineAudioContext.prototype.decodeAudioData = function (data, ...callbacks) {
            if (!globalThis.holdPreviewVoice || data.byteLength !== length) return decode.call(this, data, ...callbacks);
            return new Promise((resolve, reject) => {
                globalThis.releasePreviewVoice = () => {
                    globalThis.holdPreviewVoice = false;
                    decode.call(this, data, ...callbacks).then(resolve, reject);
                };
            });
        };
        globalThis.previewAudioStarts = [];
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args) {
            globalThis.previewAudioStarts.push({ loop: this.loop, seconds: this.buffer?.duration });
            return start.apply(this, args);
        };
    }, 44 + voiceSeconds * 16_000);
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, audio: { ...config.audio, defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, characters: {}, macros: {}, scenes: { intro: '/scenes/intro.json' }, startScene: 'intro' }));
    Object.assign(files, {
        'assets/runtime-bgm.wav': silentRecording(2),
        'assets/runtime-one-shot.wav': silentRecording(30),
        'assets/runtime-loop.wav': silentRecording(3),
        'assets/runtime.sheet.json': encode({ cues: { bell: { duration: 1, loop: true, start: 0 } }, source: 'runtime-loop.wav' }),
        [voicePath.slice(1)]: silentRecording(voiceSeconds),
        'scenes/intro.json': encode([
            { action: 'play', assetUrl: '/assets/runtime-bgm.wav', loop: true, type: 'bgm' },
            { assetUrl: '/assets/runtime-one-shot.wav', type: 'sfx' },
            { assetUrl: '/assets/runtime.sheet.json:bell', type: 'sfx' },
            { instant: true, lineId: 'voice', speaker: '', text: 'Voice line', type: 'dialogue', voice: { assetUrl: voicePath, onAdvance: 'continue' } },
            { instant: true, lineId: 'quiet', speaker: '', text: 'Unvoiced line', type: 'dialogue' },
        ]),
    });
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.json`, 'intro.json'), root);
    await dock(page, 'runtime_monitor');
    const inventory = page.getByRole('region', { name: 'Active audio', exact: true });
    await expect(inventory.getByText('No active audio.')).toBeVisible();
    await page.evaluate(() => { globalThis.holdPreviewVoice = true; });
    await page.getByRole('button', { name: 'Play Preview', exact: true }).click();

    const rows = inventory.getByRole('listitem');
    const voice = rows.filter({ hasText: voicePath });
    await expect(voice).toContainText('Voice · Loading');
    await expect(rows.filter({ hasText: '/assets/runtime-bgm.wav' })).toContainText('Music · Playing · Looping');
    await expect(rows.filter({ hasText: '/assets/runtime-one-shot.wav' })).toContainText('Sound effect · Playing');
    await expect(rows.filter({ hasText: '/assets/runtime.sheet.json · bell' })).toContainText('Sound effect · Playing · Looping');
    await page.evaluate(() => globalThis.releasePreviewVoice());
    await expect(voice).toContainText('Voice · Playing');
    await expect.poll(() => page.evaluate(() => globalThis.previewAudioStarts)).toEqual(expect.arrayContaining([
        { loop: true, seconds: 2 }, { loop: false, seconds: 30 },
        { loop: true, seconds: 3 }, { loop: false, seconds: voiceSeconds },
    ]));

    await page.getByRole('button', { name: 'Pause Preview', exact: true }).click();
    await expect(voice).toContainText('Voice · Paused');
    await page.getByRole('button', { name: 'Resume Preview', exact: true }).click();
    await expect(voice).toContainText('Voice · Playing');

    await dock(page, 'preview');
    const preview = page.getByRole('application', { name: /^Game preview(?: playback)?$/u });
    await preview.focus();
    await page.keyboard.press('Space');
    await dock(page, 'runtime_monitor');
    await expect(page.getByText('Narrator: Unvoiced line', { exact: true }).first()).toBeVisible();
    await expect(voice).toContainText('Voice · Playing');
    await page.getByRole('button', { name: 'Stop Preview', exact: true }).click();
    await expect(inventory.getByText('No active audio.')).toBeVisible();
});
