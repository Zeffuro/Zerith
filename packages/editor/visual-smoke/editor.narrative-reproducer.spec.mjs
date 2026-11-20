import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const encode = value => Buffer.from(JSON.stringify(value, undefined, 2)).toString('base64');
const line = (text, lineId) => ({ instant: true, lineId, speaker: '', text, type: 'dialogue' });
const opening = 'Before the choice';
const inspector = page => page.getByRole('region', { name: 'Narrative inspector', exact: true });

async function preview(page) {
    const restore = page.getByRole('button', { name: 'Restore tabset', exact: true });
    if (await restore.isVisible()) await restore.click();
    await dock(page, 'preview');
    const canvas = page.getByRole('application', { name: /^Game preview(?: playback)?$/u });
    await expect(canvas).toBeVisible();
    return canvas;
}

async function runtime(page) {
    await dock(page, 'runtime_monitor');
    const maximize = page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Runtime' }).getByRole('button', { name: 'Maximize tabset', exact: true });
    if (await maximize.isVisible()) await maximize.click();
    await expect(inspector(page)).toBeVisible();
}

async function observe(page) {
    return page.evaluate(async () => {
        const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
        const choice = engine?.getHandler('choice')?.renderer?.activeChoiceContainer;
        return { state: engine?.stateManager.state, history: engine?.history.serialize().map(entry => entry.text), text: engine?.stateManager.system.dialogue?.text,
            labels: choice?.children.map(button => button.children[1]?.text),
            origin: engine?.flow.currentPresentationContext?.provenance.origin, settled: engine?.flow.currentPresentationSettled,
            reads: engine?.readProgress.getAllAuthored?.(), presentation: engine?.flow.currentInteraction };
    });
}

test('copies and restores a quiet nested choice with author overrides from the real clipboard', async ({ page }, testInfo) => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, audio: { ...config.audio, defaultBlipUrl: null, muted: true } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, id: 'narrative-reproducer', macros: '/macros.json', scenes: { intro: '/scenes/intro.json' }, startScene: 'intro' }));
    files['scenes/intro.json'] = encode([{ key: 'score', type: 'set', value: 3 }, line(opening, 'opening'), { name: 'outer', type: 'call' }, line('End', 'end')]);
    files['macros.json'] = encode({ outer: [{ name: 'route', type: 'call' }], route: [{ options: [
        { commands: [{ key: 'branch', type: 'set', value: 'inside' }, line('Inside', 'inside')], label: 'Go inside' },
        { commands: [{ key: 'branch', type: 'set', value: 'outside' }, line('Outside', 'outside')], label: 'Go outside {score}' },
    ], type: 'choice' }] });
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.json`, 'intro.json'), root);
    await preview(page);
    await expect.poll(() => page.evaluate(async () => Boolean((await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine))).toBe(true);
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expect.poll(() => observe(page)).toMatchObject({ settled: true, state: { score: 3 }, text: opening });

    await runtime(page);
    const author = page.getByRole('region', { name: 'Author test mode', exact: true });
    await author.getByRole('button', { name: 'Enable author test mode' }).click();
    await author.getByLabel('Variable name').fill('score');
    await author.getByLabel('JSON value').fill('9');
    await author.getByRole('button', { name: 'Set variable' }).click();
    await expect.poll(() => observe(page)).toMatchObject({ state: { score: 9 } });
    await (await preview(page)).focus(); await page.keyboard.press('Space');
    const origin = { address: { path: [0], unit: { kind: 'macro', name: 'route' } }, kind: 'authored' };
    await expect.poll(() => observe(page)).toMatchObject({ origin, presentation: 'choice', settled: true });
    await page.keyboard.press('ArrowDown');

    await runtime(page);
    await author.getByLabel('Variable name').fill('score');
    await author.getByLabel('JSON value').fill('10');
    await author.getByRole('button', { name: 'Set variable' }).click();
    await expect.poll(() => observe(page)).toMatchObject({ labels: ['Go inside', 'Go outside 9'], state: { score: 10 } });
    const controls = page.getByRole('group', { name: 'Preview snapshot', exact: true });
    const status = controls.getByRole('status');
    await controls.getByRole('button', { name: 'Copy preview snapshot', exact: true }).click();
    await expect(status).toHaveText('Preview snapshot copied.');
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    const packet = JSON.parse(clipboard);
    expect(packet).toMatchObject({ type: 'zerith.narrativeReproducer', version: 1, save: { saveSchemaVersion: 3, state: { score: 10 }, renderedChoice: { labels: ['Go inside', 'Go outside 9'], selected: 1 },
        continuation: { provenance: { replay: { origin } }, replay: { kind: 'choice' } }, system: { history: [{ text: opening }] } } });
    expect(packet.save.continuation.provenance.replay.frames.map(frame => frame.macro)).toEqual(['outer', 'route']);
    expect(packet.evidence.actions).toContainEqual(expect.objectContaining({ after: { present: true, value: 9 }, key: 'score', kind: 'variable' }));
    expect(packet.evidence.trace).toContainEqual(expect.objectContaining({ commandType: 'choice', origin }));
    expect(clipboard).not.toContain(root);
    expect(packet.save.system.history[0]).not.toHaveProperty('readState');

    await (await preview(page)).focus(); await page.keyboard.press('ArrowUp'); await page.keyboard.press('Enter');
    await expect.poll(() => observe(page)).toMatchObject({ state: { branch: 'inside', score: 10 }, text: 'Inside' });
    await page.getByTitle('Pause Preview', { exact: true }).click();
    await expect(page.getByTitle('Resume Preview', { exact: true })).toBeEnabled();
    const beforeRestore = await observe(page);
    await runtime(page);
    await controls.getByText('Restore preview snapshot', { exact: true }).click();
    const field = controls.getByLabel('Paste a preview snapshot');
    const restore = controls.getByRole('button', { name: 'Restore to preview' });
    await field.fill(JSON.stringify({ ...packet, proof: { ...packet.proof, source: '0'.repeat(64) } }));
    await restore.click();
    await expect(status).toContainText('project source or preview scene does not match');
    expect(await observe(page)).toEqual(beforeRestore);
    await field.fill(JSON.stringify({ ...packet, save: { ...packet.save, system: { ...packet.save.system, background: '/assets/%2e%2e/outside.png' } } }));
    await restore.click();
    await expect(status).toContainText('project-local asset path');
    expect(await observe(page)).toEqual(beforeRestore);

    await field.fill(clipboard);
    await restore.click();
    await expect(status).toHaveText('Preview snapshot restored.');
    await expect(page.getByTitle('Pause Preview', { exact: true })).toBeEnabled();
    await expect.poll(() => observe(page)).toMatchObject({ history: [opening], labels: ['Go inside', 'Go outside 9'], origin, presentation: 'choice', settled: true, state: { score: 10 } });
    const restored = await observe(page);
    expect(restored.state.branch).toBeUndefined();
    expect(restored.reads).toEqual(beforeRestore.reads);
    await controls.screenshot({ path: testInfo.outputPath('narrative-reproducer-restored.png') });
    await (await preview(page)).focus(); await page.keyboard.press('Enter');
    await expect.poll(() => observe(page)).toMatchObject({ history: [opening, 'Outside'], state: { branch: 'outside', score: 10 }, text: 'Outside' });
    expect(await page.evaluate(() => Object.keys(localStorage).filter(key => /zerith_save_\d+/u.test(key)))).toEqual([]);
    expect(errors).toEqual([]);
});
