import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const source = 'scene intro\r\n: "Opening" [lineId="opening"]\r\n# ';

async function prepare(page) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { ...config.accessibility, reducedMotion: true, typewriterSpeedMultiplier: 0 }, audio: { ...config.audio, defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { intro: '/scenes/intro.zerith' }, startScene: 'intro' }));
    files['scenes/intro.zerith'] = Buffer.from(source).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith', { forceView: 'json' }), root);
    await dock(page, 'story_map');
    await dock(page, 'editor');
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
    await expect.poll(() => page.evaluate(async () => Boolean((await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine))).toBe(true);
    return page.locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea:not([readonly])').first();
}

async function text(page) {
    return page.evaluate(async () => (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().activeTab()?.textContent);
}

async function settled(page) {
    await expect.poll(() => page.evaluate(async () => {
        const project = (await import('/src/store/storeBootstrap.ts')).useProjectStore.getState();
        return Object.values(project.sceneDocuments).every(record => record.status === 'settled');
    })).toBe(true);
}

async function monacoEditor(page, operation) {
    return page.evaluate(async operation => {
        const resource = performance.getEntriesByType('resource').find(entry => /\/monaco-editor\.js(?:\?|$)/u.test(entry.name));
        const monaco = await import(resource.name);
        const editor = monaco.editor.getEditors().find(editor => editor.getModel()?.uri.scheme === 'zerith-source');
        if (!editor) throw Error('Source editor missing');
        if (operation === 'end') { editor.setPosition(editor.getModel().getPositionAt(editor.getModel().getValueLength())); editor.focus(); }
        if (operation === 'native undo') editor.trigger('contextmenu', 'default:undo', {});
        if (operation === 'native redo') editor.trigger('palette', 'default:redo', {});
        if (operation === 'model undo') await editor.getModel().undo();
        if (operation === 'model redo') await editor.getModel().redo();
        if (operation === 'action undo') await editor.getAction('undo').run();
        if (operation === 'action redo') await editor.getAction('redo').run();
        return editor.getModel().getValue();
    }, operation);
}

test.describe('writer draft scheduling and preview ownership', () => {
    test('keeps the comment-only engine mounted and groups actual Monaco word, paste, navigation and IME edits', async ({ page }) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const input = await prepare(page);
        await page.evaluate(async () => { globalThis.__draftEngine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine; });
        await input.focus();
        await page.keyboard.press('Control+End');
        await page.keyboard.type('word');
        await expect.poll(() => text(page)).toBe(source + 'word');
        await page.keyboard.press('Control+z');
        await expect.poll(() => text(page)).toBe(source);
        await page.keyboard.type('word');
        for (const route of ['native', 'model', 'action']) {
            await monacoEditor(page, `${route} undo`);
            await expect.poll(() => text(page)).toBe(source);
            await monacoEditor(page, `${route} redo`);
            await expect.poll(() => text(page)).toBe(source + 'word');
        }
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.evaluate(() => navigator.clipboard.writeText('P'));
        await page.keyboard.press('Control+v');
        await expect.poll(() => text(page)).toBe(source + 'wordP');
        await page.keyboard.press('Control+z');
        await expect.poll(() => text(page)).toBe(source + 'word');
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.type('X');
        await page.keyboard.press('Control+z');
        await expect.poll(() => text(page)).toBe(source + 'word');
        await monacoEditor(page, 'end');
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.imeSetComposition', { selectionEnd: 1, selectionStart: 1, text: 'に' });
        await cdp.send('Input.imeSetComposition', { selectionEnd: 2, selectionStart: 2, text: '日本' });
        await cdp.send('Input.insertText', { text: '日本語' });
        await expect.poll(() => text(page)).toBe(source + 'word日本語');
        await page.keyboard.press('Control+z');
        await expect.poll(() => text(page)).toBe(source + 'word');
        await settled(page);
        expect(await page.evaluate(async () => (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine === globalThis.__draftEngine)).toBe(true);
        expect(await page.evaluate(async () => (await import('/src/services/previewSourceGate.ts')).getPreviewSourceGate().blocked)).toBe(true);
        await page.evaluate(async () => {
            const { preparePreviewExecution } = await import('/src/services/previewSourceGate.ts');
            const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
            if (preparePreviewExecution(engine, 'explicit browser resume', true)) engine.resume();
        });
        expect(await page.evaluate(async () => (await import('/src/services/previewSourceGate.ts')).getPreviewSourceGate().blocked)).toBe(false);
        expect(errors).toEqual([]);
    });

    test('measures two-thousand-command actual typing with recovery, Story Map and preview mounted', async ({ page }, testInfo) => {
        test.setTimeout(60_000);
        const input = await prepare(page);
        const chapter = `scene intro\r\n${Array.from({ length: 2000 }, (_, index) => `: "Line ${index} 🐈" [lineId="chapter.${index}"]`).join('\r\n')}\r\n# `;
        await input.focus();
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.evaluate(value => navigator.clipboard.writeText(value), chapter);
        await page.evaluate(async () => {
            const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
            globalThis.__chapterPreviousEngine = useEngineBridgeStore.getState().engine;
            globalThis.__chapterReloads = 0;
            useEngineBridgeStore.subscribe((current, previous) => { if (current.engine && current.engine !== previous.engine) globalThis.__chapterReloads++; });
        });
        await page.keyboard.press('Control+a');
        await page.keyboard.press('Control+v');
        await expect.poll(() => text(page)).toBe(chapter);
        await settled(page);
        await expect.poll(() => page.evaluate(async () => (await import('/src/store/storeBootstrap.ts')).useScriptStore.getState().rootScript.length)).toBe(2000);
        await expect.poll(() => page.evaluate(async () => {
            const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
            return Boolean(engine && engine !== globalThis.__chapterPreviousEngine);
        })).toBe(true);
        await page.evaluate(async () => {
            const { useProjectStore, useScriptStore } = await import('/src/store/storeBootstrap.ts');
            const { useWorkbenchStore } = await import('/src/store/useWorkbenchStore.ts');
            const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
            const metrics = globalThis.__draftMetrics = { diagnosticsMilliseconds: [], inputPaints: [], paints: [], pending: 0, projections: 0, serializationMilliseconds: 0, serializations: 0, settlements: 0, storageMilliseconds: 0, storageWrites: 0 };
            globalThis.__draftEngine = useEngineBridgeStore.getState().engine;
            const load = useScriptStore.getState().loadProjection;
            useScriptStore.setState({ loadProjection: (...args) => { metrics.projections++; return load(...args); } });
            const original = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                const start = performance.now();
                const result = original.call(this, key, value);
                if (key === 'zerith-recovery-v1') { metrics.storageWrites++; metrics.storageMilliseconds += performance.now() - start; }
                return result;
            };
            const stringify = JSON.stringify;
            JSON.stringify = function (value, ...args) {
                const start = performance.now();
                const result = stringify.call(this, value, ...args);
                if (value?.version === 1 && Array.isArray(value.drafts)) { metrics.serializations++; metrics.serializationMilliseconds += performance.now() - start; }
                return result;
            };
            document.addEventListener('keydown', event => {
                if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
                const start = performance.now();
                requestAnimationFrame(() => requestAnimationFrame(() => metrics.inputPaints.push(performance.now() - start)));
            }, true);
            let previous;
            let lastPending = 0;
            useProjectStore.subscribe(state => {
                const record = Object.values(state.sceneDocuments)[0];
                if (record === previous) return;
                previous = record;
                if (record.status === 'pending') {
                    metrics.pending++;
                    const start = performance.now();
                    lastPending = start;
                    requestAnimationFrame(() => requestAnimationFrame(() => metrics.paints.push(performance.now() - start)));
                } else { metrics.settlements++; metrics.diagnosticsMilliseconds.push(performance.now() - lastPending); }
            });
            metrics.recoveryEnabled = (await import('/src/store/useSettingsStore.ts')).useSettingsStore.getState().recoveryEnabled;
            useWorkbenchStore.getState();
        });
        const mounted = { preview: await page.getByRole('tabpanel', { exact: true, name: 'Preview' }).locator('canvas').isVisible(), storyMap: await page.getByRole('tabpanel', { exact: true, name: 'Story map' }).isVisible() };
        await input.focus();
        await page.keyboard.press('Control+End');
        const start = Date.now();
        await page.keyboard.type('Measured typing');
        await expect.poll(() => text(page)).toBe(chapter + 'Measured typing');
        const rawMilliseconds = Date.now() - start;
        await settled(page);
        await expect.poll(() => page.evaluate(() => globalThis.__draftMetrics.paints.length)).toBe(15);
        const metrics = await page.evaluate(async () => ({ ...globalThis.__draftMetrics, sameEngine: (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine === globalThis.__draftEngine, semanticReloads: globalThis.__chapterReloads }));
        await testInfo.attach('draft-performance.json', { body: JSON.stringify({ ...metrics, commands: 2000, mounted, rawMilliseconds, scope: 'Exact draft publication callback to following painted frame (two rAF); browser keyboard batch; synchronous recovery storage time separately' }), contentType: 'application/json' });
        expect(metrics.pending).toBe(15);
        expect(metrics.settlements).toBeLessThanOrEqual(2);
        expect(metrics.projections).toBe(0);
        expect(metrics.sameEngine).toBe(true);
        expect(metrics.semanticReloads).toBe(1);
        expect(metrics.recoveryEnabled).toBe(true);
        expect(mounted).toEqual({ preview: true, storyMap: true });
        expect(metrics.storageWrites).toBeGreaterThan(0);
        expect(metrics.serializations).toBeGreaterThan(0);
        await page.keyboard.press('Control+z');
        await expect.poll(() => text(page)).toBe(chapter);
    });
});
