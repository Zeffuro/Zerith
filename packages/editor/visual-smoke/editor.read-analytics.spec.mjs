import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const line = (lineId, text) => ({ instant: true, lineId, speaker: '', text, type: 'dialogue' });
const source = 'scene intro\ncall inner\n: "Scene tail" [lineId="tail",instant=true]\n';
const legacyKey = 'zerith_read_progress:analytics-shared-id';

async function fixture(page, readAnalytics) {
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, audio: { ...config.audio, defaultBlipUrl: null, muted: true } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, id: 'analytics-shared-id', scenes: { intro: '/scenes/intro.zerith', preview: [line('shared', 'Real authored preview')] }, startScene: 'intro', macros: '/macros.json', ...(readAnalytics === undefined ? {} : { readAnalytics }) }));
    files['scenes/intro.zerith'] = Buffer.from(source).toString('base64');
    files['macros.json'] = Buffer.from(JSON.stringify({ inner: [line('shared', 'Inside macro'), line('duplicate', 'First duplicate'), line('duplicate', 'Second duplicate')], other: [line('shared', 'Other macro')] })).toString('base64');
    return mountFixture(page, files);
}

async function ready(page, root) {
    await dock(page, 'preview');
    await expect.poll(() => page.evaluate(async root => {
        const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
        const status = engine && (await import('/src/services/previewReadScope.ts')).getPreviewReadStatus(engine);
        return engine?.stateManager.getPersistent('projectPath') === root && status?.enabled === true;
    }, root)).toBe(true);
    return page.evaluate(async () => {
        const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
        return (await import('/src/services/previewReadScope.ts')).getPreviewReadStatus(engine).key;
    });
}

async function panel(page) {
    await dock(page, 'runtime_monitor');
    const tabset = page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Runtime' });
    const maximize = tabset.getByRole('button', { name: 'Maximize tabset', exact: true });
    if (await maximize.isVisible()) await maximize.click();
    const region = page.getByRole('region', { name: 'Read progress analytics', exact: true });
    await expect(region).toBeVisible();
    return region;
}

test('collects genuine macro reads with separate scene identities, duplicate refusal and legacy observations', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const root = await fixture(page);
    const legacy = JSON.stringify({ version: 1, lines: [['', 'shared'], ['preview', 'shared']] });
    await page.evaluate(({ key, legacy }) => localStorage.setItem(key, legacy), { key: legacyKey, legacy });
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith'), root);
    const key = await ready(page, root);
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ version: 2, lines: [['scene', 'preview', 'shared'], ['scene', 'removed', 'old']] })), key);
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expect.poll(() => page.evaluate(async () => (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine.stateManager.system.dialogue?.text)).toBe('Inside macro');
    const region = await panel(page);
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Observed: 2 / 4 trackable IDs');
    await expect(region).toContainText('1 reused IDs');
    const table = region.getByRole('table');
    await expect(table.getByRole('row').filter({ hasText: 'scene: preview' })).toContainText('1');
    await expect(table.getByRole('row').filter({ hasText: 'macro: inner' })).toContainText('1');
    await expect(table.getByRole('row').filter({ hasText: 'macro: other' })).toContainText('0');
    await region.getByText('Unmatched and ambiguous observations', { exact: true }).click();
    await expect(region).toContainText('Unmatched authored markers: 1');
    await region.getByRole('checkbox', { name: 'Include legacy observations' }).check();
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Legacy observations: 2; unattributed: 2');
    await expect(region).toContainText('Observed: 2 / 4 trackable IDs');
    expect(await page.evaluate(key => localStorage.getItem(key), legacyKey)).toBe(legacy);
    expect(errors).toEqual([]);
});

test('invalidates results across same-id projects and refuses an invalid current writer draft', async ({ page }) => {
    await setup(page);
    const first = await fixture(page), second = await fixture(page);
    await openFixture(page, first);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith', { forceView: 'json' }), first);
    const firstKey = await ready(page, first);
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expect.poll(() => page.evaluate(async () => (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine.stateManager.system.dialogue?.text)).toBe('Inside macro');
    let region = await panel(page);
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Observed: 1 / 4 trackable IDs');
    await openFixture(page, second);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith', { forceView: 'json' }), second);
    const secondKey = await ready(page, second);
    expect(secondKey).not.toBe(firstKey);
    region = await panel(page);
    await expect(region.getByRole('table')).toHaveCount(0);
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Observed: 0 / 4 trackable IDs');
    await openFixture(page, first);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith', { forceView: 'json' }), first);
    expect(await ready(page, first)).toBe(firstKey);
    await dock(page, 'editor');
    const input = page.locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea:not([readonly])').first();
    await input.focus(); await page.keyboard.press('Control+End'); await page.keyboard.type('\n@invalid');
    await expect.poll(() => page.evaluate(async () => Object.values((await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().sceneDocuments).some(record => record.status === 'settled' && !record.result.success))).toBe(true);
    region = await panel(page);
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Source: invalid');
    await expect(region.getByRole('table')).toHaveCount(0);
});

test('shows declared ending and required-marker observations with explicit unseen, duplicate and unknown states', async ({ page }) => {
    await setup(page);
    const ref = (kind, name, lineId = 'shared') => ({ lineId, unit: { kind, name } });
    const root = await fixture(page, { routes: [
        { id: 'observed', label: 'Observed ending', ending: ref('scene', 'preview'), required: [ref('macro', 'inner')] },
        { id: 'unseen', label: 'Unseen ending', ending: ref('macro', 'other') },
        { id: 'duplicate', label: 'Ambiguous ending', ending: ref('macro', 'inner', 'duplicate') },
        { id: 'unknown', label: 'Missing ending', ending: ref('scene', 'removed') },
    ] });
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ version: 1, lines: [['macro.other', 'shared']] })), legacyKey);
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith'), root);
    const key = await ready(page, root);
    await page.evaluate(key => localStorage.setItem(key, JSON.stringify({ version: 2, lines: [['scene', 'preview', 'shared'], ['macro', 'inner', 'duplicate']] })), key);
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expect.poll(() => page.evaluate(async () => (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine.stateManager.system.dialogue?.text)).toBe('Inside macro');
    const region = await panel(page);
    await region.getByRole('checkbox', { name: 'Include legacy observations' }).check();
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    const declarations = region.getByRole('region', { name: 'Declared ending observations', exact: true });
    await expect(declarations).toContainText('Configuration: ready · 4 declarations');
    await expect(declarations).toContainText('Markers accumulate across playthroughs.');
    await expect(declarations.getByRole('article', { name: 'Observed ending', exact: true })).toContainText('Required markers: 2 / 2 · observed');
    await expect(declarations.getByRole('article', { name: 'Unseen ending', exact: true })).toContainText('Ending: not observed');
    await expect(declarations.getByRole('article', { name: 'Ambiguous ending', exact: true })).toContainText('Ending: ambiguous');
    await expect(declarations.getByRole('article', { name: 'Missing ending', exact: true })).toContainText('Ending: unknown');
    await expect(region).toContainText('Observed: 2 / 4 trackable IDs');
});

test('keeps playback and base coverage available when optional ending declarations are invalid', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const root = await fixture(page, { routes: [{ id: 'broken', label: 'Broken definition', ending: { namespace: 'legacy', lineId: 'shared' } }] });
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith'), root);
    await ready(page, root);
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expect.poll(() => page.evaluate(async () => (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine.stateManager.system.dialogue?.text)).toBe('Inside macro');
    const region = await panel(page);
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Observed: 1 / 4 trackable IDs');
    const declarations = region.getByRole('region', { name: 'Declared ending observations', exact: true });
    await expect(declarations).toContainText('Configuration: invalid');
    await expect(declarations.getByRole('article')).toHaveCount(0);
    expect(errors).toEqual([]);
});


test('refuses an unapplied raw manifest draft while the saved file remains unchanged', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const root = await fixture(page);
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith'), root);
    await ready(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/game.json`, 'game.json', { forceView: 'json' }), root);
    await dock(page, 'editor');
    const path = `${root}/game.json`;
    const readManifest = () => page.evaluate(async path => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(path), path);
    const saved = await readManifest();
    expect(JSON.parse(saved).scenes).toBeTruthy();
    const manifestState = () => page.evaluate(async path => {
        const tab = (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().tabs.find(tab => tab.path === path);
        const project = (await import('/src/store/storeBootstrap.ts')).useProjectStore.getState();
        return { dirty: !!tab?.dirty, projectDirty: project.isFileDirty(path), separateDraft: tab?.jsonEditorDraft, saved: tab?.savedTextContent, text: tab?.textContent };
    }, path);
    const draft = { dirty: true, projectDirty: true, separateDraft: undefined, saved, text: `${saved}\n{invalid` };
    const input = page.locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea:not([readonly])').first();
    await input.focus(); await page.keyboard.press('Control+End'); await page.keyboard.insertText('\n{invalid');
    await expect.poll(manifestState).toEqual(draft);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/macros.json`, 'macros.json', { forceView: 'json' }), root);
    await expect.poll(manifestState).toEqual(draft);
    let region = await panel(page);
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Source: unavailable');
    await expect(region.getByRole('table')).toHaveCount(0);
    expect(await readManifest()).toBe(saved);
    await page.evaluate(async root => {
        const workbench = (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore;
        const manifest = workbench.getState().tabs.find(tab => tab.path === `${root}/game.json`);
        workbench.getState().closeTab(manifest.id);
        await (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/game.json`, 'game.json', { forceView: 'json' });
    }, root);
    await dock(page, 'editor');
    await input.focus();
    await expect.poll(() => page.evaluate(async () => {
        const resource = performance.getEntriesByType('resource').find(entry => /\/monaco-editor\.js(?:\?|$)/u.test(entry.name));
        if (!resource) return;
        const api = await import(resource.name);
        const editor = api.editor.getEditors().find(editor => editor.hasTextFocus());
        return editor?.getModel()?.getValue();
    })).toBe(saved);
    expect(await manifestState()).toEqual({ dirty: false, projectDirty: false, separateDraft: undefined, saved, text: saved });
    region = await panel(page);
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Source: ready');
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/macros.json`, 'macros.json', { forceView: 'json' }), root);
    await dock(page, 'editor');
    await input.focus(); await page.keyboard.press('Control+End'); await page.keyboard.insertText('\n{invalid');
    await expect.poll(() => page.evaluate(async () => {
        const tab = (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().activeTab();
        return { basis: tab?.jsonEditorDraft?.basis, invalid: tab?.jsonEditorDraft?.text.endsWith('{invalid') };
    })).toEqual({ basis: 'projection', invalid: true });
    region = await panel(page);
    await region.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
    await expect(region).toContainText('Source: unavailable');
    await expect(region.getByRole('table')).toHaveCount(0);
    expect(errors).toEqual([]);
});
