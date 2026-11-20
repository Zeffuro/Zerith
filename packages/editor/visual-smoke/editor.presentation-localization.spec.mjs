import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const dialogue = page => page.evaluate(async () => (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine?.stateManager.system.dialogue?.text);

async function play(page, root, file) {
    await page.evaluate(async ({ root, file }) => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/${file}`, file), { root, file });
    await dock(page, 'preview');
    await expect.poll(() => page.evaluate(async () => Boolean((await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine))).toBe(true);
    await page.getByTitle('Play Preview', { exact: true }).click();
}

test('previews the selected writer namespace and explicit macro namespace without translating authored arrays', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    const source = 'scene intro\nnamespace custom.chapter\n: "Source scene" [lineId="shared",instant=true]\ncall conversation\n';
    const other = 'scene other\nnamespace other.chapter\n: "Other source" [lineId="shared",instant=true]\n';
    const macro = [{ instant: true, lineId: 'shared', speaker: '', text: 'Source macro', type: 'dialogue' }];
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { ...config.accessibility, captions: true, reducedMotion: true, typewriterSpeedMultiplier: 0 }, audio: { ...config.audio, defaultBlipUrl: null, muted: true } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { intro: '/scenes/intro.zerith', other: '/scenes/other.zerith' }, startScene: 'intro', macros: '/macros.json',
        localization: { defaultLocale: 'fr', macroNamespaces: { conversation: 'custom.macro' }, locales: {
            fr: { locale: 'fr', namespaces: { 'custom.chapter': { shared: 'Scène française' }, 'custom.macro': { shared: 'Macro française' }, 'other.chapter': { shared: 'Autre scène' } } },
            __source__: { locale: '__source__', namespaces: { 'custom.chapter': { shared: 'Valid named locale' } } },
        } } }));
    files['scenes/intro.zerith'] = Buffer.from(source).toString('base64');
    files['scenes/other.zerith'] = Buffer.from(other).toString('base64');
    files['macros.json'] = Buffer.from(JSON.stringify({ conversation: macro })).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await play(page, root, 'intro.zerith');
    await expect.poll(() => dialogue(page)).toBe('Scène française');
    await page.evaluate(async () => (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine.flow.playNext());
    await expect.poll(() => dialogue(page)).toBe('Macro française');
    expect(await page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().macros.conversation[0].text)).toBe('Source macro');
    await page.getByTitle('Stop Preview', { exact: true }).click();
    await play(page, root, 'other.zerith');
    await expect.poll(() => dialogue(page)).toBe('Autre scène');
    await page.getByTitle('Stop Preview', { exact: true }).click();
    await page.locator('label[title="Preview locale"] select').selectOption({ label: 'Source text' });
    await play(page, root, 'intro.zerith');
    await expect.poll(() => dialogue(page)).toBe('Source scene');
    await page.getByTitle('Stop Preview', { exact: true }).click();
    await page.locator('label[title="Preview locale"] select').selectOption({ label: '__source__' });
    await play(page, root, 'intro.zerith');
    await expect.poll(() => dialogue(page)).toBe('Valid named locale');
    expect(await page.evaluate(async root => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/scenes/intro.zerith`), root)).toBe(source);
    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const dialog = page.getByRole('dialog', { name: 'Export Game' });
    await dialog.getByLabel('Export for').selectOption('generic-web');
    await dialog.getByText('Advanced', { exact: true }).click();
    await dialog.getByLabel('Base URL').fill('/localized/');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const exported = unzipSync(await readFile(await (await downloading).path()));
    expect(Buffer.from(exported['scenes/intro.zerith']).toString('utf8')).toBe(source);
    expect(JSON.parse(Buffer.from(exported['macros.json']).toString('utf8')).conversation).toEqual(macro);
    const runtime = await page.context().newPage();
    const missing = [];
    runtime.on('pageerror', error => errors.push(error.message));
    try {
        await runtime.route('**/localized/**', route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.slice('/localized/'.length)) || 'index.html';
            const body = exported[name];
            if (!body) { missing.push(name); return route.fulfill({ status: 404 }); }
            const contentType = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.html') ? 'text/html' : name.endsWith('.png') ? 'image/png' : 'application/json';
            return route.fulfill({ body: Buffer.from(body), contentType });
        });
        await runtime.goto('http://127.0.0.1:1422/localized/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click();
        await expect(runtime.getByRole('status').filter({ hasText: 'Scène française' })).toHaveCount(1);
        await runtime.keyboard.press('Space');
        await expect(runtime.getByRole('status').filter({ hasText: 'Macro française' })).toHaveCount(1);
        expect(missing).toEqual([]);
    } finally { await runtime.close(); }
    expect(errors).toEqual([]);
});
