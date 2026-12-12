import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

const shell = page => page.locator('.zerith-player-shell');
const panel = page => shell(page).getByRole('dialog');
const assetRoot = '/rollback-assets/';
const gameId = 'rollback-resources-check';
const storageKey = slot => `zerith:web:${gameId}:zerith_save_${slot}`;
const line = (id, text, voice) => ({ type: 'dialogue', speaker: 'Guide', lineId: id, text, instant: true, ...(voice ? { voice } : {}) });
const set = (key, value) => ({ type: 'set', key, value });
const item = description => ({ type: 'item', action: 'update', id: 'letter', changes: { description, opaque: { description } } });
const background = name => ({ type: 'background', assetUrl: `${assetRoot}${name}.png` });
const snapshot = page => page.evaluate(() => {
    const engine = globalThis.rollbackEngine;
    return engine ? { state: engine.state, items: engine.items.getAll(), history: engine.history.getAll().map(entry => entry.text),
        moments: engine.checkpoints.list().map(entry => entry.metadata), settled: engine.flow.currentPresentationSettled,
        interaction: engine.flow.currentInteraction, started: engine.isStarted, background: engine.stateManager.system.background } : undefined;
});
async function expectLine(page, text) {
    await expect(page.locator('#game-canvas')).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
        const node = globalThis.rollbackEngine?.getHandler('dialogue')?.renderer?.messageText;
        return node ? { text: node.text, visible: node.visible, attached: !!node.parent && !node.destroyed } : undefined;
    })).toEqual({ text, visible: true, attached: true });
}
const ready = page => expect.poll(async () => (await snapshot(page))?.settled).toBe(true);

function crc32(bytes) {
    let crc = 0xFF_FF_FF_FF;
    for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xEDB88320 ^ crc >>> 1 : crc >>> 1; }
    return (crc ^ 0xFF_FF_FF_FF) >>> 0;
}
function png(red, green, blue) {
    const chunk = (type, data) => {
        const label = Buffer.from(type), result = Buffer.alloc(data.length + 12);
        result.writeUInt32BE(data.length); label.copy(result, 4); data.copy(result, 8);
        result.writeUInt32BE(crc32(Buffer.concat([label, data])), result.length - 4); return result;
    };
    const header = Buffer.alloc(13); header.writeUInt32BE(1); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, red, green, blue, 255]))), chunk('IEND', Buffer.alloc(0))]);
}
function wav() {
    const samples = 12_000, bytes = Buffer.alloc(44 + samples * 2);
    bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
    bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
    for (let index = 0; index < samples; index++) bytes.writeInt16LE(Math.round(Math.sin(index * 2 * Math.PI * 220 / 8000) * 1200), 44 + index * 2);
    return bytes;
}

async function setup(page, commands, { macros = {}, resources = false } = {}) {
    const requests = [], audioRequests = [], gate = { delayed: false, entered: 0, release: () => {} };
    let waiting = Promise.resolve();
    gate.delay = () => { gate.delayed = true; waiting = new Promise(resolve => { gate.release = () => { gate.delayed = false; resolve(); }; }); };
    page.on('request', request => { const path = new URL(request.url()).pathname; if (path.startsWith(assetRoot)) { requests.push(path); if (path.endsWith('.wav')) audioRequests.push({ path, type: request.resourceType() }); } });
    const font = resources ? await readFile('node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.ttf') : undefined;
    await page.route('**/rollback-assets/*', async route => {
        const name = new URL(route.request().url()).pathname.slice(assetRoot.length);
        if (name === 'slow.png' && gate.delayed) { gate.entered++; await waiting; }
        if (route.request().failure()) return;
        try {
            if (name.startsWith('missing')) await route.fulfill({ status: 404, body: 'missing fixture' });
            else if (name.endsWith('.ttf')) await route.fulfill({ body: font, contentType: 'font/ttf' });
            else if (name.endsWith('.wav')) await route.fulfill({ body: wav(), contentType: 'audio/wav' });
            else await route.fulfill({ body: name === 'fr.png' ? png(0, 0, 255) : name === 'next.png' ? png(0, 255, 0) : png(255, 0, 0), contentType: 'image/png' });
        } catch (error) { if (!route.request().failure()) throw error; }
    });
    await page.route('**/src/main.ts', async route => {
        const response = await route.fetch(), source = await response.text();
        expect(source).toContain('await bootstrapPlayer({');
        await route.fulfill({ response, body: source.replace('await bootstrapPlayer({', 'globalThis.rollbackEngine = await bootstrapPlayer({') });
    });
    await page.route('**/engine.config.json', route => route.fulfill({ json: {
        accessibility: { captions: true, reducedMotion: true, typewriterSpeedMultiplier: 0 },
        audio: { defaultBlipUrl: null, muted: true }, player: {},
    } }));
    const locales = Object.fromEntries(['en', 'fr'].map(locale => [locale, { locale, namespaces: {
        chapter: { shared: `Scene ${locale}`, tail: `Tail ${locale}` }, 'macro.conversation': { shared: `Macro ${locale}` },
    } }]));
    const profiles = Object.fromEntries(['en', 'fr'].map(locale => [locale, {
        font: { family: 'Rollback resource probe', assetUrl: `${assetRoot}font-${locale}.ttf` },
        images: { [`${assetRoot}source.png`]: `${assetRoot}${locale}.png` },
        voices: { chapter: { shared: `${assetRoot}voice-${locale}.wav`, tail: `${assetRoot}tail-${locale}.wav` },
            'macro.conversation': { shared: `${assetRoot}macro-${locale}.wav` } },
    }]));
    await page.route('**/game.json', route => route.fulfill({ json: {
        schemaVersion: 2, id: gameId, title: 'Rollback resources check', startScene: 'intro',
        scenes: { intro: '/rollback-scene.json' }, macros: '/rollback-macros.json',
        items: { letter: { name: 'Letter', description: 'First', type: 'evidence', opaque: { description: 'First' } } },
        ...(resources ? { localization: { defaultLocale: 'en', locales, profiles } } : {}),
    } }));
    await page.route('**/rollback-scene.json', route => route.fulfill({ json: { schemaVersion: 2, localeNamespace: 'chapter', commands } }));
    await page.route('**/rollback-macros.json', route => route.fulfill({ json: macros }));
    await page.goto('http://127.0.0.1:1423/');
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(shell(page)).toBeHidden(); await ready(page);
    return { requests, audioRequests, gate };
}

async function advance(page, text) { await ready(page); await page.keyboard.press('Space'); await expectLine(page, text); await ready(page); }
async function pause(page) { await ready(page); await page.keyboard.press('Escape'); await expect(shell(page)).toBeVisible(); }
async function resume(page) { await shell(page).getByRole('button', { name: 'Resume', exact: true }).click(); await expect(shell(page)).toBeHidden(); }
async function history(page) { await pause(page); await shell(page).getByRole('button', { name: 'History', exact: true }).click(); await expect(shell(page).getByRole('heading', { name: 'Earlier moments', exact: true })).toBeVisible(); }
async function save(page, slot = 1) {
    await ready(page); await page.keyboard.press('s');
    await shell(page).getByRole('button', { name: `Slot ${slot}`, exact: false }).click();
    await expect(shell(page).getByRole('status')).toHaveText(`Saved to slot ${slot}.`);
    const data = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey(slot));
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click(); await resume(page); return data;
}
async function load(page, slot = 1, title = false) {
    if (title) await shell(page).getByRole('button', { name: 'Load', exact: true }).click();
    else { await ready(page); await page.keyboard.press('l'); }
    await shell(page).getByRole('button', { name: `Slot ${slot}`, exact: false }).click();
    if (!title) await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
}
async function language(page, locale) {
    await pause(page); await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await shell(page).getByRole('combobox', { name: 'Language', exact: true }).selectOption({ label: locale });
    await expect(shell(page)).toContainText('Language applies when starting a new game or loading a save.');
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click(); await resume(page);
}
async function resourceState(page) {
    return page.evaluate(() => {
        const engine = globalThis.rollbackEngine, dialogue = engine?.getHandler('dialogue');
        const font = dialogue?.renderer?.messageText?.style?.fontFamily;
        const resource = engine?.display.getLayer('background').children[0]?.texture?.source?.resource;
        let pixel;
        if (resource) { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; const context = canvas.getContext('2d'); context.drawImage(resource, 0, 0, 1, 1); pixel = [...context.getImageData(0, 0, 1, 1).data]; }
        return { font: String(font), fonts: [...document.fonts].filter(face => face.family === font).map(face => face.status), pixel,
            voice: dialogue?.lineVoice?.state, muted: engine?.audio.muted };
    });
}
const initialItem = [{ type: 'item', action: 'add', id: 'letter' }];

test.beforeEach(async ({ page }) => { page.__rollbackErrors = []; page.on('pageerror', error => page.__rollbackErrors.push(error.message)); });
test.afterEach(async ({ page }) => { expect(page.__rollbackErrors).toEqual([]); });

test('PageUp and visible Step back restore exact variables and full item payloads', async ({ page }, testInfo) => {
    await setup(page, [...initialItem, set('stage', 1), line('one', 'First moment'), set('stage', 2), item('Second'), line('two', 'Second moment'), set('stage', 3), item('Third'), line('three', 'Third moment')]);
    await advance(page, 'Second moment'); await advance(page, 'Third moment');
    await expect.poll(async () => (await snapshot(page)).moments.length).toBe(3);
    await page.keyboard.press('PageUp'); await expectLine(page, 'Second moment');
    expect(await snapshot(page)).toMatchObject({ state: { stage: 2 }, items: [{ id: 'letter', description: 'Second', opaque: { description: 'Second' } }] });
    await pause(page); await shell(page).getByRole('button', { name: 'Step back', exact: true }).click();
    await expect(shell(page)).toBeHidden(); await expectLine(page, 'First moment');
    expect(await snapshot(page)).toMatchObject({ state: { stage: 1 }, items: [{ id: 'letter', description: 'First', opaque: { description: 'First' } }] });
    expect(await page.evaluate(() => globalThis.rollbackEngine.readProgress.getAllAuthored())).toContainEqual({ lineId: 'three', unit: { kind: 'scene', name: 'intro' } });
    await page.screenshot({ path: testInfo.outputPath('rollback-step-back.png') });
});

test('Earlier moments distinguishes duplicate labels by index and restores a choice for a different branch', async ({ page }) => {
    const branch = name => [set('route', name), item(name), line(name, `${name} branch`)];
    await setup(page, [...initialItem, set('stage', 1), line('d1', 'Duplicate'), set('stage', 2), item('Second'), line('d2', 'Duplicate'),
        { type: 'choice', options: [{ label: 'Left', commands: branch('Left') }, { label: 'Right', commands: branch('Right') }] }]);
    await page.keyboard.press('Space'); await expect.poll(async () => (await snapshot(page)).state.stage).toBe(2); await ready(page);
    await page.keyboard.press('Space'); await expect.poll(async () => (await snapshot(page)).interaction).toBe('choice'); await ready(page);
    await page.keyboard.press('Enter'); await expectLine(page, 'Left branch'); await ready(page);
    await history(page);
    await expect(shell(page).getByRole('button', { name: '1. Guide: Duplicate', exact: true })).toBeVisible();
    await shell(page).getByRole('button', { name: '2. Guide: Duplicate', exact: true }).click();
    await expect(shell(page)).toBeHidden(); await expectLine(page, 'Duplicate');
    expect(await snapshot(page)).toMatchObject({ state: { stage: 2 }, items: [{ description: 'Second' }] });
    expect((await snapshot(page)).state.route).toBeUndefined();
    await page.keyboard.press('Space'); await expect.poll(async () => (await snapshot(page)).interaction).toBe('choice'); await ready(page);
    await history(page); await shell(page).getByRole('button', { name: '3. Choice', exact: true }).click();
    await expect(shell(page)).toBeHidden(); await expect.poll(async () => (await snapshot(page)).interaction).toBe('choice'); await ready(page);
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await expectLine(page, 'Right branch');
    expect(await snapshot(page)).toMatchObject({ state: { route: 'Right' }, items: [{ description: 'Right' }] });
    expect((await snapshot(page)).history).not.toContain('Left branch');
});

test('a full slot persists a bounded pooled suffix and restores Back after browser reload', async ({ page }) => {
    const commands = [...initialItem, ...Array.from({ length: 20 }, (_, index) => [set('stage', index), item(`Step ${index}`), line(`step-${index}`, `Step ${index}`)]).flat()];
    await setup(page, commands);
    for (let index = 1; index < 20; index++) await advance(page, `Step ${index}`);
    const data = await save(page);
    expect(data.saveSchemaVersion).toBe(3); expect(data.narrative.items[0].description).toBe('Step 19');
    expect(data.rollback.frames.length).toBeLessThanOrEqual(16); expect(data.rollback.frames.length).toBeGreaterThan(1);
    expect(data.rollback.sources).toHaveLength(1); expect(Buffer.byteLength(JSON.stringify(data.rollback))).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(data.rollback.frames.at(-1).metadata.text).toBe('Step 19');
    await page.reload(); await load(page, 1, true); await expect(shell(page)).toBeHidden(); await expectLine(page, 'Step 19'); await ready(page);
    await page.keyboard.press('PageUp'); await expectLine(page, 'Step 18');
    expect(await snapshot(page)).toMatchObject({ state: { stage: 18 }, items: [{ description: 'Step 18' }] });
});

test('title-screen Load and Step back restart the saved whole-track music loop', async ({ page }) => {
    const track = `${assetRoot}music.wav`;
    await page.addInitScript(() => {
        const nativeStart = AudioBufferSourceNode.prototype.start;
        const nativeStop = AudioBufferSourceNode.prototype.stop;
        const instances = new WeakSet();
        globalThis.startedStoryLoops = [];
        globalThis.stoppedStoryLoops = 0;
        AudioBufferSourceNode.prototype.start = function (...args) {
            Reflect.apply(nativeStart, this, args);
            if (this.loop && this.buffer?.duration === 1.5) {
                instances.add(this);
                globalThis.startedStoryLoops.push({ end: this.loopEnd, offset: args[1] ?? 0 });
            }
        };
        AudioBufferSourceNode.prototype.stop = function (...args) {
            Reflect.apply(nativeStop, this, args);
            if (instances.delete(this)) globalThis.stoppedStoryLoops++;
        };
    });
    const loops = () => page.evaluate(() => globalThis.startedStoryLoops);
    const stops = () => page.evaluate(() => globalThis.stoppedStoryLoops);
    const portableState = slot => {
        const state = structuredClone(slot);
        delete state.meta;
        // Current saves resume from the continuation cursor.
        delete state.index;
        // Load assigns a new execution occurrence in the fresh playthrough.
        delete state.continuation.provenance.occurrence;
        for (const frame of state.rollback.frames) delete frame.continuation.provenance.occurrence;
        return state;
    };
    const loop = { end: 0, offset: 0 };
    await setup(page, [
        { action: 'play', assetUrl: track, loop: true, type: 'bgm', volume: 0.4 },
        set('stage', 1), line('first', 'Music begins'),
        set('stage', 2), line('second', 'Keep the music playing'),
        { action: 'stop', type: 'bgm' }, set('stage', 3), line('third', 'Music stops'),
    ]);
    await expect.poll(loops).toEqual([loop]);
    await advance(page, 'Keep the music playing');
    const original = await save(page);
    expect(original.narrative.audio).toEqual({
        bgm: { gain: 0.4, loop: true, paused: false, source: { kind: 'url', url: track }, start: 0 },
        sfx: [], version: 1,
    });
    expect(original.rollback.frames).toHaveLength(2);
    await advance(page, 'Music stops');
    await expect.poll(stops).toBe(1);
    expect((await save(page, 2)).narrative.audio).toEqual({ sfx: [], version: 1 });

    await page.reload();
    await load(page, 1, true);
    await expect(shell(page)).toBeHidden(); await expectLine(page, 'Keep the music playing');
    await expect.poll(loops).toEqual([loop]);
    const reloaded = await save(page, 3);
    expect(portableState(reloaded)).toEqual(portableState(original));

    await pause(page);
    await shell(page).getByRole('button', { name: 'Step back', exact: true }).click();
    await expect(shell(page)).toBeHidden(); await expectLine(page, 'Music begins');
    await expect.poll(loops).toEqual([loop, loop]);
    await expect.poll(stops).toBe(1);
    const rolledBack = await save(page, 4);
    expect(rolledBack.state).toEqual({ stage: 1 });
    expect(rolledBack.narrative.audio).toEqual(original.narrative.audio);
    expect(rolledBack.rollback.frames.map(frame => frame.metadata.text)).toEqual(['Music begins']);
    expect((await snapshot(page)).history).toEqual(['Music begins']);
    await advance(page, 'Keep the music playing');
    await advance(page, 'Music stops');
    await expect.poll(stops).toBe(2);
    expect((await save(page, 5)).narrative.audio).toEqual({ sfx: [], version: 1 });
});

test('corrupt optional suffix version/source preserves the valid primary and warns after restoration', async ({ page }) => {
    const warnings = []; page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()); });
    await setup(page, [set('stage', 1), line('one', 'Primary one'), set('stage', 2), line('two', 'Primary two')]);
    await advance(page, 'Primary two'); const original = await save(page);
    for (const corruption of ['version', 'source']) {
        const data = structuredClone(original);
        if (corruption === 'version') data.rollback.version = 99; else data.rollback.sources[0].sourceFingerprint = 'stale-optional-source';
        await page.evaluate(({ key, data }) => localStorage.setItem(key, JSON.stringify(data)), { key: storageKey(1), data });
        const before = warnings.length; await load(page); await expect(shell(page)).toBeHidden(); await expectLine(page, 'Primary two'); await ready(page);
        expect((await snapshot(page)).state.stage).toBe(2);
        await expect.poll(() => warnings.slice(before).some(value => value.includes('Optional checkpoint history was discarded'))).toBe(true);
        await pause(page); await expect(shell(page).getByRole('button', { name: 'Step back', exact: true })).toBeDisabled(); await resume(page);
    }
});

test('delayed saved-asset restoration keeps the menu busy and browser reload cancels the old operation', async ({ page }) => {
    const { gate } = await setup(page, [background('slow'), line('old', 'Old image'), background('next'), line('new', 'New image')]);
    await advance(page, 'New image'); await save(page);
    await page.reload(); gate.delay();
    await load(page, 1, true); await expect.poll(() => gate.entered).toBeGreaterThan(0);
    await expect(panel(page)).toHaveAttribute('aria-busy', 'true');
    for (const button of await shell(page).getByRole('button').all()) await expect(button).toBeDisabled();
    await page.keyboard.press('Escape'); await expect(shell(page)).toBeVisible(); await expect(panel(page)).toHaveAttribute('aria-busy', 'true');
    await page.reload(); gate.release();
    await expect(shell(page).getByRole('button', { name: 'New Game', exact: true })).toBeVisible();
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click(); await expectLine(page, 'Old image'); await ready(page);
    expect((await snapshot(page)).background).toBe(`${assetRoot}slow.png`);
});

const localeCommands = [background('source'), line('shared', 'Scene source', `${assetRoot}authored.wav`), { type: 'call', name: 'conversation' }, line('tail', 'Tail source', `${assetRoot}authored.wav`)];
const localeMacros = { conversation: [line('shared', 'Macro source', `${assetRoot}authored.wav`)] };

test('selected language keeps real font/image/voice resources current through Save Load and Back', async ({ page }, testInfo) => {
    const { requests, audioRequests } = await setup(page, localeCommands, { macros: localeMacros, resources: true });
    await expectLine(page, 'Scene en');
    await expect.poll(async () => (await resourceState(page)).fonts).toEqual(['loaded']);
    await expect.poll(async () => (await resourceState(page)).pixel).toEqual([255, 0, 0, 255]);
    await expect.poll(() => requests.includes(`${assetRoot}voice-en.wav`)).toBe(true);
    expect(audioRequests.find(request => request.path === `${assetRoot}voice-en.wav`)?.type).toBe('fetch');
    await expect.poll(async () => (await resourceState(page)).voice).toMatch(/playing|completed/);
    await expect.poll(async () => (await resourceState(page)).voice).toBe('completed');
    const fontEn = (await resourceState(page)).font; expect((await resourceState(page)).muted).toBe(true);
    const first = await save(page, 1); await advance(page, 'Macro en'); await save(page, 2);
    await expect.poll(() => requests.includes(`${assetRoot}macro-en.wav`)).toBe(true);
    await language(page, 'fr'); await expectLine(page, 'Macro en'); expect((await resourceState(page)).font).toBe(fontEn);
    await load(page, 2); await expect(shell(page)).toBeHidden(); await expectLine(page, 'Macro fr'); await ready(page);
    await expect.poll(async () => (await resourceState(page)).pixel).toEqual([0, 0, 255, 255]);
    const fontFr = (await resourceState(page)).font; expect(fontFr).not.toBe(fontEn); expect((await resourceState(page)).fonts).toEqual(['loaded']);
    await page.keyboard.press('PageUp'); await expectLine(page, 'Scene fr'); await ready(page);
    expect((await resourceState(page)).font).toBe(fontFr); expect((await snapshot(page)).background).toBe(`${assetRoot}source.png`);
    await advance(page, 'Macro fr'); await expect.poll(() => requests.includes(`${assetRoot}macro-fr.wav`)).toBe(true);
    expect(audioRequests.find(request => request.path === `${assetRoot}macro-fr.wav`)?.type).toBe('fetch');
    await expect.poll(async () => (await resourceState(page)).voice).toMatch(/playing|completed/);
    await expect.poll(async () => (await resourceState(page)).voice).toBe('completed');
    const current = await save(page, 3); expect(current.continuation.sourceFingerprint).toBe(first.continuation.sourceFingerprint);
    expect(current.continuation.replay.command.voice).toBe(`${assetRoot}authored.wav`);
    expect((await snapshot(page)).history).toEqual(['Scene en', 'Macro fr']);
    await page.screenshot({ path: testInfo.outputPath('rollback-selected-locale.png') });
});

test('failed staged-language Load then Resume retains the previous active resources and following dialogue', async ({ page }) => {
    await setup(page, localeCommands, { macros: localeMacros, resources: true }); await expectLine(page, 'Scene en');
    await save(page); await advance(page, 'Macro en'); const font = (await resourceState(page)).font; await language(page, 'fr');
    await page.evaluate(key => { const data = JSON.parse(localStorage.getItem(key)); data.system.background = '/rollback-assets/missing.png'; localStorage.setItem(key, JSON.stringify(data)); }, storageKey(1));
    await load(page); await expect(shell(page).getByRole('status')).toContainText('missing.png');
    await shell(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click(); await resume(page); await expectLine(page, 'Macro en');
    expect((await resourceState(page)).font).toBe(font); expect((await resourceState(page)).pixel).toEqual([255, 0, 0, 255]);
    await advance(page, 'Tail en'); expect((await resourceState(page)).font).toBe(font);
});

test('native quota keeps an 8,000-command primary loadable when the compression retry is rejected', async ({ page }) => {
    test.setTimeout(120_000);
    await page.addInitScript(() => {
        const native = Storage.prototype.setItem, probe = { attempts: [], expectedPrimary: undefined };
        globalThis.quotaWrites = probe;
        Storage.prototype.setItem = function (key, value) {
            if (!String(key).endsWith('zerith_save_1')) return Reflect.apply(native, this, [key, value]);
            if (value.startsWith('zerith:zlib:1:')) {
                probe.attempts.push({ accepted: false, compressed: true, error: 'QuotaExceededError' });
                throw new DOMException('Compressed slot rejected for the primary fallback test.', 'QuotaExceededError');
            }
            const data = JSON.parse(value), primary = { ...data }; delete primary.rollback;
            const attempt = { bytes: new Blob([value]).size, frames: data.rollback?.frames.length ?? 0,
                hasHistory: Object.hasOwn(data, 'rollback'), primaryMatches: probe.expectedPrimary === undefined || value === probe.expectedPrimary };
            if (probe.expectedPrimary === undefined) probe.expectedPrimary = JSON.stringify(primary);
            probe.attempts.push(attempt);
            try { const result = Reflect.apply(native, this, [key, value]); attempt.accepted = true; probe.expectedPrimary = undefined; return result; }
            catch (error) { attempt.accepted = false; attempt.error = error.name; attempt.nativeException = error instanceof DOMException; throw error; }
        };
    });
    const text = index => `Line ${index} ${'A concrete story phrase. '.repeat(4)}`;
    await setup(page, Array.from({ length: 8000 }, (_, index) => ({ ...line(`line-${index}`, text(index)), speaker: '' })));
    for (let index = 1; index <= 32; index++) await advance(page, text(index));
    await page.keyboard.press('s');
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    await expect(shell(page).getByRole('status')).toHaveText('Saved to slot 1. Earlier moments omitted because save storage is full.');
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey(1));
    const attempts = await page.evaluate(() => globalThis.quotaWrites.attempts);
    expect(attempts).toHaveLength(3);
    expect(attempts[0]).toMatchObject({ accepted: false, error: 'QuotaExceededError', frames: 16, hasHistory: true, nativeException: true });
    expect(attempts[1]).toEqual({ accepted: false, compressed: true, error: 'QuotaExceededError' });
    expect(attempts[2]).toMatchObject({ accepted: true, frames: 0, hasHistory: false, primaryMatches: true });
    expect(saved.saveSchemaVersion).toBe(3); expect(saved.rollback).toBeUndefined(); expect(saved.narrative.version).toBe(1);
    expect(saved.continuation.runtimeScript).toHaveLength(8000); expect(saved.continuation.replay.command.lineId).toBe('line-32');
    expect(saved.system.history).toHaveLength(33);
    await page.reload(); await load(page, 1, true); await expect(shell(page)).toBeHidden(); await expectLine(page, text(32)); await ready(page);
    await pause(page); await expect(shell(page).getByRole('button', { name: 'Step back', exact: true })).toBeDisabled(); await resume(page);
    await advance(page, text(33)); expect((await snapshot(page)).history).toHaveLength(34);
});
