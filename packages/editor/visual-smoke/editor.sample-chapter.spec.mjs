import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

import { dock, mountFixture, readFixture, setup, test } from './authoringHelpers.mjs';

const project = 'the-last-table';
const title = 'The Last Table';
const base = '/sample-chapter/';
const opening = 'At ten, the café belonged to the people who stayed to stack the chairs.';
const lynReady = 'Lyn: Ready?';
const johnReady = 'John: Ready?';
const reply = 'I thought we were just here to turn out the lights.';
const tableChoice = 'Leave it on the last table';
const stationChoice = 'Take it to the station';
const table = 'Tomorrow, someone will find it before they find the menu.';
const tableUnread = "The new owner said she’s keeping this table. It's the only one that doesn't wobble.";
const tablePage = 'Lyn set the book beside the sugar jar, open to the first clean page.';
const station = 'We can catch the last train if we leave now.';
const closing = 'Outside, John held the door while Lyn turned the key. Neither of them pulled away until they heard the lock catch.';
const frenchOpening = 'À dix heures, le café appartenait à ceux qui restaient pour empiler les chaises.';
const frenchTable = 'Le laisser sur la dernière table';
const frenchStation = 'L’emporter à la gare';
const lynClip = 'assets/voice/lyn-ready.wav';
const johnClip = 'assets/voice/john-ready.wav';
const music = 'assets/bgm/studio-loop.wav';
const types = {
    css: 'text/css', html: 'text/html', jpeg: 'image/jpeg', jpg: 'image/jpeg', js: 'text/javascript',
    json: 'application/json', png: 'image/png', svg: 'image/svg+xml', wav: 'audio/wav', webp: 'image/webp',
    woff2: 'font/woff2',
};
const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' });
const menu = page => page.locator('.zerith-player-shell');
const control = (page, name) => button(menu(page), name);
const status = page => page.locator('[aria-live="polite"][role="status"]');
const line = (page, text) => expect(status(page)).toContainText(text);
const canvas = page => page.locator('#game-canvas');
const audioStarts = page => page.evaluate(() => globalThis.sampleAudioStarts);
const paint = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

function useTimeouts(page) {
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(60_000);
}

async function fileMenu(page, name) {
    await button(page, 'File').click();
    await page.getByRole('menuitem').filter({ has: page.getByText(name, { exact: true }) }).click();
}

async function exportChapter(page, testInfo) {
    await setup(page);
    const root = await mountFixture(page, await readFixture(project));
    await page.evaluate(async path => {
        const { browserFsAdapter } = await import('/src/services/fs/browserFsAdapter.ts');
        const handle = await browserFsAdapter.getDirectoryHandle(path);
        globalThis.showDirectoryPicker = async () => handle;
    }, root);
    await fileMenu(page, 'Open Project…');
    const writer = page.getByRole('tablist', { name: 'Open files' }).getByRole('tab', { name: 'closing.zerith', exact: true });
    await expect(writer).toHaveAttribute('aria-selected', 'true', { timeout: 20_000 });
    await dock(page, 'preview');
    const preview = page.getByRole('application', { name: /^Game preview/u });
    await button(page, 'Play Preview').click();
    await expect(preview.getByRole('status')).toContainText(opening, { timeout: 20_000 });
    await preview.screenshot({ path: testInfo.outputPath('editor-preview.png') });
    await button(page, 'Stop Preview').click();

    await fileMenu(page, 'Export Game…');
    const dialog = page.getByRole('dialog', { name: 'Export Game', exact: true });
    await expect(dialog.getByLabel('Export for')).toHaveValue('itch-html5');
    await button(dialog, 'Check project').press('Enter');
    await expect(dialog.getByRole('status')).toHaveText('Release check passed.');
    const downloading = page.waitForEvent('download');
    await button(dialog, 'Export').click();
    const zip = unzipSync(await readFile(await (await downloading).path()));
    const receipt = JSON.parse(Buffer.from(zip['export-receipt.json']).toString('utf8'));
    await writeFile(testInfo.outputPath('export-receipt.json'), zip['export-receipt.json']);
    expect(receipt).toMatchObject({ contentSchemaVersion: 2, locales: ['en', 'fr'], profile: 'itch-html5', projectId: project });
    expect(receipt.artifactFiles.map(file => file.path)).toEqual(Object.keys(zip).filter(path => path !== 'export-receipt.json').sort());
    for (const { hash, path, size } of receipt.artifactFiles) {
        expect(zip[path].byteLength).toBe(size);
        expect(createHash('sha256').update(zip[path]).digest('hex')).toBe(hash);
    }
    expect(zip['index.html']).toBeDefined();
    expect(JSON.parse(Buffer.from(zip['game.json']).toString('utf8'))).toMatchObject({ id: project, startScene: 'closing', title });
    expect(Buffer.from(zip['scenes/closing.zerith']).toString('utf8')).toContain(opening);
    expect(zip['assets/CREDITS.txt']).toBeDefined();
    const credits = Buffer.from(zip['assets/CREDITS.txt']).toString('utf8');
    for (const creator of ['Breezy', 'Uncle Mugen', 'Kenney']) expect(credits).toContain(creator);
    return zip;
}

function fingerprint(bytes) {
    let hash = 2166136261;
    for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
    return `${bytes.length}:${hash >>> 0}`;
}

async function hostChapter(page, zip) {
    const clips = Object.fromEntries([lynClip, johnClip, music].map(name => {
        expect(zip[name], name).toBeDefined();
        expect(Buffer.from(zip[name].subarray(0, 4)).toString()).toBe('RIFF');
        return [fingerprint(zip[name]), name];
    }));
    await page.addInitScript(({ clips, title }) => {
        const bufferPaths = new WeakMap();
        const nativeDecode = OfflineAudioContext.prototype.decodeAudioData;
        const nativeStart = AudioBufferSourceNode.prototype.start;
        const nativeFill = CanvasRenderingContext2D.prototype.fillText;
        globalThis.sampleAudioStarts = [];
        globalThis.sampleTitleDrawn = false;
        OfflineAudioContext.prototype.decodeAudioData = function (data, onSuccess, onError) {
            const bytes = new Uint8Array(data);
            let hash = 2166136261;
            for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
            const asset = clips[`${bytes.length}:${hash >>> 0}`];
            if (!asset) return nativeDecode.call(this, data, onSuccess, onError);
            const remember = buffer => {
                bufferPaths.set(buffer, asset);
                return buffer;
            };
            if (typeof onSuccess !== 'function') return nativeDecode.call(this, data, onSuccess, onError).then(remember);
            return nativeDecode.call(this, data, buffer => onSuccess(remember(buffer)), onError);
        };
        AudioBufferSourceNode.prototype.start = function (...args) {
            Reflect.apply(nativeStart, this, args);
            const asset = bufferPaths.get(this.buffer);
            if (asset) globalThis.sampleAudioStarts.push(asset);
        };
        CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
            Reflect.apply(nativeFill, this, [text, ...args]);
            if (text === title) globalThis.sampleTitleDrawn = true;
        };
    }, { clips, title });
    const requests = new Set();
    const missing = [];
    await page.route(`**${base}**`, route => {
        const name = decodeURIComponent(new URL(route.request().url()).pathname.slice(base.length)) || 'index.html';
        if (!zip[name]) {
            missing.push(name);
            return route.fulfill({ status: 404 });
        }
        requests.add(name);
        return route.fulfill({ body: Buffer.from(zip[name]), contentType: types[name.split('.').at(-1)] ?? 'application/octet-stream' });
    });
    await page.goto(`http://127.0.0.1:1422${base}`);
    return { missing, requests };
}

async function pressNext(page, next = () => false) {
    const before = await status(page).textContent();
    await paint(page);
    await button(page, 'Continue story').press('Space');
    await expect.poll(async () => await next() || (await status(page).textContent()) !== before).toBe(true);
}

async function advanceTo(page, target) {
    for (let step = 0; step < 12 && !await target.isVisible(); step++) {
        await pressNext(page, () => target.isVisible());
    }
    await expect(target).toBeVisible();
}

const advanceToLine = (page, text) => advanceTo(page, status(page).filter({ hasText: text }));

async function pause(page) {
    await paint(page);
    await page.keyboard.press('Escape');
    await expect(menu(page).getByRole('heading', { name: 'Paused', exact: true })).toBeVisible();
}

async function startSkip(page) {
    await pause(page);
    await control(page, 'Settings').click();
    await menu(page).getByRole('combobox', { name: 'Skip mode', exact: true }).selectOption('read');
    await control(page, 'Start skipping').click();
    await expect(menu(page)).toBeHidden();
}

async function returnToTitle(page) {
    await pause(page);
    await control(page, 'Return to title').click();
    await control(page, 'Confirm').click();
    await expect(control(page, 'New Game')).toBeVisible();
}

async function save(page) {
    await pause(page);
    await control(page, 'Save').click();
    await control(page, /^Slot 1\b/u).click();
    await expect(menu(page).getByRole('status')).toHaveText('Saved to slot 1.');
}

async function replay(page, announcement, clip) {
    const count = (await audioStarts(page)).length;
    await control(page, `Replay voice for ${announcement}`).click();
    await expect.poll(async () => (await audioStarts(page)).slice(count)).toContain(clip);
}

async function setInstantText(page) {
    await control(page, 'Settings').click();
    await menu(page).getByRole('slider', { name: 'Text delay', exact: true }).fill('0');
    await menu(page).getByRole('checkbox', { name: 'Dialogue announcements', exact: true }).check();
    await control(page, 'Back').click();
}

test('opens the sample chapter in Editor and plays both routes from its exported ZIP', async ({ page }, testInfo) => {
    test.setTimeout(process.env.CI ? 300_000 : 150_000);
    useTimeouts(page);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const zip = await test.step('Open the sample folder, Preview the Writer scene and export', () => exportChapter(page, testInfo));
    const player = await page.context().newPage();
    useTimeouts(player);
    player.on('pageerror', error => errors.push(error.message));
    const { missing, requests } = await hostChapter(player, zip);
    const choose = text => button(player, text);

    await test.step('Play the opening composition and hear Lyn’s recording', async () => {
        await expect(menu(player).getByRole('heading', { name: title, exact: true })).toBeVisible();
        await setInstantText(player);
        await control(player, 'New Game').click();
        await line(player, title);
        await expect.poll(() => player.evaluate(() => globalThis.sampleTitleDrawn)).toBe(true);
        await canvas(player).screenshot({ path: testInfo.outputPath('opening-title.png') });
        await line(player, opening);
        await canvas(player).screenshot({ path: testInfo.outputPath('opening-evening.png') });
        await pressNext(player);
        await line(player, lynReady);
        await expect.poll(() => audioStarts(player)).toEqual(expect.arrayContaining([music, lynClip]));
        await pressNext(player);
        await line(player, reply);
    });

    await test.step('Load a saved branch after reload, replay History and step back to reroute', async () => {
        await advanceTo(player, choose(tableChoice));
        await expect(choose(stationChoice)).toBeVisible();
        await choose(tableChoice).press('Enter');
        await line(player, table);
        await save(player);
        await player.reload();
        await control(player, 'Load').click();
        const slot = control(player, /^Slot 1\b/u);
        await expect(slot).toContainText(table);
        await slot.click();
        await expect(menu(player)).toBeHidden();
        await expect.poll(() => audioStarts(player)).toContain(music);
        // Load restores the stage quietly. Its current line is still in History.
        await pause(player);
        await control(player, 'History').click();
        await expect(menu(player).locator('article').getByText(table, { exact: true })).toBeVisible();
        await replay(player, lynReady, lynClip);
        await control(player, 'Back').click();
        const previousStarts = (await audioStarts(player)).filter(path => path === music).length;
        await control(player, 'Step back').click();
        await expect(choose(tableChoice)).toBeVisible();
        await expect.poll(async () => (await audioStarts(player)).filter(path => path === music).length).toBeGreaterThan(previousStarts);
        await choose(stationChoice).press('Enter');
        await line(player, station);
        await canvas(player).screenshot({ path: testInfo.outputPath('station-route.png') });
        await advanceToLine(player, johnReady);
        await expect.poll(() => audioStarts(player)).toContain(johnClip);
        await pause(player);
        await control(player, 'History').click();
        await expect(menu(player).locator('article').getByText(table, { exact: true })).toHaveCount(0);
        await replay(player, johnReady, johnClip);
        await menu(player).screenshot({ path: testInfo.outputPath('history.png') });
        await control(player, 'Back').click();
        await control(player, 'Resume').click();
        await advanceToLine(player, closing);
        await canvas(player).screenshot({ path: testInfo.outputPath('nightfall.png') });
    });

    await test.step('Read-only skip stops at the choice and at the first unread branch line', async () => {
        await returnToTitle(player);
        await control(player, 'New Game').click();
        await line(player, opening);
        await startSkip(player);
        await expect(choose(tableChoice)).toBeVisible();
        await expect(choose(stationChoice)).toBeVisible();
        await choose(tableChoice).press('Enter');
        await line(player, table);
        await startSkip(player);
        await line(player, tableUnread);
        await player.waitForTimeout(500);
        await line(player, tableUnread);
        await pressNext(player);
        await line(player, tablePage);
        await advanceToLine(player, closing);
    });

    await test.step('Auto-Advance plays the French opening and stops at the translated decision', async () => {
        await returnToTitle(player);
        await control(player, 'Settings').click();
        await menu(player).getByRole('combobox', { name: 'Language', exact: true }).selectOption({ label: 'fr' });
        await menu(player).getByRole('checkbox', { name: 'Auto-Advance', exact: true }).check();
        await control(player, 'Back').click();
        const before = (await audioStarts(player)).length;
        await control(player, 'New Game').click();
        await line(player, frenchOpening);
        await line(player, 'Lyn: Prêt ?');
        await expect(choose(frenchTable)).toBeVisible({ timeout: 40_000 });
        await expect(choose(frenchStation)).toBeVisible();
        await player.waitForTimeout(1700);
        await expect(choose(frenchTable)).toBeVisible();
        await expect(choose(frenchStation)).toBeVisible();
        await canvas(player).screenshot({ path: testInfo.outputPath('french-decision.png') });
        await choose(frenchStation).press('Enter');
        await line(player, 'On peut attraper le dernier train si on part maintenant.');
        expect((await audioStarts(player)).slice(before).filter(path => path !== music)).toEqual([]);
    });

    expect([...requests]).toEqual(expect.arrayContaining([
        'assets/bg/cafe-evening.webp', 'assets/bg/cafe-night.webp', 'locales/fr.json', lynClip, johnClip, music,
    ]));
    expect(missing).toEqual([]);
    expect(errors).toEqual([]);
    await player.close();
});
