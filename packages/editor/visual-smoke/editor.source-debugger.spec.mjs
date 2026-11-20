import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const A_TEXT = 'A shared prefix', INNER_TEXT = 'Macro inner prefix', DONE_TEXT = 'B finished';
const CHOICE_TEXT = 'Enter the macro';
const line = (text, lineId) => ({ instant: true, lineId, speaker: '', text, type: 'dialogue' });
const encode = value => Buffer.from(JSON.stringify(value, undefined, 2)).toString('base64');
const debuggerPanel = page => page.getByRole('region', { name: 'Source debugger', exact: true });

async function observation(page) {
    return page.evaluate(async () => {
        const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
        const controller = engine && (await import('/src/services/sourceDebugController.ts')).findSourceDebugController(engine);
        const handler = engine?.getHandler('dialogue');
        return { debug: controller?.getSnapshot(), history: engine?.history.serialize(), presentation: engine?.flow.currentPresentationContext,
            read: handler?.getReadSnapshot(), reads: engine?.readProgress.getAllAuthored?.(), scene: engine?.currentSceneName,
            settled: engine?.flow.currentPresentationSettled, started: engine?.isStarted, state: engine?.stateManager.state,
            text: engine?.stateManager.system.dialogue?.text, rendered: handler?.renderer?.messageText?.text };
    });
}

async function showDebugger(page) {
    const restore = page.getByRole('button', { name: 'Restore tabset', exact: true });
    if (await restore.isVisible()) await restore.click();
    await dock(page, 'runtime_monitor');
    const maximize = page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Runtime' }).getByRole('button', { name: 'Maximize tabset', exact: true });
    if (await maximize.isVisible()) await maximize.click();
    await expect(debuggerPanel(page)).toBeVisible();
    return debuggerPanel(page);
}

async function showPreview(page) {
    const restore = page.getByRole('button', { name: 'Restore tabset', exact: true });
    if (await restore.isVisible()) await restore.click();
    await dock(page, 'preview');
    const preview = page.getByRole('application', { name: /^Game preview(?: playback)?$/u });
    await expect(preview).toBeVisible();
    return preview;
}

async function advance(page) {
    const preview = await showPreview(page);
    await preview.focus();
    await page.keyboard.press('Space');
}

async function expectDialogue(page, text) {
    await expect.poll(() => observation(page)).toMatchObject({ rendered: text, settled: true, text });
}

async function project(page, choice = false, returnToA = false, testOption = false) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, audio: { ...config.audio, defaultBlipUrl: null, muted: true } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, id: 'source-debugger-browser', macros: '/macros.json',
        scenes: { A: '/scenes/A.json', B: '/scenes/B.json' }, startScene: 'A' }));
    const call = { name: 'inner', type: 'call' };
    const branch = choice ? { options: [{ commands: [call], label: CHOICE_TEXT }], type: 'choice' } : call;
    if (choice && testOption) branch.options.push({ commands: [{ key: 'route', type: 'set', value: 'alternate' }, call], label: 'Alternate route' });
    files['scenes/A.json'] = encode([{ key: 'score', type: 'set', value: 3 }, { name: 'checkpoint', type: 'label' }, line(A_TEXT, 'shared'), { name: 'after-first', type: 'label' }, branch]);
    files['macros.json'] = encode({ inner: [line(INNER_TEXT, 'inside'), { to: returnToA ? 'A' : 'B', type: 'jump' }, { key: 'macroTail', type: 'set', value: true }] });
    files['scenes/B.json'] = encode([{ body: [line('B shared loop {i}', 'shared')], from: 0, iterator: 'i', to: 1, type: 'for' },
        { key: 'score', op: 'add', type: 'set', value: 7 }, line(DONE_TEXT, 'finished')]);
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/A.json`, 'A.json'), root);
    await showPreview(page);
    await expect.poll(() => page.evaluate(async root => {
        const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
        const status = engine && (await import('/src/services/previewReadScope.ts')).getPreviewReadStatus(engine);
        return engine?.stateManager.getPersistent('projectPath') === root && status?.enabled === true;
    }, root)).toBe(true);
    const panel = await showDebugger(page);
    await panel.getByRole('button', { name: 'Refresh project targets', exact: true }).click();
    await expect(panel.getByRole('radio', { name: /line ID shared/u })).toHaveCount(2);
    return panel;
}

test('records explicit variable and choice actions against the current live preview and a restored shown choice', async ({ page }) => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const debuggerPanel = await project(page, true, false, true);
    const authorTest = page.getByRole('region', { name: 'Author test mode', exact: true });
    const enable = authorTest.getByRole('button', { name: 'Enable author test mode' });
    const disable = authorTest.getByRole('button', { name: 'Disable author test mode' });
    const force = authorTest.getByRole('button', { name: 'Force selected option' });
    const choice = authorTest.getByLabel('Shown choice');
    const run = debuggerPanel.getByRole('button', { name: 'Run to target', exact: true });
    await debuggerPanel.getByLabel('Debugger scene entry', { exact: true }).selectOption('A');
    await debuggerPanel.getByRole('radio', { name: 'scene A · label checkpoint · 1', exact: true }).check();
    await run.click();
    await debuggerPanel.getByRole('button', { name: 'Continue debugger', exact: true }).click();
    await expectDialogue(page, A_TEXT);
    await expect(force).toHaveCount(0);
    await enable.click();
    await expect(disable).toBeVisible();
    await expect(force).toBeDisabled();
    await authorTest.getByLabel('Variable name').fill('score');
    await authorTest.getByLabel('JSON value').fill('9');
    await authorTest.getByRole('button', { name: 'Set variable' }).click();
    await expect.poll(() => observation(page)).toMatchObject({ state: { score: 9 } });
    const history = authorTest.getByText('Preview session actions (1)', { exact: true });
    await expect(history).toBeVisible();
    await disable.click();
    await expect(history).toBeVisible();
    await expect.poll(() => observation(page)).toMatchObject({ state: { score: 9 } });

    await advance(page);
    await expect.poll(() => observation(page)).toMatchObject({ presentation: { commandType: 'choice' }, settled: true });
    await showDebugger(page);
    await enable.click();
    await expect(choice.getByRole('option', { name: '2. Alternate route', exact: true })).toHaveCount(1);
    await expect(force).toBeDisabled();
    await choice.selectOption('1');
    await expect(force).toBeEnabled();
    const preview = await showPreview(page);
    await preview.focus(); await page.keyboard.press('Enter');
    await expectDialogue(page, INNER_TEXT);
    expect((await observation(page)).state.route).toBeUndefined();
    await showDebugger(page);

    const checkpoint = debuggerPanel.getByLabel('Debugger live checkpoint', { exact: true });
    await checkpoint.selectOption({ label: '2. A · Choice' });
    await debuggerPanel.getByRole('radio', { name: 'scene B · line ID shared · 0 › body › 0', exact: true }).check();
    await run.click();
    await expect.poll(() => observation(page)).toMatchObject({ debug: { phase: 'armed' }, presentation: { commandType: 'choice' }, settled: true });
    const restored = await observation(page);
    expect(restored.state.score).toBe(9);
    expect(restored.history.map(entry => entry.text)).toEqual([A_TEXT]);
    await enable.click();
    await expect(force).toBeDisabled();
    await choice.selectOption('1');
    await force.click();
    await expect.poll(() => observation(page)).toMatchObject({ settled: true, state: { route: 'alternate', score: 9 }, text: INNER_TEXT });
    await authorTest.getByText('Preview session actions (2)', { exact: true }).click();
    await expect(authorTest).toContainText('score · 3 → 9');
    await expect(authorTest).toContainText('2. Alternate route · selected');
    await debuggerPanel.getByRole('button', { name: 'Cancel debugger', exact: true }).click();
    await expect(authorTest.getByText('Preview session actions (2)', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
});

test('runs the real prefix to an exact B breakpoint and retains both persistent loop encounters across pane changes', async ({ page }, testInfo) => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const panel = await project(page);
    await panel.getByLabel('Debugger scene entry', { exact: true }).selectOption('A');
    await panel.getByRole('radio', { name: 'scene B · line ID shared · 0 › body › 0', exact: true }).check();
    await panel.getByRole('checkbox', { name: /Keep breakpoint armed after Continue/u }).check();
    await panel.getByRole('button', { name: 'Run to target', exact: true }).click();
    await expectDialogue(page, A_TEXT);
    let state = await observation(page);
    expect(state.debug.phase).toBe('armed'); expect(state.state.score).toBe(3); expect(state.history.map(entry => entry.text)).toEqual([A_TEXT]);
    expect(state.reads).toContainEqual({ lineId: 'shared', unit: { kind: 'scene', name: 'A' } });
    expect(state.reads).not.toContainEqual({ lineId: 'shared', unit: { kind: 'scene', name: 'B' } });

    await advance(page); await expectDialogue(page, INNER_TEXT);
    expect((await observation(page)).debug.phase).toBe('armed');
    await advance(page); await showDebugger(page);
    await expect.poll(() => observation(page)).toMatchObject({ debug: { phase: 'held' }, scene: 'B', state: { macroTail: true, score: 3 } });
    const first = await observation(page), execution = first.debug.selected.execution;
    expect(execution.provenance.origin).toEqual({ address: { path: [0, 'body', 0], unit: { kind: 'scene', name: 'B' } }, kind: 'authored' });
    expect(execution.provenance.iterations.at(-1).value).toBe(0);
    expect(first.presentation).toBeUndefined(); expect(first.history.map(entry => entry.text)).toEqual([A_TEXT, INNER_TEXT]);
    expect(first.text).toBe(INNER_TEXT); expect(first.read).toBeUndefined();
    expect(first.reads).not.toContainEqual({ lineId: 'shared', unit: { kind: 'scene', name: 'B' } });

    await dock(page, 'inspector'); await showPreview(page); await expect(debuggerPanel(page)).toBeHidden();
    expect((await observation(page)).debug.selected.execution).toEqual(execution);
    await showDebugger(page); await expect(panel.getByRole('button', { name: 'Continue debugger', exact: true })).toBeEnabled();
    expect((await observation(page)).debug.phase).toBe('held');
    await page.screenshot({ path: testInfo.outputPath('source-debugger-held.png') });
    await panel.getByRole('button', { name: 'Continue debugger', exact: true }).click();
    await expectDialogue(page, 'B shared loop 0');
    state = await observation(page);
    expect(state.presentation.occurrence).toBe(execution.occurrence); expect(state.history.map(entry => entry.text)).toEqual([A_TEXT, INNER_TEXT, 'B shared loop 0']);
    expect(state.reads).toContainEqual({ lineId: 'shared', unit: { kind: 'scene', name: 'B' } }); expect(state.read.wasRead).toBe(false);

    await advance(page); await showDebugger(page);
    await expect.poll(() => observation(page)).toMatchObject({ debug: { phase: 'held' }, state: { score: 3 } });
    const second = await observation(page);
    expect(second.debug.selected.execution.provenance.iterations.at(-1).value).toBe(1);
    expect(second.debug.selected.execution.occurrence).toBeGreaterThan(execution.occurrence);
    expect(second.presentation).toBeUndefined(); expect(second.history.map(entry => entry.text)).toEqual([A_TEXT, INNER_TEXT, 'B shared loop 0']);
    expect(second.read).toBeUndefined();
    await panel.getByRole('button', { name: 'Continue debugger', exact: true }).click();
    await expectDialogue(page, 'B shared loop 1');
    state = await observation(page); expect(state.read.wasRead).toBe(true); expect(state.history.map(entry => entry.text)).toEqual([A_TEXT, INNER_TEXT, 'B shared loop 0', 'B shared loop 1']);
    await advance(page); await expectDialogue(page, DONE_TEXT);
    expect((await observation(page)).state.score).toBe(10);
    await showDebugger(page); await panel.getByRole('button', { name: 'Cancel debugger', exact: true }).click();
    await expect.poll(() => observation(page)).toMatchObject({ debug: { active: false, outcome: 'cancelled' }, started: false });
    expect(errors).toEqual([]);
});

for (const baseline of ['dialogue', 'choice']) {
    test(`runs from an explicitly selected live ${baseline} checkpoint`, async ({ page }, testInfo) => {
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        const choice = baseline === 'choice', panel = await project(page, choice);
        await panel.getByLabel('Debugger scene entry', { exact: true }).selectOption('A');
        await panel.getByRole('radio', { name: 'scene A · label checkpoint · 1', exact: true }).check();
        const run = panel.getByRole('button', { name: 'Run to target', exact: true });
        await run.click();
        await expect(panel.getByRole('button', { name: 'Continue debugger', exact: true })).toBeEnabled();
        await panel.getByRole('button', { name: 'Continue debugger', exact: true }).click();
        await expectDialogue(page, A_TEXT);

        const choose = async () => {
            const preview = await showPreview(page);
            await preview.focus();
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Enter');
        };
        const expectChoice = () => expect.poll(() => observation(page)).toMatchObject({ presentation: { commandType: 'choice' }, settled: true });
        await advance(page);
        if (choice) { await expectChoice(); await choose(); }
        await expectDialogue(page, INNER_TEXT);
        await advance(page);
        await expectDialogue(page, 'B shared loop 0');
        const forward = await observation(page);
        expect(forward.state.macroTail).toBe(true);

        await showDebugger(page);
        const checkpoint = panel.getByLabel('Debugger live checkpoint', { exact: true });
        const label = choice ? '2. A · Choice' : `1. A · ${A_TEXT}`;
        await expect(checkpoint.getByRole('option', { name: label, exact: true })).toHaveCount(1);
        await checkpoint.selectOption({ label });
        await expect(panel.getByLabel('Debugger scene entry', { exact: true })).toHaveValue('');
        await panel.getByRole('radio', { name: 'scene B · line ID shared · 0 › body › 0', exact: true }).check();
        await page.screenshot({ path: testInfo.outputPath(`live-${baseline}-checkpoint.png`) });
        await run.click();

        if (choice) await expectChoice();
        else await expectDialogue(page, A_TEXT);
        const restored = await observation(page);
        expect(restored.debug.phase).toBe('armed');
        expect(restored.state.macroTail).toBeUndefined();
        expect(restored.state.score).toBe(3);
        expect(restored.history.map(entry => entry.text)).toEqual([A_TEXT]);
        expect(restored.reads).toEqual(forward.reads);
        if (choice) await choose();
        else await advance(page);
        await expectDialogue(page, INNER_TEXT);
        await advance(page);
        await showDebugger(page);
        await expect.poll(() => observation(page)).toMatchObject({ debug: { phase: 'held' }, scene: 'B', state: { macroTail: true, score: 3 } });
        expect((await observation(page)).history.map(entry => entry.text)).toEqual([A_TEXT, INNER_TEXT]);
        await panel.getByRole('button', { name: 'Cancel debugger', exact: true }).click();
        await expect(checkpoint).toBeDisabled();
        await expect(checkpoint.getByRole('option', { name: 'No live checkpoints' })).toHaveCount(1);
        expect(errors).toEqual([]);
    });
}

test('runs from a toolbar preview checkpoint to a label in its authored scene', async ({ page }) => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const panel = await project(page, false, true);
    await showPreview(page);
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expectDialogue(page, A_TEXT);
    await advance(page);
    await expectDialogue(page, INNER_TEXT);

    await showDebugger(page);
    const checkpoint = panel.getByLabel('Debugger live checkpoint', { exact: true });
    const label = `1. preview · ${A_TEXT}`;
    await expect(checkpoint.getByRole('option', { name: label, exact: true })).toHaveCount(1);
    await checkpoint.selectOption({ label });
    await panel.getByRole('radio', { name: 'scene A · label after-first · 3', exact: true }).check();
    await panel.getByRole('checkbox', { name: /Keep breakpoint armed after Continue/u }).check();
    await panel.getByRole('button', { name: 'Run to target', exact: true }).click();
    await expectDialogue(page, A_TEXT);
    await advance(page);
    await showDebugger(page);
    await expect.poll(() => observation(page)).toMatchObject({ debug: { phase: 'held' }, scene: 'preview', state: { score: 3 } });
    await panel.getByRole('button', { name: 'Continue debugger', exact: true }).click();
    await expectDialogue(page, INNER_TEXT);
    await advance(page);
    await expectDialogue(page, A_TEXT);
    await advance(page);
    await showDebugger(page);
    await expect.poll(() => observation(page)).toMatchObject({ debug: { phase: 'held' }, scene: 'A' });
    expect(errors).toEqual([]);
});

test('holds an exact label before presentation, cancels cleanly and continues a one-shot rerun', async ({ page }) => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const panel = await project(page);
    await panel.getByLabel('Debugger scene entry', { exact: true }).selectOption('A');
    await panel.getByRole('radio', { name: 'scene A · label checkpoint · 1', exact: true }).check();
    await panel.getByRole('checkbox', { name: /Keep breakpoint armed after Continue/u }).uncheck();
    await panel.getByRole('button', { name: 'Run to target', exact: true }).click();
    await expect.poll(() => observation(page)).toMatchObject({ debug: { phase: 'held' }, history: [], state: { score: 3 } });
    expect((await observation(page)).reads).toEqual([]);
    await panel.getByRole('button', { name: 'Cancel debugger', exact: true }).click();
    await expect.poll(() => observation(page)).toMatchObject({ debug: { active: false, outcome: 'cancelled' }, history: [], started: false });
    await panel.getByRole('button', { name: 'Run to target', exact: true }).click();
    await expect.poll(() => observation(page)).toMatchObject({ debug: { phase: 'held' }, history: [], state: { score: 3 } });
    await panel.getByRole('button', { name: 'Continue debugger', exact: true }).click();
    await expectDialogue(page, A_TEXT);
    await expect.poll(() => observation(page)).toMatchObject({ debug: { active: false, outcome: 'reached' } });
    await expect(panel.getByRole('button', { name: 'Cancel debugger', exact: true })).toBeDisabled();
    expect((await observation(page)).history.map(entry => entry.text)).toEqual([A_TEXT]);
    expect(errors).toEqual([]);
});
