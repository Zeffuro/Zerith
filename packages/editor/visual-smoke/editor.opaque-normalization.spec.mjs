import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

test('preserves command-shaped plugin data while editing, saving and reopening a neighboring JSON dialogue', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    const plugin = {
        body: [{ step: 0, type: 'for' }],
        onFalse: [{ type: 'while' }],
        onTrue: [{ then: [{ duration: 5, type: 'wait' }], type: 'if' }],
        type: 'plugin.payload',
    };
    const script = [plugin, { instant: true, lineId: 'neighbor', speaker: '', text: 'Original neighbor', type: 'dialogue' }];
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { intro: '/scenes/intro.json' }, startScene: 'intro' }));
    files['scenes/intro.json'] = Buffer.from(JSON.stringify(script)).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    const open = () => page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.json`, 'intro.json', { forceView: 'timeline' }), root);
    await open();
    await dock(page, 'editor');
    await page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Editor' }).getByRole('button', { name: 'Maximize tabset', exact: true }).click();
    await page.locator('[data-node-path="1"]').click({ position: { x: 10, y: 10 } });
    await page.getByRole('button', { name: 'Restore tabset', exact: true }).click();
    await dock(page, 'inspector');
    await page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Inspector' }).getByRole('button', { name: 'Maximize tabset', exact: true }).click();
    await page.locator('textarea').fill('Edited neighbor');
    const dirty = () => page.evaluate(async root => (await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().dirtyFiles.has(`${root}/scenes/intro.json`), root);
    await expect.poll(dirty).toBe(true);
    await page.keyboard.press('Control+s');
    await expect.poll(dirty).toBe(false);
    const saved = () => page.evaluate(async root => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/scenes/intro.json`), root);
    await expect.poll(async () => JSON.parse(await saved())[1].text).toBe('Edited neighbor');
    expect(JSON.parse(await saved())[0]).toEqual(plugin);
    await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
    await openFixture(page, root);
    await open();
    expect(await page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().rootScript[0])).toEqual(plugin);
    expect(JSON.parse(await saved())[1].text).toBe('Edited neighbor');
    expect(errors).toEqual([]);
});

test('retains builtin and envelope metadata through visual save, reopen and normal ZIP subpath playback', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    const scene = JSON.parse('{"commands":[{"type":"dialogue","speaker":"","text":"Known original","lineId":"known","instant":true,"__proto__":{"kept":"command"},"opaque":{"type":"for","step":0}},{"type":"choice","options":[{"label":"Continue","labelId":"continue","__proto__":{"kept":"option"},"commands":[{"type":"dialogue","speaker":"","text":"Branch line","lineId":"branch","instant":true,"future":{"kept":true}}]}]}],"__proto__":{"kept":"envelope"},"graph":{"__proto__":{"kept":"graph"}}}');
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { ...config.accessibility, captions: true, reducedMotion: true }, audio: { ...config.audio, muted: true, defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { intro: '/scenes/intro.json' }, startScene: 'intro', localization: { locales: {} } }));
    files['scenes/intro.json'] = Buffer.from(JSON.stringify(scene)).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    const open = () => page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.json`, 'intro.json', { forceView: 'timeline' }), root);
    await open();
    await dock(page, 'editor');
    await page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Editor' }).getByRole('button', { name: 'Maximize tabset', exact: true }).click();
    await page.locator('[data-node-path="0"]').click({ position: { x: 10, y: 10 } });
    await page.getByRole('button', { name: 'Restore tabset', exact: true }).click();
    await dock(page, 'inspector');
    await page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Inspector' }).getByRole('button', { name: 'Maximize tabset', exact: true }).click();
    await page.locator('textarea').fill('Known edited');
    const dirty = () => page.evaluate(async root => (await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().dirtyFiles.has(`${root}/scenes/intro.json`), root);
    await expect.poll(dirty).toBe(true);
    await page.keyboard.press('Control+s');
    await expect.poll(dirty).toBe(false);
    const saved = () => page.evaluate(async root => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/scenes/intro.json`), root);
    await expect.poll(async () => JSON.parse(await saved()).commands[0].text).toBe('Known edited');
    const accepted = JSON.parse(await saved());
    for (const [actual, expected] of [[accepted, scene], [accepted.graph, scene.graph], [accepted.commands[0], scene.commands[0]], [accepted.commands[1].options[0], scene.commands[1].options[0]]]) {
        expect(Object.hasOwn(actual, '__proto__')).toBe(true);
        expect(actual.__proto__).toEqual(expected.__proto__);
    }
    expect(accepted.commands[0].opaque).toEqual({ type: 'for', step: 0 });
    expect(accepted.commands[1].options[0].commands[0].future).toEqual({ kept: true });
    await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
    await openFixture(page, root);
    await open();
    const projection = JSON.parse(await page.evaluate(async () => JSON.stringify((await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().rootScript)));
    expect(Object.hasOwn(projection[0], '__proto__')).toBe(true);
    expect(projection[0].opaque).toEqual({ type: 'for', step: 0 });
    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const dialog = page.getByRole('dialog', { name: 'Export Game' });
    await dialog.getByLabel('Export for').selectOption('generic-web');
    await dialog.getByText('Advanced', { exact: true }).click();
    await dialog.getByLabel('Base URL').fill('/metadata/');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const exported = unzipSync(await readFile(await (await downloading).path()));
    expect(JSON.parse(Buffer.from(exported['scenes/intro.json']).toString('utf8'))).toEqual(accepted);
    const runtime = await page.context().newPage();
    const missing = [];
    runtime.on('pageerror', error => errors.push(error.message));
    try {
        await runtime.route('**/metadata/**', route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.slice('/metadata/'.length)) || 'index.html';
            const body = exported[name];
            if (!body) { missing.push(name); return route.fulfill({ status: 404 }); }
            const contentType = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.html') ? 'text/html' : name.endsWith('.png') ? 'image/png' : 'application/json';
            return route.fulfill({ body: Buffer.from(body), contentType });
        });
        await runtime.goto('http://127.0.0.1:1422/metadata/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click();
        await expect(runtime.getByRole('status').filter({ hasText: 'Known edited' })).toHaveCount(1);
        await runtime.keyboard.press('s');
        const shell = runtime.locator('.zerith-player-shell');
        await shell.getByRole('button', { name: 'Slot 1', exact: false }).click();
        await expect(shell.getByRole('status')).toHaveText('Saved to slot 1.');
        await shell.getByRole('button', { name: 'Back', exact: true }).click();
        await shell.getByRole('button', { name: 'Resume', exact: true }).click();
        await runtime.keyboard.press('l');
        await shell.getByRole('button', { name: 'Slot 1', exact: false }).click();
        await shell.getByRole('button', { name: 'Confirm', exact: true }).click();
        await expect(shell).toBeHidden();
        await expect(runtime.getByRole('status').filter({ hasText: 'Known edited' })).toHaveCount(1);
        expect(missing).toEqual([]);
    } finally { await runtime.close(); }
    expect(errors).toEqual([]);
});
