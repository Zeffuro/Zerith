import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

async function currentPreview(page, remember = false) {
    return page.evaluate(async remember => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        if (!engine) return null;
        if (remember) globalThis.priorAccessibilityPreview = engine;
        return {
            ...engine.presentationAccessibility.appearance,
            reducedMotion: engine.presentationAccessibility.motion.enabled,
            replaced: engine !== globalThis.priorAccessibilityPreview,
        };
    }, remember);
}

async function savedDefaults(page, root) {
    return page.evaluate(async root => {
        const { browserFsAdapter } = await import('/src/services/fs/browserFsAdapter.ts');
        return JSON.parse(await browserFsAdapter.readTextFile(`${root}/engine.config.json`)).accessibility;
    }, root);
}

async function openVisualConfig(page) {
    await dock(page, 'explorer');
    await page.getByText('engine.config.json', { exact: true }).click();
    await dock(page, 'editor');
    const fields = page.getByRole('region', { name: 'Presentation accessibility' });
    await expect(fields).toBeVisible();
    return fields;
}

test('authoring accessibility defaults validates, persists, and reloads the existing Preview', async ({ page }, testInfo) => {
    await setup(page);
    if (testInfo.project.name === 'chromium-compact') {
        await page.getByTitle('Editor Theme', { exact: true }).selectOption('classicLight');
    }
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { captions: true } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { ...manifest.scenes, accessible: '/scenes/accessible.zerith' } }));
    files['scenes/accessible.zerith'] = Buffer.from('scene accessible\n: "Preview accessibility." [instant=true]\n').toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await dock(page, 'preview');
    await expect.poll(() => currentPreview(page)).toMatchObject({ highContrast: false, reducedMotion: true, textOpacity: 1, uiScale: 1 });
    await currentPreview(page, true);

    const fields = await openVisualConfig(page);
    const textScale = fields.getByRole('spinbutton', { name: 'Text scale', exact: true });
    const uiScale = fields.getByRole('spinbutton', { name: 'UI scale', exact: true });
    const reducedMotion = fields.getByRole('combobox', { name: 'Reduced motion', exact: true });
    const apply = page.getByRole('button', { name: 'Apply', exact: true });
    await expect(reducedMotion).toHaveValue('');
    await uiScale.fill('2.5');
    await expect(apply).toBeDisabled();
    expect(await savedDefaults(page, root)).toEqual({ captions: true });
    expect(await currentPreview(page)).toMatchObject({ replaced: false, uiScale: 1 });

    await textScale.fill('1.5');
    await uiScale.fill('1.75');
    await fields.getByRole('spinbutton', { name: 'Text opacity', exact: true }).fill('0.65');
    await fields.getByRole('spinbutton', { name: 'Text background opacity', exact: true }).fill('0');
    await fields.getByRole('combobox', { name: 'High contrast', exact: true }).selectOption('true');
    await reducedMotion.selectOption('false');
    await apply.click();
    await expect(page.getByText('Saved engine config.', { exact: true })).toBeVisible();
    expect(await savedDefaults(page, root)).toEqual({ backgroundOpacity: 0, captions: true, highContrast: true, reducedMotion: false, textOpacity: 0.65, textScale: 1.5, uiScale: 1.75 });
    await expect.poll(() => currentPreview(page)).toMatchObject({ backgroundOpacity: 0, highContrast: true, reducedMotion: false, replaced: true, textOpacity: 0.65, uiScale: 1.75 });
    expect(await fields.evaluate(region => {
        const right = region.parentElement.getBoundingClientRect().right;
        return [...region.querySelectorAll('input, select')].every(field => field.getBoundingClientRect().right <= right + 1);
    })).toBe(true);
    await fields.screenshot({ path: testInfo.outputPath('editor-accessibility-defaults.png') });

    await page.evaluate(async path => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(path, 'accessible.zerith', { forceView: 'timeline' }), `${root}/scenes/accessible.zerith`);
    await dock(page, 'preview');
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        const renderer = engine?.getHandler('dialogue')?.renderer;
        const fill = renderer?.background?.context.instructions.find(entry => entry.action === 'fill')?.data.style;
        return renderer?.messageText && { backgroundAlpha: fill?.alpha, backgroundColour: fill?.color, glyphAlpha: renderer.messageText.alpha,
            settled: engine.flow.currentPresentationSettled, text: renderer.messageText.text };
    })).toEqual({ backgroundAlpha: 0, backgroundColour: 0, glyphAlpha: 0.65, settled: true, text: 'Preview accessibility.' });
    await page.getByTitle('Stop Preview', { exact: true }).click();

    await page.locator('[data-tab-id]').filter({ hasText: 'Engine Config' }).getByRole('button', { name: 'Close' }).click();
    await openVisualConfig(page);
    await expect(textScale).toHaveValue('1.5');
    await expect(reducedMotion).toHaveValue('false');
    await textScale.fill('');
    await reducedMotion.selectOption('');
    await apply.click();
    await expect(page.getByText('Saved engine config.', { exact: true })).toBeVisible();
    expect(await savedDefaults(page, root)).toEqual({ backgroundOpacity: 0, captions: true, highContrast: true, textOpacity: 0.65, uiScale: 1.75 });
    await expect.poll(() => currentPreview(page)).toMatchObject({ reducedMotion: true });
});
