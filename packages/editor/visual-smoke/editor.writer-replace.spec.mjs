import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const option = String.raw`{ "label":"Raw", "id":"raw.option", "labelId":"raw.label", "commands":[{"type":"dialogue","speaker":"","text":"Raw body","lineId":"raw.body","instant":true}], "opaque":{"keep":[1,  2],"escaped":"\u0041"} }`;
const raw = `  # Raw direction 🐈\r\n  - option ${option}\r\n`;
const other = '  - "Other" [id="other",labelId="other.label"]:\r\n';
const rawSource = `scene intro\r\n: "Choose a route" [lineId="opening",instant=true]\r\nchoice [id="route"]:\r\n${raw}${other}: "Tail" [lineId="tail",instant=true]\r\n`;
const searchSource = '# needle direction 🐈\r\nscene intro\r\nnamespace story.intro\r\n:   "needle needle" [lineId="needle.identity",instant=true] # needle note\r\nchoice [id="needle.choice"]:\r\n  - "needle option" [id="needle.option",labelId="needle.label"]:\r\ncommand { "type":"wait", "duration":0, "opaque":{"keep":[1,  2],"text":"needle extra"} }\r\n';
const replacedSource = searchSource.replace('"needle needle"', '"changed changed"').replace('"needle option"', '"changed option"').replace('"needle extra"', '"changed extra"');

async function panel(page, id, name) {
    const restore = page.getByRole('button', { name: 'Restore tabset', exact: true });
    if (await restore.count()) await restore.click();
    await dock(page, id);
    await page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: name }).getByRole('button', { name: 'Maximize tabset', exact: true }).click();
}

async function openSource(page, root) {
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith', { forceView: 'json' }), root);
    await panel(page, 'editor', 'Editor');
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
}

async function prepare(page, source) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { ...config.accessibility, captions: true, reducedMotion: true, typewriterSpeedMultiplier: 0 }, audio: { ...config.audio, defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { intro: '/scenes/intro.zerith' }, startScene: 'intro' }));
    files['scenes/intro.zerith'] = Buffer.from(source).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await openSource(page, root);
    return root;
}

async function text(page) {
    return page.evaluate(async () => (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().tabs.find(tab => tab.path.endsWith('/intro.zerith'))?.textContent);
}

async function saved(page, root, expected) {
    await expect.poll(() => page.evaluate(async expected => {
        const tab = (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().tabs.find(tab => tab.path.endsWith('/intro.zerith'));
        return tab?.dirty === false && tab.savedTextContent === expected && tab.textContent === expected;
    }, expected)).toBe(true);
    expect(await page.evaluate(async root => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/scenes/intro.zerith`), root)).toBe(expected);
}

async function sourceHistory(page, key, expected) {
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.press(key);
    await expect.poll(() => text(page)).toBe(expected);
}

async function exportFiles(page, expected) {
    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const dialog = page.getByRole('dialog', { name: 'Export Game' });
    await dialog.getByLabel('Export for').selectOption('generic-web');
    await dialog.getByText('Advanced', { exact: true }).click();
    await dialog.getByLabel('Base URL').fill('/writer/');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const files = unzipSync(await readFile(await (await downloading).path()));
    expect(Buffer.from(files['scenes/intro.zerith']).toString('utf8')).toBe(expected);
    return files;
}

test.beforeEach(async ({ page }) => {
    page.__writerReplaceErrors = [];
    page.on('pageerror', error => page.__writerReplaceErrors.push(error.message));
});
test.afterEach(async ({ page }) => { expect(page.__writerReplaceErrors).toEqual([]); });

test('edits and reorders a complete raw option through the inspector, native undo, save, reopen and exported playback', async ({ page }) => {
    const root = await prepare(page, rawSource);
    await page.getByRole('button', { name: 'Timeline', exact: true }).click();
    await page.locator('[data-node-path="1"]').click({ position: { x: 10, y: 10 } });
    await panel(page, 'inspector', 'Inspector');
    await page.getByPlaceholder('Choice text shown to player').first().fill('Raw edited');
    const edited = rawSource.replace('"label":"Raw"', '"label":"Raw edited"');
    await expect.poll(() => text(page)).toBe(edited);
    await page.getByRole('button', { name: 'Move option 1 down', exact: true }).click();
    await expect.poll(() => text(page)).toBe(edited.replace(raw.replace('"label":"Raw"', '"label":"Raw edited"') + other, other + raw.replace('"label":"Raw"', '"label":"Raw edited"')));
    await panel(page, 'editor', 'Editor');
    await page.getByRole('button', { name: 'Source', exact: true }).click();
    await sourceHistory(page, 'Control+z', edited);
    await sourceHistory(page, 'Control+z', rawSource);
    await sourceHistory(page, 'Control+y', edited);
    await expect.poll(() => page.evaluate(async () => (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().activeTab()?.dirty)).toBe(true);
    await page.keyboard.press('Control+s');
    await saved(page, root, edited);
    await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
    await openFixture(page, root);
    await openSource(page, root);
    expect(await text(page)).toBe(edited);
    const files = await exportFiles(page, edited);
    const runtime = await page.context().newPage();
    const missing = [];
    runtime.on('pageerror', error => page.__writerReplaceErrors.push(error.message));
    try {
        await runtime.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
            if (url.origin !== 'http://127.0.0.1:1422') return route.fulfill({ body: '', contentType: 'text/css' });
            const name = url.pathname.startsWith('/writer/') ? decodeURIComponent(url.pathname.slice(8)) || 'index.html' : undefined;
            const data = files[name];
            if (!data) { missing.push(url.pathname); return route.fulfill({ status: 404 }); }
            const contentType = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.html') ? 'text/html' : name.endsWith('.png') ? 'image/png' : 'application/json';
            await route.fulfill({ body: Buffer.from(data), contentType });
        });
        await runtime.goto('http://127.0.0.1:1422/writer/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click();
        await expect(runtime.getByRole('status').filter({ hasText: 'Choose a route' })).toHaveCount(1);
        await runtime.keyboard.press('Space');
        await runtime.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await runtime.keyboard.press('Enter');
        await expect(runtime.getByRole('status').filter({ hasText: 'Raw body' })).toHaveCount(1);
        await runtime.keyboard.press('Space');
        await expect(runtime.getByRole('status').filter({ hasText: 'Tail' })).toHaveCount(1);
        expect(missing).toEqual([]);
    } finally { await runtime.close(); }
});

test('replaces mapped writer strings through reviewed global Replace with exact comments, identities, native history and export', async ({ page }) => {
    const root = await prepare(page, searchSource);
    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openGlobalSearchPopup('replace'));
    await page.getByPlaceholder('Search scenes, macros, characters, items...').fill('needle');
    await page.getByPlaceholder('Replace text...').fill('changed');
    await page.getByRole('button', { name: 'Replace All', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Confirm Replace All' });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Replace All', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Replaced content in 1 file(s).' })).toBeVisible();
    await page.keyboard.press('Escape');
    await saved(page, root, replacedSource);
    await sourceHistory(page, 'Control+z', searchSource);
    await expect.poll(() => page.evaluate(async () => (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().activeTab()?.dirty)).toBe(true);
    await sourceHistory(page, 'Control+y', replacedSource);
    await saved(page, root, replacedSource);
    await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
    await openFixture(page, root);
    await openSource(page, root);
    expect(await text(page)).toBe(replacedSource);
    await exportFiles(page, replacedSource);
});

test('clears stale Timeline selection before Delete after a source insertion shifts command paths', async ({ page }) => {
    const original = 'scene intro\r\n: "Original" [lineId="original"]\r\n';
    await prepare(page, original);
    let current = original;
    for (let iteration = 0; iteration < 4; iteration++) {
        await page.getByRole('button', { name: 'Timeline', exact: true }).click();
        await page.locator('[data-node-path="0"]').click({ position: { x: 10, y: 10 } });
        await page.getByRole('button', { name: 'Source', exact: true }).click();
        await page.locator('.monaco-editor').first().click();
        await page.keyboard.press('Control+a');
        const inserted = current.replace('scene intro\r\n', `scene intro\r\n: "Inserted ${iteration}" [lineId="inserted.${iteration}"]\r\n`);
        await page.keyboard.insertText(inserted);
        try { await expect.poll(() => text(page)).toBe(inserted); }
        catch (error) {
            console.log('source-mount-state', await page.evaluate(async () => {
                const resource = performance.getEntriesByType('resource').find(entry => /\/monaco-editor\.js(?:\?|$)/u.test(entry.name));
                const api = await import(resource.name);
                const { useWorkbenchStore } = await import('/src/store/useWorkbenchStore.ts');
                const tab = useWorkbenchStore.getState().activeTab();
                const history = (await import('/src/services/sceneDocuments/history.ts')).sceneDocumentHistoryFor(tab.path);
                return { models: api.editor.getModels().map(model => ({ uri: model.uri.toString(), text: model.getValue(), version: model.getVersionId() })), editors: api.editor.getEditors().map(editor => ({ focus: editor.hasTextFocus(), selection: editor.getSelection() })), tab, history };
            }));
            throw error;
        }
        await page.getByRole('button', { name: 'Timeline', exact: true }).click();
        await expect.poll(() => page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().selectedNodePaths)).toEqual([]);
        await page.keyboard.press('Delete');
        expect(await text(page)).toBe(inserted);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().pendingDeleteRequest)).toBeUndefined();
        current = inserted;
    }
});
