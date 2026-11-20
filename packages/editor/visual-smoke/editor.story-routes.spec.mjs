import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

async function openValidation(page, edit, theme) {
    await setup(page);
    if (theme) await page.getByTitle('Editor Theme', { exact: true }).selectOption(theme.key);
    const files = await readFixture('classic-vn-starter');
    edit(files);
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await dock(page, 'project_validation');
    const maximize = page.locator('.flexlayout__tabset_tabbar_outer').filter({ has: page.getByRole('tab', { name: 'Validation', exact: true }) })
        .getByRole('button', { name: 'Maximize tabset', exact: true });
    if (await maximize.isVisible()) await maximize.click();
    const validate = page.getByRole('button', { name: 'Validate', exact: true });
    await validate.click();
    await expect(page.getByRole('status').filter({ hasText: /^Validation complete/u })).toBeVisible();
    return root;
}

for (const theme of [{ key: 'classic', label: 'Classic' }, { key: 'classicLight', label: 'Classic Light' }]) {
    test(`shows reached choice routes and opens the exact authored source in ${theme.label}`, async ({ page }, testInfo) => {
        const root = await openValidation(page, files => replaceJson(files, 'game.json', manifest => ({
            ...manifest,
            localization: { defaultLocale: 'en', locales: { en: { locale: 'en', namespaces: { 'routes.intro': { stay: '' } } } } },
            macros: {},
            scenes: {
                ending: [{ name: 'ending', type: 'label' }],
                intro: { commands: [
                    { label: 'begin', type: 'goto' },
                    { name: 'skipped', type: 'label' },
                    { options: [{ label: 'Skipped' }], type: 'choice' },
                    { name: 'begin', type: 'label' },
                    { options: [
                        { commands: [{ to: 'ending', type: 'jump' }, { label: 'missing', type: 'goto' }], label: 'Explore', labelId: 'explore' },
                        { commands: [{ assetUrl: '/assets/not-present.png', type: 'background' }], label: 'Stay', labelId: 'stay' },
                    ], type: 'choice' },
                ], localeNamespace: 'routes.intro' },
            },
            startScene: 'intro',
        })), theme);
        const coverage = page.getByText('Story routes from “intro” · 1 of 2 choices reached · Built-in routes checked', { exact: true });
        await expect(coverage).toBeVisible();
        await expect(page.getByText('Unreachable label “skipped”', { exact: true })).toBeVisible();
        await expect(page.getByText('Unreachable choice', { exact: true })).toBeVisible();
        await expect(page.getByText('Route references missing file “/assets/not-present.png”', { exact: true })).toBeVisible();
        const missingLabel = page.getByText('Route reaches missing label “missing”', { exact: true });
        await expect(missingLabel).toBeVisible();
        await expect(page.getByText('intro @ 4.options.0.commands.1 · Runs in “ending” · From “intro” → intro @ 4.options.0 “Explore”', { exact: true })).toBeVisible();
        await expect(page.getByText('Route is missing en text for “stay”', { exact: true })).toHaveCount(0);
        await missingLabel.scrollIntoViewIfNeeded();
        await coverage.locator('..').screenshot({ path: testInfo.outputPath('story-routes.png') });

        await page.getByPlaceholder('Filter validation rows...').fill('Route is missing en text for “explore”');
        await expect(page.getByText('Route is missing en text for “explore”', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Source', exact: true }).click();
        await expect.poll(() => page.evaluate(async root => {
            const { useWorkbenchStore } = await import('/src/store/useWorkbenchStore.ts');
            const workbench = useWorkbenchStore.getState();
            const tab = workbench.tabs.find(tab => tab.id === workbench.activeTabId);
            return tab?.path === `${root}/game.json` && tab.jsonSelectionPath;
        }, root)).toEqual(['scenes', 'intro', 'commands', 4, 'options', 0]);
    });
}

test('reports unverified routes when the saved catalog cannot start in Player', async ({ page }) => {
    await openValidation(page, files => {
        replaceJson(files, 'game.json', manifest => ({ ...manifest, macros: {}, scenes: { intro: '/scenes/intro.json' }, startScene: 'intro' }));
        replaceJson(files, 'scenes/intro.json', () => [{ type: 'background' }, { options: [{ label: 'Continue' }], type: 'choice' }]);
    });
    await expect(page.getByText('Story routes from “intro” · Check unavailable', { exact: true })).toBeVisible();
    await expect(page.getByText('Story route check unavailable', { exact: true })).toBeVisible();
    await expect(page.getByText('No validation issues found.', { exact: true })).toHaveCount(0);
});
