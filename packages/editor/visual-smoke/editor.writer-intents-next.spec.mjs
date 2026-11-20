import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const object = String.raw`{ "type":"dialogue", "speaker":"", "text":"Moved 🐈", "lineId":"moved", "instant":true, "opaque":{"keep":[1,  2],"escaped":"\u0041"} }`;
const original = `scene intro\r\ncommand {"type":"if","key":"never","op":"neq","value":true,"onTrue":[${object}]} # Keep owner\r\n: "Tail" [lineId="tail",instant=true]\r\n`;
const wrapped = `scene intro\r\ncommand {"type":"if","key":"never","op":"neq","value":true,"onTrue":[]} # Keep owner\r\ncommand ${object}\r\n: "Tail" [lineId="tail",instant=true]\r\n`;

async function prepare(page) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { ...config.accessibility, captions: true, reducedMotion: true, typewriterSpeedMultiplier: 0 }, audio: { ...config.audio, defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, macros: '/macros.json', scenes: { intro: '/scenes/intro.zerith', 'chapter finish': '/scenes/finish.json' }, startScene: 'intro' }));
    files['scenes/intro.zerith'] = Buffer.from(original).toString('base64');
    files['scenes/finish.json'] = Buffer.from('[{"type":"dialogue","speaker":"","text":"Finished","lineId":"finish","instant":true}]').toString('base64');
    files['macros.json'] = Buffer.from('{"greet.morning":[{"type":"wait","duration":0}]}').toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await openSource(page, root);
    return root;
}

async function openSource(page, root) {
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith', { forceView: 'json' }), root);
    await dock(page, 'editor');
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
    const maximize = page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Editor' }).getByRole('button', { name: 'Maximize tabset', exact: true });
    if (await maximize.count()) await maximize.click();
}

async function text(page) {
    return page.evaluate(async () => (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().tabs.find(tab => tab.path.endsWith('/intro.zerith'))?.textContent);
}

async function save(page, root, expected) {
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.press('Control+s');
    await expect.poll(() => page.evaluate(async expected => {
        const tab = (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().activeTab();
        return tab?.dirty === false && tab.savedTextContent === expected && tab.textContent === expected;
    }, expected)).toBe(true);
    expect(await page.evaluate(async root => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/scenes/intro.zerith`), root)).toBe(expected);
}

async function monaco(page, offset) {
    await page.evaluate(async offset => {
        const resource = performance.getEntriesByType('resource').find(entry => /\/monaco-editor\.js(?:\?|$)/u.test(entry.name));
        const api = await import(resource.name);
        const editor = api.editor.getEditors().find(editor => editor.getModel()?.uri.scheme === 'zerith-source');
        editor.setPosition(editor.getModel().getPositionAt(offset));
        editor.focus();
    }, offset);
}

async function complete(page, marked, label, expected) {
    const offset = marked.indexOf('|');
    const value = marked.replace('|', '');
    const input = page.locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea:not([readonly])').first();
    await input.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(value);
    await expect.poll(() => text(page)).toBe(value);
    await monaco(page, offset);
    await page.keyboard.press('Control+Space');
    const row = page.locator('.suggest-widget.visible .monaco-list-row').filter({ has: page.getByText(label, { exact: true }) }).first();
    await expect(row).toBeVisible();
    await row.click();
    await expect.poll(() => text(page)).toBe(expected);
    await page.keyboard.press('Escape');
}

test.beforeEach(async ({ page }) => {
    page.__writerNextErrors = [];
    page.on('pageerror', error => page.__writerNextErrors.push(error.message));
});
test.afterEach(async ({ page }) => { expect(page.__writerNextErrors).toEqual([]); });

test('drags exact raw command tokens across notation boundaries with undo, save, reopen and exported playback', async ({ page }) => {
    const root = await prepare(page);
    await page.getByRole('button', { name: 'Timeline', exact: true }).click();
    const nested = page.locator('[data-node-path="0.onTrue.0"]');
    const tail = page.locator('[data-node-path="1"]');
    await expect(nested).toBeVisible();
    await nested.dragTo(tail, { targetPosition: { x: 8, y: 2 } });
    await expect.poll(() => text(page)).toBe(wrapped);
    await page.evaluate(async () => (await import('/src/store/actions/globalShortcutActions.ts')).executeGlobalShortcutAction('undo'));
    await expect.poll(() => text(page)).toBe(original);
    await page.evaluate(async () => (await import('/src/store/actions/globalShortcutActions.ts')).executeGlobalShortcutAction('redo'));
    await expect.poll(() => text(page)).toBe(wrapped);
    await page.getByRole('button', { name: 'Source', exact: true }).click();
    await save(page, root, wrapped);
    await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
    await openFixture(page, root);
    await openSource(page, root);
    expect(await text(page)).toBe(wrapped);
    await page.getByRole('button', { name: 'Timeline', exact: true }).click();
    const destination = page.locator('[data-node-path="0"]').locator('..').locator(':scope > div').nth(2);
    await page.locator('[data-node-path="1"]').dragTo(destination, { targetPosition: { x: 8, y: 2 } });
    await expect.poll(() => text(page)).toBe(original);
    await page.getByRole('button', { name: 'Source', exact: true }).click();
    await save(page, root, original);
    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const dialog = page.getByRole('dialog', { name: 'Export Game' });
    await dialog.getByLabel('Export for').selectOption('generic-web');
    await dialog.getByText('Advanced', { exact: true }).click();
    await dialog.getByLabel('Base URL').fill('/moves/');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const files = unzipSync(await readFile(await (await downloading).path()));
    expect(Buffer.from(files['scenes/intro.zerith']).toString('utf8')).toBe(original);
    const runtime = await page.context().newPage();
    const missing = [];
    runtime.on('pageerror', error => page.__writerNextErrors.push(error.message));
    try {
        await runtime.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
            if (url.origin !== 'http://127.0.0.1:1422') return route.fulfill({ body: '', contentType: 'text/css' });
            const name = url.pathname.startsWith('/moves/') ? decodeURIComponent(url.pathname.slice(7)) || 'index.html' : undefined;
            const data = files[name];
            if (!data) { missing.push(url.pathname); return route.fulfill({ status: 404 }); }
            const contentType = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.html') ? 'text/html' : name.endsWith('.png') ? 'image/png' : 'application/json';
            await route.fulfill({ body: Buffer.from(data), contentType });
        });
        await runtime.goto('http://127.0.0.1:1422/moves/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click();
        await expect(runtime.getByRole('status').filter({ hasText: 'Moved 🐈' })).toHaveCount(1);
        await runtime.keyboard.press('Space');
        await expect(runtime.getByRole('status').filter({ hasText: 'Tail' })).toHaveCount(1);
        expect(missing).toEqual([]);
    } finally { await runtime.close(); }
});

test('accepts project references and header attributes from the actual Monaco completion widget', async ({ page }) => {
    await prepare(page);
    await complete(page, 'scene intro\r\nar|old: "Line"\r\n', 'aria', 'scene intro\r\naria: "Line"\r\n');
    await complete(page, 'scene intro\r\njump "chap|ter.old"\r\n', 'chapter finish', 'scene intro\r\njump "chapter finish"\r\n');
    await complete(page, 'scene intro\r\ncall gr|eeting.old\r\n', 'greet.morning', 'scene intro\r\ncall greet.morning\r\n');
    await complete(page, 'scene intro\r\n: "Line" [vo|]\r\n', 'voice', 'scene intro\r\n: "Line" [voice=]\r\n');
    await complete(page, 'scene intro\r\n: "Line" [li|neId="keep"]\r\n', 'lineId', 'scene intro\r\n: "Line" [lineId="keep"]\r\n');
});
