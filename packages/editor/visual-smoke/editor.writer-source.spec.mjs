import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const source = '# Keep source direction 🐈\r\nscene intro\r\nnamespace source.intro\r\n:   "Opening"   [lineId="source.open"] # keep this comment\r\n: "Second" [lineId="source.second"]\r\njump legacy\r\n';

async function project(page, extraFiles = {}) {
    const files = await readFixture('classic-vn-starter');
    Object.assign(files, extraFiles);
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { ...config.accessibility, captions: true }, audio: { ...config.audio, defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { intro: '/scenes/intro.zerith', legacy: '/scenes/legacy.json' }, startScene: 'intro' }));
    files['scenes/intro.zerith'] = Buffer.from(source).toString('base64');
    files['scenes/legacy.json'] = Buffer.from('[{"type":"dialogue","speaker":"","text":"Legacy scene","lineId":"legacy.end"}]').toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await openSource(page, root);
    return root;
}

async function openSource(page, root) {
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith', { forceView: 'json' }), root);
    await dock(page, 'editor');
    await expect(page.getByText('Source: intro.zerith', { exact: true })).toBeVisible();
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
}

async function bytes(page, root, file = 'intro.zerith') {
    return page.evaluate(async ({ root, file }) => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/scenes/${file}`), { file, root });
}

async function expectSavedSource(page, root, text) {
    await expect.poll(() => page.evaluate(async ({ root, text }) => {
        const tab = (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().tabs.find(tab => tab.path === `${root}/scenes/intro.zerith`);
        return tab?.dirty === false && tab.savedTextContent === text && tab.textContent === text;
    }, { root, text })).toBe(true);
    expect(await bytes(page, root)).toBe(text);
}

async function currentText(page) {
    return page.evaluate(async () => (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().tabs.find(tab => tab.path.endsWith('/intro.zerith'))?.textContent);
}

async function typeSource(page, text) {
    const input = page.locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea:not([readonly])').first();
    await expect(input).toBeAttached();
    await input.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText(text);
    await expect.poll(() => currentText(page)).toBe(text);
}

async function sourceMonaco(page, operation, argument) {
    return page.evaluate(async ({ operation, argument }) => {
        const resource = performance.getEntriesByType('resource').find(entry => /\/monaco-editor\.js(?:\?|$)/u.test(entry.name));
        const monaco = await import(resource.name);
        const editor = monaco.editor.getEditors().find(editor => editor.getModel()?.uri.scheme === 'zerith-source');
        const model = editor?.getModel();
        if (!model) throw new Error('Source Monaco model is missing.');
        if (operation === 'cursor') { editor.setPosition(model.getPositionAt(argument)); return; }
        if (operation === 'value') return model.getValue();
        return { language: model.getLanguageId(), markers: monaco.editor.getModelMarkers({ owner: 'zerith-scene-source', resource: model.uri }).map(marker => ({ line: marker.startLineNumber, message: marker.message })),
            selectionStart: model.getOffsetAt(editor.getSelection().getStartPosition()) };
    }, { argument, operation });
}

test.describe('writer source documents', () => {
    test.beforeEach(async ({ page }) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.__writerErrors = errors;
        await setup(page);
    });
    test.afterEach(async ({ page }) => { expect(page.__writerErrors).toEqual([]); });

    test('hides the Writer during the Timeline handoff and disposes it after rows mount', async ({ page }) => {
        const root = await project(page);
        const writer = page.locator('[data-writer-ready]');
        await expect(writer).toBeVisible();
        await page.evaluate(() => {
            const source = document.querySelector('[data-writer-ready]');
            const observer = new MutationObserver(() => {
                if (!document.querySelector('[aria-label="Command Timeline"] [data-node-path]')) return;
                document.documentElement.dataset.writerHandoff = JSON.stringify([source.isConnected, source.hidden, source.inert]);
                observer.disconnect();
            });
            observer.observe(document.body, { childList: true, subtree: true });
        });
        await page.getByRole('button', { exact: true, name: 'Timeline' }).click();
        await expect(page.locator('html')).toHaveAttribute('data-writer-handoff', '[true,true,true]');
        await expect(writer).toHaveCount(0);
        await openSource(page, root);
        await expect(writer).toBeVisible();
        expect(await currentText(page)).toBe(source);

        await page.evaluate(async () => {
            const resource = performance.getEntriesByType('resource').find(entry => /\/monaco-editor\.js(?:\?|$)/u.test(entry.name));
            const monaco = await import(resource.name);
            const oldModel = monaco.editor.getEditors().find(editor => editor.getModel()?.uri.scheme === 'zerith-source').getModel();
            const observer = new MutationObserver(() => {
                if (!document.querySelector('[data-writer-ready][hidden][inert]')) return;
                observer.disconnect();
                oldModel.setValue('scene hidden\n: "Late input"\n');
                const sourceButton = [...document.querySelectorAll('button')].find(button => button.textContent === 'Source');
                sourceButton.click();
            });
            observer.observe(document.body, { attributes: true, attributeFilter: ['hidden'], subtree: true });
        });
        await page.getByRole('button', { exact: true, name: 'Timeline' }).click();
        await expect(writer).toBeVisible();
        expect(await currentText(page)).toBe(source);
        expect(await sourceMonaco(page, 'value')).toBe(source);
    });

    test('edits toggle and option structure through inspectors with exact source undo and reopen', async ({ page }) => {
        const root = await project(page);
        const authored = '# Keep direction 🐈\r\nscene intro\r\nset flag   toggle # keep assignment\r\nchoice [id="route"]:\r\n  # first note\r\n  - "First" [id="first", labelId="first.label"]:\r\n    : "First body" [lineId="first.body"]\r\n  # second note\r\n  - "Second" [id="second", labelId="second.label"]:\r\n    : "Second body" [lineId="second.body"]\r\n';
        await typeSource(page, authored);
        const toolbar = page.getByRole('button', { name: 'Source', exact: true }).locator('..');
        await toolbar.getByRole('button', { name: 'Timeline', exact: true }).click();
        await page.locator('[data-node-path="0"]').click({ position: { x: 10, y: 10 } });
        await dock(page, 'inspector');
        await page.getByLabel('Assignment operator').selectOption('set');
        await expect(page.getByLabel('Assignment value')).toHaveValue('');
        await expect(page.getByRole('button', { name: 'Apply assignment' })).toBeDisabled();
        expect(await currentText(page)).toBe(authored);
        await page.getByLabel('Assignment value').fill('7');
        await page.getByRole('button', { name: 'Apply assignment' }).click();
        await expect.poll(() => currentText(page)).toBe(authored.replace('toggle', '= 7'));
        await page.getByLabel('Assignment operator').selectOption('toggle');
        await expect.poll(() => currentText(page)).toBe(authored);
        await dock(page, 'editor');
        await page.locator('[data-node-path="1"]').click({ position: { x: 10, y: 10 } });
        await dock(page, 'inspector');
        const options = () => page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().rootScript[1].options);
        await page.getByRole('button', { name: 'Add Option', exact: true }).click();
        await expect.poll(async () => (await options()).length).toBe(3);
        const inserted = (await options())[2];
        expect(inserted.id).toBeTruthy();
        expect(inserted.labelId).toBeTruthy();
        await page.getByRole('button', { name: 'Move option 3 up', exact: true }).click();
        await expect.poll(async () => (await options()).map(option => option.label)).toEqual(['First', 'Option 3', 'Second']);
        expect((await options())[1].id).toBe(inserted.id);
        await page.getByTitle('Remove option', { exact: true }).nth(1).click();
        await expect.poll(() => currentText(page)).toBe(authored);
        await page.getByTitle('Remove option', { exact: true }).nth(1).click();
        const oneOption = await currentText(page);
        await page.getByTitle('Remove option', { exact: true }).click();
        expect(await currentText(page)).toBe(oneOption);
        await expect.poll(() => page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().lastOperationStatus?.message)).toContain('requires at least one option');
        await page.evaluate(async () => (await import('/src/store/actions/globalShortcutActions.ts')).executeGlobalShortcutAction('undo'));
        await expect.poll(() => currentText(page)).toBe(authored);
        await dock(page, 'editor');
        await page.getByRole('button', { name: 'Source', exact: true }).click();
        await page.locator('.monaco-editor').first().click();
        await page.keyboard.press('Control+s');
        await expectSavedSource(page, root, authored);
        await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
        await openFixture(page, root);
        await openSource(page, root);
        expect(await currentText(page)).toBe(authored);
    });

    test('highlights source, navigates exact mapped commands and clears repaired diagnostics after reopening', async ({ page }) => {
        const root = await project(page);
        await expect.poll(async () => (await sourceMonaco(page)).language).toBe('zerith-scene');
        await page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().setSelectedNodePath([1]));
        await expect.poll(async () => (await sourceMonaco(page)).selectionStart).toBe(source.indexOf(': "Second"'));
        expect(await page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().selectedNodePath)).toEqual([1]);
        await sourceMonaco(page, 'cursor', source.indexOf('Opening'));
        await expect.poll(() => page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().selectedNodePath)).toEqual([0]);
        await typeSource(page, '# 🐈\r\n: "Unclosed');
        await expect.poll(async () => (await sourceMonaco(page)).markers.map(marker => marker.line)).toContain(2);
        await typeSource(page, source);
        await expect.poll(async () => (await sourceMonaco(page)).markers).toEqual([]);
        await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
        await openFixture(page, root);
        await openSource(page, root);
        await sourceMonaco(page, 'cursor', source.indexOf('Second'));
        await expect.poll(() => page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().selectedNodePath)).toEqual([1]);
    });

    test('retains exact chapter text during actual Monaco typing at two thousand lines', async ({ page }, testInfo) => {
        test.setTimeout(60_000);
        await project(page);
        const chapter = `scene intro\r\n${Array.from({ length: 2000 }, (_, index) => `: "Line ${index} 🐈" [lineId="chapter.${index}"]`).join('\r\n')}\r\n# `;
        const input = page.locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea:not([readonly])').first();
        await input.focus();
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.evaluate(text => navigator.clipboard.writeText(text), chapter);
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Control+v');
        await expect.poll(async () => (await currentText(page)) === chapter).toBe(true);
        await page.keyboard.press('Control+End');
        const start = Date.now();
        await page.keyboard.type('Measured typing');
        await expect.poll(async () => (await currentText(page)) === `${chapter}Measured typing`).toBe(true);
        const milliseconds = Date.now() - start;
        await testInfo.attach('chapter-typing.json', { body: JSON.stringify({ characters: 15, commands: 2000, milliseconds, scope: 'Monaco browser keyboard events through exact editor draft publication; no disk save' }), contentType: 'application/json' });
        await expect.poll(() => page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().rootScript.length)).toBe(2000);
    });

    test('keeps source bytes through visual scalar/duplicate edits, exact undo, save and reopen', async ({ page }) => {
        const root = await project(page);
        const legacy = await bytes(page, root, 'legacy.json');
        expect(await bytes(page, root)).toBe(source);
        const toolbar = page.getByRole('button', { name: 'Source', exact: true }).locator('..');
        await toolbar.getByRole('button', { name: 'Timeline', exact: true }).click();
        await page.locator('[data-node-path="0"]').click({ position: { x: 10, y: 10 } });
        await dock(page, 'inspector');
        const dialogue = page.locator('textarea:not(.inputarea)').first();
        await expect(dialogue).toBeVisible();
        await dialogue.fill('Edited 🐈');
        const edited = source.replace('"Opening"', '"Edited 🐈"');
        await expect.poll(() => currentText(page)).toBe(edited);
        await dock(page, 'editor');
        await page.locator('[data-node-path="0"]').click({ button: 'right', position: { x: 10, y: 10 } });
        await page.getByText('Duplicate', { exact: true }).click();
        await expect.poll(() => page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().rootScript.length)).toBe(4);
        await page.evaluate(async () => (await import('/src/store/actions/globalShortcutActions.ts')).executeGlobalShortcutAction('undo'));
        await expect.poll(() => currentText(page)).toBe(edited);
        await page.getByRole('button', { name: 'Source', exact: true }).click();
        await expect(page.getByText('Source: intro.zerith', { exact: true })).toBeVisible();
        await page.locator('.monaco-editor').first().click();
        await page.keyboard.press('Control+s');
        await expectSavedSource(page, root, edited);
        expect(await bytes(page, root, 'legacy.json')).toBe(legacy);
        await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
        await openFixture(page, root);
        await openSource(page, root);
        expect(await currentText(page)).toBe(edited);
    });

    test('saves invalid raw source while keeping visual editing and preview unavailable', async ({ page }) => {
        const root = await project(page);
        const invalid = '# Keep invalid source\r\n: "Unclosed';
        await typeSource(page, invalid);
        await expect(page.getByRole('tabpanel', { name: 'Editor', exact: true }).getByRole('alert').filter({ hasText: 'intro.zerith:2:' })).toBeVisible();
        expect(await page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().rootScript)).toEqual([]);
        await page.keyboard.press('Control+s');
        await expectSavedSource(page, root, invalid);
        await dock(page, 'preview');
        await expect(page.getByRole('alert').filter({ hasText: 'Fix scene source before previewing.' })).toBeVisible();
        expect(await page.evaluate(async () => Boolean((await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine))).toBe(false);
        await dock(page, 'editor');
        await typeSource(page, source);
        await page.keyboard.press('Control+s');
        await expectSavedSource(page, root, source);
        await dock(page, 'preview');
        await expect.poll(() => page.evaluate(async () => Boolean((await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine))).toBe(true);
    });

    test('recovers an invalid writer draft as source without replacing its saved baseline', async ({ page }) => {
        const root = await project(page);
        const invalid = '# Recovered comments stay exact\r\n: "Unclosed';
        await typeSource(page, invalid);
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('zerith-recovery-v1')).drafts.some(draft => draft.files.some(file => file.path.endsWith('/intro.zerith') && file.text.includes('Recovered comments'))))).toBe(true);
        await page.reload();
        const recovery = page.getByRole('dialog', { name: 'Recover unsaved work', exact: true });
        await recovery.getByRole('button', { name: 'Open project to review', exact: true }).click();
        await recovery.getByRole('button', { name: 'Restore edits', exact: true }).click();
        await dock(page, 'editor');
        await expect(page.getByText('Source: intro.zerith', { exact: true })).toBeVisible();
        await expect.poll(() => currentText(page)).toBe(invalid);
        expect(await bytes(page, root)).toBe(source);
        expect(await page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().rootScript)).toEqual([]);
    });

    test('exports an edited writer scene through the normal ZIP flow and plays it from a subpath', async ({ page }) => {
        const voice = await readFile('games/example-game/assets/sfx/voices.wav');
        const root = await project(page, { 'assets/voice.wav': voice.toString('base64') });
        const edited = '# Preserve direction 🐈\r\nscene intro\r\nnamespace source.intro\r\nset route toggle\r\ncommand {"type":"wait","duration":0,"pluginPayload":{"commands":[{"opaque":"kept"}]}} # opaque payload\r\n: "Exported source" [lineId="source.open", instant=true, voice={"assetUrl":"/assets/voice.wav"}]\r\nchoice [id="source.route"]:\r\n  - "Continue" [id="continue",labelId="continue.label"]:\r\n    if route == true:\r\n      : "Second" [lineId="source.second",instant=true]\r\n    else:\r\n      : "Toggle failed" [lineId="source.failed",instant=true]\r\n  - "Alternate" [id="alternate",labelId="alternate.label"]:\r\n    : "Alternate" [lineId="source.alternate",instant=true]\r\njump legacy\r\n';
        await typeSource(page, edited);
        await page.keyboard.press('Control+s');
        await expectSavedSource(page, root, edited);
        await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
        const dialog = page.getByRole('dialog', { name: 'Export Game' });
        await dialog.getByLabel('Export for').selectOption('generic-web');
        await dialog.getByText('Advanced', { exact: true }).click();
        await dialog.getByLabel('Base URL').fill('/story/');
        const downloading = page.waitForEvent('download');
        await dialog.getByRole('button', { name: 'Export', exact: true }).click();
        const files = unzipSync(await readFile(await (await downloading).path()));
        expect(Buffer.from(files['scenes/intro.zerith']).toString('utf8')).toBe(edited);
        expect(Buffer.compare(Buffer.from(files['assets/voice.wav']), voice)).toBe(0);
        const runtime = await page.context().newPage();
        const errors = [];
        const missing = [];
        const voiceRequests = [];
        runtime.on('request', request => { if (new URL(request.url()).pathname === '/story/assets/voice.wav') voiceRequests.push(request.url()); });
        runtime.on('pageerror', error => errors.push(error.message));
        try {
            await runtime.route('**/*', async route => {
                const url = new URL(route.request().url());
                if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
                if (url.origin !== 'http://127.0.0.1:1422') return route.fulfill({ body: '', contentType: 'text/css' });
                const name = url.pathname.startsWith('/story/') ? decodeURIComponent(url.pathname.slice(7)) || 'index.html' : undefined;
                const data = files[name];
                if (!data) { missing.push(url.pathname); return route.fulfill({ status: 404 }); }
                const contentType = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css'
                    : name.endsWith('.html') ? 'text/html' : name.endsWith('.png') ? 'image/png' : name.endsWith('.wav') ? 'audio/wav' : 'application/json';
                await route.fulfill({ body: Buffer.from(data), contentType });
            });
            await runtime.goto('http://127.0.0.1:1422/story/');
            await runtime.getByRole('button', { name: 'New Game', exact: true }).click();
            await expect(runtime.locator('[role="status"]').filter({ hasText: 'Exported source' })).toHaveCount(1);
            await expect.poll(() => voiceRequests.length).toBeGreaterThan(0);
            await runtime.keyboard.press('Space');
            await runtime.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            await runtime.keyboard.press('Enter');
            await expect(runtime.locator('[role="status"]').filter({ hasText: 'Second' })).toHaveCount(1);
            await runtime.keyboard.press('Space');
            await expect(runtime.locator('[role="status"]').filter({ hasText: 'Legacy scene' })).toHaveCount(1);
            expect(missing).toEqual([]);
            expect(errors).toEqual([]);
        } finally { await runtime.close(); }
    });
});
