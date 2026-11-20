import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const encode = value => Buffer.from(JSON.stringify(value, undefined, 2)).toString('base64');
const SOURCE = 'Source debugger', INSPECTOR = 'Narrative inspector', READS = 'Read progress analytics';
const AFTER_TEXT = 'Themed continuation';

async function observe(page) {
    return page.evaluate(async () => {
        const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
        const control = engine && (await import('/src/services/sourceDebugController.ts')).findSourceDebugController(engine);
        return { debug: control?.getSnapshot(), state: engine?.stateManager.state,
            history: engine?.history.serialize(), text: engine?.stateManager.system.dialogue?.text, settled: engine?.flow.currentPresentationSettled };
    });
}

async function runtimePanel(page) {
    const restore = page.getByRole('button', { name: 'Restore tabset', exact: true });
    if (await restore.isVisible()) await restore.click();
    await dock(page, 'runtime_monitor');
    const maximize = page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Runtime' }).getByRole('button', { name: 'Maximize tabset', exact: true });
    if (await maximize.isVisible()) await maximize.click();
    const source = page.getByRole('region', { name: SOURCE, exact: true });
    await expect(source).toBeVisible();
    return source;
}

async function project(page, theme) {
    await setup(page);
    const preset = JSON.parse(await readFile(`packages/editor/src/theme/presets/${theme.preset}.json`, 'utf8'));
    await page.getByTitle('Editor Theme', { exact: true }).selectOption(theme.key);
    await expect(page.getByTitle('Editor Theme', { exact: true })).toHaveValue(theme.key);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--editor-bg-app').trim())).toBe(preset.vars['--editor-bg-app']);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, audio: { ...config.audio, defaultBlipUrl: null, muted: true } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, id: `themed-controls-${theme.key}`, macros: '/macros.json', scenes: { A: '/scenes/A.json' }, startScene: 'A' }));
    files['macros.json'] = encode({});
    files['scenes/A.json'] = encode([{ key: 'score', type: 'set', value: 3 }, { name: 'themed-target', type: 'label' },
        { instant: true, lineId: 'after-target', speaker: '', text: AFTER_TEXT, type: 'dialogue' }]);
    const root = await mountFixture(page, files); await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/A.json`, 'A.json'), root);
    await dock(page, 'preview');
    await expect.poll(() => page.evaluate(async root => {
        const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
        return engine?.stateManager.getPersistent('projectPath') === root && (await import('/src/services/previewReadScope.ts')).getPreviewReadStatus(engine)?.enabled === true;
    }, root)).toBe(true);
    return runtimePanel(page);
}

async function appearance(button) {
    return button.evaluate(element => {
        const style = getComputedStyle(element), parent = getComputedStyle(element.parentElement);
        const sample = document.createElement('span'); element.append(sample);
        const color = value => { sample.style.color = value; return getComputedStyle(sample).color; };
        const tokens = Object.fromEntries(['--editor-text-normal', '--editor-text-primary', '--editor-text-faint', '--editor-border-button', '--editor-border-focus', '--editor-bg-hover', '--editor-bg-selected']
            .map(name => [name, color(`var(${name})`)]));
        const transparent = color('transparent'); sample.remove();
        const rectangle = element.getBoundingClientRect();
        return { background: style.backgroundColor, border: style.borderTopColor, color: style.color, cursor: style.cursor,
            disabled: element.disabled, focusVisible: element.matches(':focus-visible'), font: style.fontFamily, parentFont: parent.fontFamily,
            fontSize: style.fontSize, parentFontSize: parent.fontSize, height: rectangle.height, width: rectangle.width,
            shadow: style.boxShadow, tokens, transparent };
    });
}

async function assertThemedButtons(page, sections) {
    await page.mouse.move(0, 0);
    const observations = [];
    for (const section of sections) {
        const buttons = section.getByRole('button');
        expect(await buttons.count()).toBeGreaterThan(0);
        for (const button of await buttons.all()) {
            await expect(button).toHaveClass(/\btoolbar-btn\b/u);
            await expect.poll(async () => {
                const value = await appearance(button);
                return value.background === value.transparent && value.color === value.tokens[value.disabled ? '--editor-text-faint' : '--editor-text-normal'];
            }).toBe(true);
            const value = await appearance(button);
            expect(value.height).toBeGreaterThanOrEqual(24); expect(value.width).toBeGreaterThanOrEqual(24);
            expect(value.background).toBe(value.transparent);
            expect(value.color).toBe(value.tokens[value.disabled ? '--editor-text-faint' : '--editor-text-normal']);
            expect(value.border).toBe(value.tokens['--editor-border-button']);
            expect(value.font).toBe(value.parentFont); expect(value.fontSize).toBe(value.parentFontSize);
            expect(value.cursor).toBe(value.disabled ? 'not-allowed' : 'pointer');
            observations.push({ label: await button.textContent(), ...value });
        }
        const overflow = await section.evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth }));
        expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);
    }
    return observations;
}

async function assertInteractionStates(page, enabled, disabled) {
    await expect(enabled).toBeEnabled(); await expect(disabled).toBeDisabled();
    await enabled.hover();
    await expect.poll(async () => {
        const value = await appearance(enabled);
        return value.background === value.tokens['--editor-bg-hover'] && value.color === value.tokens['--editor-text-primary'];
    }).toBe(true);
    await page.mouse.down();
    try { await expect.poll(async () => { const value = await appearance(enabled); return value.background === value.tokens['--editor-bg-selected']; }).toBe(true); }
    finally { await page.mouse.up(); }
    await disabled.hover();
    const off = await appearance(disabled);
    expect(off.background).toBe(off.transparent); expect(off.color).toBe(off.tokens['--editor-text-faint']); expect(off.cursor).toBe('not-allowed');
    await enabled.scrollIntoViewIfNeeded(); await enabled.focus();
    await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab'); await expect(enabled).toBeFocused();
    await expect.poll(async () => {
        const value = await appearance(enabled);
        return value.focusVisible && value.shadow.includes(value.tokens['--editor-border-focus']);
    }).toBe(true);
    const focused = await appearance(enabled);
    expect(focused.focusVisible).toBe(true); expect(focused.shadow).not.toBe('none'); expect(focused.shadow).toContain(focused.tokens['--editor-border-focus']);
    await page.mouse.move(0, 0);
}

for (const theme of [{ key: 'classic', label: 'Classic', preset: 'classic' }, { key: 'classicLight', label: 'Classic Light', preset: 'classic-light' }]) {
    test(`matches existing ${theme.label} controls during a real debugger hold`, async ({ page }, testInfo) => {
        const errors = []; page.on('pageerror', error => errors.push(error.message));
        const source = await project(page, theme);
        const inspector = page.getByRole('region', { name: INSPECTOR, exact: true }), reads = page.getByRole('region', { name: READS, exact: true });
        const authorTest = page.getByRole('region', { name: 'Author test mode', exact: true });
        const refresh = source.getByRole('button', { name: 'Refresh project targets', exact: true });
        await refresh.click();
        await expect(source.getByRole('radio', { name: 'scene A · label themed-target · 1', exact: true })).toBeVisible();
        await expect(source.getByRole('button', { name: 'Continue debugger', exact: true })).toBeDisabled();
        await assertInteractionStates(page, refresh, source.getByRole('button', { name: 'Previous targets', exact: true }));
        const initial = await assertThemedButtons(page, [source, inspector, authorTest, reads]);
        await source.getByLabel('Debugger scene entry', { exact: true }).selectOption('A');
        await source.getByRole('radio', { name: 'scene A · label themed-target · 1', exact: true }).check();
        await source.getByRole('button', { name: 'Run to target', exact: true }).click();
        await expect.poll(() => observe(page)).toMatchObject({ debug: { phase: 'held' }, history: [], state: { score: 3 } });
        const continueButton = source.getByRole('button', { name: 'Continue debugger', exact: true });
        await expect(continueButton).toBeEnabled();
        await reads.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
        await expect(reads).toContainText('Source: ready');
        const held = await assertThemedButtons(page, [source, inspector, reads]);
        const scroll = await source.evaluate(element => { const parent = element.parentElement; return { client: parent.clientWidth, scroll: parent.scrollWidth }; });
        expect(scroll.scroll).toBeLessThanOrEqual(scroll.client + 1);
        await source.scrollIntoViewIfNeeded(); await page.screenshot({ path: testInfo.outputPath(`themed-${theme.key}-held.png`) });
        await inspector.screenshot({ path: testInfo.outputPath(`themed-${theme.key}-inspector-held.png`) });
        await reads.screenshot({ path: testInfo.outputPath(`themed-${theme.key}-read-progress-held.png`) });
        await testInfo.attach('computed-theme-controls', { body: Buffer.from(JSON.stringify({ theme: theme.key, initial, held }, null, 2)), contentType: 'application/json' });
        await continueButton.click();
        await expect.poll(() => observe(page)).toMatchObject({ debug: { active: false, outcome: 'reached' }, settled: true, text: AFTER_TEXT, state: { score: 3 } });
        const reproducer = inspector.getByRole('group', { name: 'Preview snapshot', exact: true });
        await reproducer.getByText('Restore preview snapshot', { exact: true }).click();
        await expect(reproducer.getByLabel('Paste a preview snapshot')).toBeVisible();
        await expect(reproducer.getByRole('button', { name: 'Restore to preview', exact: true })).toBeDisabled();
        await assertThemedButtons(page, [reproducer]);
        await reproducer.screenshot({ path: testInfo.outputPath(`themed-${theme.key}-reproducer.png`) });
        await authorTest.getByRole('button', { name: 'Enable author test mode' }).click();
        await expect(authorTest.getByRole('button', { name: 'Force selected option' })).toBeDisabled();
        await authorTest.getByLabel('Variable name').fill('score');
        await authorTest.getByLabel('JSON value').fill('9');
        await assertThemedButtons(page, [authorTest]);
        await assertInteractionStates(page, authorTest.getByRole('button', { name: 'Set variable' }), authorTest.getByRole('button', { name: 'Force selected option' }));
        await authorTest.screenshot({ path: testInfo.outputPath(`themed-${theme.key}-author-test.png`) });
        await expect(continueButton).toBeDisabled();
        await page.mouse.move(0, 0);
        await expect.poll(async () => {
            const value = await appearance(continueButton);
            return value.color === value.tokens['--editor-text-faint'] && value.background === value.transparent;
        }).toBe(true);
        const disabledContinue = await appearance(continueButton);
        expect(disabledContinue.color).toBe(disabledContinue.tokens['--editor-text-faint']); expect(disabledContinue.background).toBe(disabledContinue.transparent);
        await reads.getByRole('button', { name: 'Refresh read progress', exact: true }).click();
        await expect(reads).toContainText('Observed: 1 / 1 trackable IDs');
        expect(errors).toEqual([]);
    });
}
