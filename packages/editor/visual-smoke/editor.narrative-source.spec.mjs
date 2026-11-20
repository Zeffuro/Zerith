import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const line = (text, lineId = 'shared') => ({ instant: true, lineId, speaker: '', text, type: 'dialogue' });
const encode = value => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value, undefined, 2).replaceAll('\n', '\r\n')).toString('base64');
const inspector = page => page.getByRole('region', { name: 'Narrative inspector', exact: true });
const engineState = page => page.evaluate(async () => {
    const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
    const context = engine?.flow.currentPresentationContext;
    const origin = context?.provenance.origin;
    return { context, authored: origin?.kind === 'authored' ? engine.scenes.readAuthoredUnit(origin.address.unit) : undefined, history: engine?.history.serialize(), paused: engine?.isPaused,
        text: engine?.stateManager.system.dialogue?.text, state: engine?.stateManager.state, persistent: engine?.stateManager.persistentState,
        storage: Object.fromEntries(Object.keys(localStorage).filter(key => /read_progress|persistent|player|zerith_save_/u.test(key)).map(key => [key, localStorage.getItem(key)])) };
});

async function prepare(page, update, source) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, audio: { ...config.audio, defaultBlipUrl: null, muted: true } }));
    replaceJson(files, 'game.json', manifest => update({ ...manifest, scenes: { intro: '/scenes/intro.json' }, startScene: 'intro' }));
    files['scenes/intro.json'] = encode(source);
    return { files };
}

async function start(page, files) {
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.json`, 'intro.json'), root);
    await dock(page, 'preview');
    await expect.poll(() => page.evaluate(async () => Boolean((await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine))).toBe(true);
    await page.getByTitle('Play Preview', { exact: true }).click();
    return root;
}

async function advance(page, expectedText) {
    await dock(page, 'preview');
    const preview = page.getByLabel('Game preview playback', { exact: true });
    await expect(preview).toBeVisible();
    await preview.focus();
    await page.keyboard.press('Space');
    await expect.poll(async () => (await engineState(page)).text).toBe(expectedText);
    await dock(page, 'runtime_monitor');
}

async function reveal(page, file, source, expectedCommand) {
    const before = await engineState(page);
    await inspector(page).getByRole('button', { name: 'Reveal source', exact: true }).click();
    await dock(page, 'editor');
    const view = page.getByRole('region', { name: 'Verified narrative source', exact: true });
    await expect(view).toBeVisible();
    await expect(view.getByRole('status')).toContainText('Verified source snapshot — read-only');
    await expect(view.getByRole('status')).toContainText(file);
    const commandOffset = source.lastIndexOf('{', source.lastIndexOf(`"text": ${JSON.stringify(expectedCommand.text)}`));
    const expectedLine = source.slice(0, commandOffset).split('\n').length;
    await expect.poll(() => page.evaluate(async () => {
        const resource = performance.getEntriesByType('resource').find(entry => /\/monaco-editor\.js(?:\?|$)/u.test(entry.name));
        if (!resource) return;
        const api = await import(resource.name);
        const editor = api.editor.getEditors().find(editor => editor.getModel()?.uri.scheme === 'zerith-debug-source');
        const model = editor?.getModel(), selection = editor?.getSelection();
        if (!model || !selection) return;
        try { return { command: JSON.parse(model.getValueInRange(selection)), line: selection.startLineNumber, readOnly: editor.getOption(api.editor.EditorOption.readOnly), text: model.getValue() }; }
        catch { return; }
    })).toEqual({ command: expectedCommand, line: expectedLine, readOnly: true, text: source });
    await view.locator('.monaco-editor').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    expect(await engineState(page)).toEqual(before);
}

test('reveals original envelope JSON and exact external macro tail under a different execution scene', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const name = 'inner.a/猫';
    const opening = line('Opening');
    const target = line('Macro tail 🐈');
    const rootScript = [opening, { name, type: 'call' }];
    const envelope = Object.fromEntries([['opaque', { commands: rootScript }], ['commands', rootScript]]);
    const source = JSON.stringify(envelope, undefined, 2).replaceAll('\n', '\r\n');
    const macro = { [name]: [{ to: 'B', type: 'jump' }, { all: [], onTrue: [target], type: 'if' }] };
    const macroText = JSON.stringify(macro, undefined, 2).replaceAll('\n', '\r\n');
    const { files } = await prepare(page, manifest => ({ ...manifest, macros: '/macros.json', scenes: { ...manifest.scenes, B: [line('B root')] } }), source);
    files['macros.json'] = encode(macroText);
    const root = await start(page, files);
    await dock(page, 'runtime_monitor');
    await expect(inspector(page)).toContainText('Origin: scene preview / 0');
    await reveal(page, `${root}/scenes/intro.json`, source, opening);
    await advance(page, target.text);
    await expect(inspector(page)).toContainText(`Origin: macro ${name} / 1 / onTrue / 0`);
    await expect(inspector(page)).toContainText('Execution scene: B');
    await reveal(page, `${root}/macros.json`, macroText, target);
    expect(await page.evaluate(async ({ root }) => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/macros.json`), { root })).toBe(macroText);
    expect(errors).toEqual([]);
});

for (const shape of ['array', 'envelope']) test(`reveals inline macro and inline ${shape} scene in the actual manifest`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const macroName = 'inline:shared';
    const sceneName = 'C:猫';
    const macroLine = line('Inline macro', 'macro-shared');
    const sceneLine = line('Inline scene 🐈', 'scene-shared');
    const { files } = await prepare(page, manifest => ({ ...manifest,
        macros: { [macroName]: [{ to: sceneName, type: 'jump' }, macroLine] },
        scenes: { ...manifest.scenes, [sceneName]: shape === 'array' ? [sceneLine] : { commands: [sceneLine], opaque: { commands: [line('Opaque', 'scene-shared')] } } },
    }), [line('Opening'), { name: macroName, type: 'call' }]);
    const manifestText = Buffer.from(files['game.json'], 'base64').toString('utf8');
    const root = await start(page, files);
    await advance(page, macroLine.text);
    await expect(inspector(page)).toContainText(`Origin: macro ${macroName} / 1`);
    await reveal(page, `${root}/game.json`, manifestText, macroLine);
    await advance(page, sceneLine.text);
    await expect(inspector(page)).toContainText(`Origin: scene ${sceneName} / 0`);
    await reveal(page, `${root}/game.json`, manifestText, sceneLine);
    expect(errors).toEqual([]);
});
