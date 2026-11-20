import { expect, test } from '@playwright/test';

const shell = page => page.locator('.zerith-player-shell');
const line = (text, voice) => ({ instant: true, lineId: text, speaker: '', text, type: 'dialogue', ...(voice ? { voice } : {}) });

function tone(seconds) {
    const samples = Math.round(seconds * 8000);
    const buffer = Buffer.alloc(44 + samples * 2);
    buffer.write('RIFF'); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVEfmt ', 8);
    buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(16000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36); buffer.writeUInt32LE(samples * 2, 40);
    for (let index = 0; index < samples; index++) buffer.writeInt16LE(Math.round(800 * Math.sin(index * 2 * Math.PI * 220 / 8000)), 44 + index * 2);
    return buffer;
}

async function setup(page, commands, { seconds = 2, audioRoute, manifest = {}, audio = {}, inspectNative = false } = {}) {
    await page.route('**/src/runtime/bootstrapPlayer.ts', async route => {
        const response = await route.fetch();
        const body = await response.text();
        expect(body).toContain('await shell.start();');
        const expose = 'globalThis.voiceEngine = engine; globalThis.voiceHandles = [];';
        const capture = inspectNative ? expose : [
            expose,
            'for (const method of ["playVoiceLine", "playVoiceCue"]) {',
            ' const play = globalThis.voiceEngine.audio[method].bind(globalThis.voiceEngine.audio);',
            ' globalThis.voiceEngine.audio[method] = (...args) => {',
            '  const handle = play(...args); globalThis.voiceHandles.push(handle); return handle;',
            ' };',
            '}',
        ].join('\n');
        await route.fulfill({ response, body: body.replace('await shell.start();', capture + '\nawait shell.start();') });
    });
    await page.route('**/engine.config.json', route => route.fulfill({ json: {
        accessibility: { captions: true }, audio: { defaultBlipUrl: null, ...audio }, player: {},
    } }));
    await page.route('**/game.json', route => route.fulfill({ json: {
        schemaVersion: 2, id: 'voice-check', title: 'Voice check', startScene: 'intro', scenes: { intro: '/voice-scene.json' }, ...manifest,
    } }));
    await page.route('**/voice-scene.json', route => route.fulfill({ json: { schemaVersion: 2, commands } }));
    await page.route('**/voice.wav', audioRoute ?? (route => route.fulfill({ body: tone(seconds), contentType: 'audio/wav' })));
    await page.goto('http://127.0.0.1:1423/');
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
}

async function trackGain(page) {
    await page.addInitScript(() => {
        globalThis.voiceBuffers = [];
        const gains = new WeakMap();
        const connect = AudioBufferSourceNode.prototype.connect;
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.connect = function (node, ...args) {
            if (node instanceof GainNode) gains.set(this, node.gain);
            return connect.call(this, node, ...args);
        };
        AudioBufferSourceNode.prototype.start = function (...args) {
            if (this.buffer?.duration > 0 && gains.has(this)) globalThis.voiceBuffers.push({ duration: this.buffer.duration, gain: gains.get(this), offset: args[1] });
            return start.apply(this, args);
        };
    });
}

const clip = page => page.evaluate(() => {
    const voice = globalThis.voiceBuffers.at(-1);
    return voice && { duration: voice.duration, gain: Math.round(voice.gain.value * 1000) / 1000, offset: voice.offset };
});

test('history replays the heard recording with saved character gain and keeps story playback separate', async ({ page }, testInfo) => {
    test.setTimeout(60_000);
    await trackGain(page);
    const heard = { ...line('First line', '/voice.wav'), lineId: 'first', speaker: 'MiraID', voice: { assetUrl: '/voice.wav', onAdvance: 'continue' } };
    const cue = { ...line('Cue line', { assetUrl: '/cue.sheet.json', cue: 'hello', volume: 0.8 }), speaker: 'miraid' };
    await page.route('**/other-locale.wav', route => route.fulfill({ body: tone(8), contentType: 'audio/wav' }));
    await page.route('**/cue.sheet.json', route => route.fulfill({ json: { cues: { hello: { duration: 6, start: 0.25, volume: 0.5 } }, source: '/cue.wav' } }));
    await page.route('**/cue.wav', route => route.fulfill({ body: tone(11), contentType: 'audio/wav' }));
    await setup(page, [heard, cue, line('Unvoiced line')], { inspectNative: true, seconds: 12, audio: { masterVolume: 0.8, voiceVolume: 0.5 }, manifest: {
        characters: { MiraID: { name: 'Mira', voiceVolume: 0.8 }, miraid: { name: 'Mira', voiceVolume: 0.5 } },
        localization: { defaultLocale: 'en', locales: { en: { locale: 'en', namespaces: {} }, fr: { locale: 'fr', namespaces: {} } },
            profiles: { fr: { voices: { 'scene.intro': { first: '/other-locale.wav' } } } } },
    } });
    const menu = shell(page);
    const click = name => menu.getByRole('button', { name, exact: true }).click();
    const states = () => page.evaluate(() => {
        const { voiceEngine, voiceHandles } = globalThis;
        for (const { handle } of voiceEngine.audio.voices.entries) if (!voiceHandles.includes(handle)) voiceHandles.push(handle);
        return voiceHandles.map(handle => handle.state);
    });
    const firstReplay = menu.getByRole('button', { name: /Replay voice for .*First line/ });
    const cueReplay = menu.getByRole('button', { name: /Replay voice for .*Cue line/ });
    const settings = async () => { await page.keyboard.press('Escape'); await click('Settings'); };
    const gain = menu.getByRole('slider', { name: 'Mira (MiraID) voice volume', exact: true });
    await expectLine(page, 'First line');
    await expect.poll(() => clip(page)).toMatchObject({ duration: 12, gain: 0.32 });
    await settings();
    await gain.focus();
    await gain.press('Home');
    await gain.press('ArrowUp');
    await expect(gain).toHaveValue('0.01');
    await gain.fill('0.25');
    await expect(gain).toHaveValue('0.25');
    await expect(gain).toBeFocused();
    await expect(menu.getByRole('slider', { name: 'Mira (miraid) voice volume', exact: true })).toHaveValue('1');
    await menu.getByRole('heading', { name: 'Character voices', exact: true }).locator('..').screenshot({ path: testInfo.outputPath('character-voices.png') });
    await click('Back'); await click('History');
    const snapshot = () => page.evaluate(() => {
        const engine = globalThis.voiceEngine;
        return { index: engine.currentIndex, history: engine.history.serialize(), reads: engine.readProgress.getAllAuthored(), text: engine.stateManager.system.dialogue?.text };
    });
    const before = await snapshot();
    await firstReplay.focus(); await firstReplay.press('Enter');
    await expect.poll(states).toEqual(['paused', 'playing']);
    await expect.poll(() => clip(page)).toMatchObject({ duration: 12, gain: 0.08, offset: 0 });
    expect(await snapshot()).toEqual(before);
    await click('Back');
    await expect.poll(states).toEqual(['paused', 'stopped']);
    await click('Resume');
    await expect.poll(states).toEqual(['playing', 'stopped']);
    await expect.poll(() => clip(page)).toMatchObject({ duration: 12, gain: 0.08 });

    await page.keyboard.press('Space');
    await expectLine(page, 'Cue line');
    await expect.poll(() => clip(page)).toMatchObject({ duration: 11, gain: 0.08, offset: 0.25 });
    await states();
    await page.keyboard.press('Space');
    await expectLine(page, 'Unvoiced line');
    await page.keyboard.press('s');
    await menu.getByRole('button', { name: /Slot 1/u }).click();
    await expect(menu.getByRole('status')).toHaveText('Saved to slot 1.');
    await click('Back'); await click('Settings');
    await menu.getByRole('combobox', { name: 'Language', exact: true }).selectOption({ label: 'fr' });
    await click('Back'); await click('Resume');
    const recordings = (await states()).length;
    await page.keyboard.press('l');
    await menu.getByRole('button', { name: /Slot 1/u }).click(); await click('Confirm');
    await expect(menu).toBeHidden();
    expect(await states()).toHaveLength(recordings);
    await page.keyboard.press('Escape'); await click('History');
    await expect(menu.getByRole('button', { name: /Replay voice for .*Unvoiced line/ })).toHaveCount(0);
    await firstReplay.click();
    await expect.poll(() => clip(page)).toMatchObject({ duration: 12, gain: 0.08 });
    await states();
    await cueReplay.click();
    await expect.poll(() => clip(page)).toMatchObject({ duration: 11, gain: 0.08, offset: 0.25 });
    await expect.poll(async () => (await states()).slice(-2)).toEqual(['stopped', 'playing']);
    await cueReplay.locator('..').screenshot({ path: testInfo.outputPath('history-replay.png') });
    const beforeCancel = await page.evaluate(() => {
        const engine = globalThis.voiceEngine;
        const original = engine.assetResolver;
        const wait = new Promise(resolve => { globalThis.releaseHistoryVoice = resolve; });
        engine.assetResolver = async path => {
            if (path !== 'voice.wav') return original(path);
            globalThis.historyVoicePending = true;
            await wait;
            globalThis.historyVoiceResolved = true;
            return original(path);
        };
        return globalThis.voiceBuffers.length;
    });
    await firstReplay.click();
    await expect.poll(() => page.evaluate(() => globalThis.historyVoicePending)).toBe(true);
    await click('Back');
    await page.evaluate(() => globalThis.releaseHistoryVoice());
    await expect.poll(() => page.evaluate(() => globalThis.historyVoiceResolved)).toBe(true);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.evaluate(() => globalThis.voiceBuffers.length)).toBe(beforeCancel);
    await page.reload();
    await click('Settings');
    await expect(gain).toHaveValue('0.25');
});

async function state(page) { return page.evaluate(() => globalThis.voiceHandles[0]?.state); }
async function expectLine(page, text) { await expect(page.locator('[role="status"]').filter({ hasText: text })).toHaveCount(1); }

test('recorded dialogue starts, manual advance stops only its owned line and text continues', async ({ page }) => {
    await setup(page, [line('Spoken line', '/voice.wav'), line('Manual tail')], { seconds: 5 });
    await expectLine(page, 'Spoken line');
    await expect.poll(() => state(page)).toBe('playing');
    await page.keyboard.press('Space');
    await expectLine(page, 'Manual tail');
    await expect.poll(() => state(page)).toBe('stopped');
});

test('automatic dialogue waits for actual WebAudio completion before advancing', async ({ page }) => {
    await setup(page, [line('Auto spoken', '/voice.wav'), line('Auto tail')]);
    await expect.poll(() => state(page)).toBe('playing');
    await page.evaluate(() => globalThis.voiceEngine.getHandler('dialogue').setAutoAdvanceDelay(100));
    await expectLine(page, 'Auto spoken');
    await expect.poll(() => state(page)).toBe('completed');
    await expectLine(page, 'Auto tail');
});

test('a menu pauses the recording clock and resumes the same owned playback', async ({ page }) => {
    await setup(page, [line('Pause spoken', '/voice.wav'), line('Pause tail')]);
    await expect.poll(() => state(page)).toBe('playing');
    await page.keyboard.press('Escape');
    await expect.poll(() => state(page)).toBe('paused');
    await page.waitForTimeout(2200);
    expect(await state(page)).toBe('paused');
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await expect.poll(() => state(page)).toBe('playing');
    await expect.poll(() => state(page)).toBe('completed');
    await expectLine(page, 'Pause spoken');
});

test('clearing a game cancels pending voice bytes without late playback', async ({ page }) => {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await setup(page, [line('Pending spoken', '/voice.wav')], { audioRoute: async route => {
        await gate;
        await route.fulfill({ body: tone(1), contentType: 'audio/wav' }).catch(() => {});
    } });
    await expectLine(page, 'Pending spoken');
    await expect.poll(() => state(page)).toBe('loading');
    await page.evaluate(() => globalThis.voiceEngine.clear());
    release();
    await expect.poll(() => state(page)).toBe('stopped');
    expect(await page.evaluate(() => globalThis.voiceEngine.audio.audioExists('/voice.wav'))).toBe(false);
});

test('explicit continue policy crosses a manual line boundary but game stop owns cancellation', async ({ page }) => {
    await setup(page, [line('Continue spoken', { assetUrl: '/voice.wav', onAdvance: 'continue' }), line('Continue tail')], { seconds: 5 });
    await expect.poll(() => state(page)).toBe('playing');
    await page.keyboard.press('Space');
    await expectLine(page, 'Continue tail');
    expect(await state(page)).toBe('playing');
    await page.evaluate(() => globalThis.voiceEngine.stop());
    await expect.poll(() => state(page)).toBe('stopped');
});

for (const mode of ['read', 'all']) {
    test(`${mode} skip stops a continued recording after an unvoiced line and still stops at the choice`, async ({ page }) => {
        await setup(page, [line('Retained spoken', { assetUrl: '/voice.wav', onAdvance: 'continue' }), line('Unvoiced line'), {
            type: 'choice', options: [{ label: 'Choose manually', commands: [line('Chosen branch')] }],
        }], { seconds: 20 });
        await expect.poll(() => state(page)).toBe('playing');
        await page.keyboard.press('Space');
        await expectLine(page, 'Unvoiced line');
        expect(await state(page)).toBe('playing');
        await page.keyboard.press('Escape');
        await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
        await shell(page).getByRole('combobox', { name: 'Skip mode', exact: true }).selectOption(mode);
        await shell(page).getByRole('button', { name: 'Start skipping', exact: true }).click();
        await expect.poll(() => page.evaluate(() => globalThis.voiceEngine.flow.currentInteraction)).toBe('choice');
        await expect.poll(() => state(page)).toBe('stopped');
        expect(await page.evaluate(() => globalThis.voiceEngine.stateManager.system.dialogue?.text)).not.toBe('Chosen branch');
    });
}
