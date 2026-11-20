import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const source = 'scene intro\nnamespace all\n# Preserve this comment\n: "Hello {name} 👩‍👩‍👦" [lineId="greeting",instant=true]\ncall conversation\n';
const macro = { conversation: [{ commands: [{ instant: true, lineId: 'nested', speaker: '', text: 'Macro text', type: 'dialogue' }], type: 'block' }] };
const fsText = (page, path) => page.evaluate(async path => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(path), path);

async function showLocalization(page) {
    await page.evaluate(async () => (await import('/src/services/localizationWorkbench.ts')).openLocalizationWorkbenchTab());
    await dock(page, 'editor');
}

async function prepare(page) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { intro: '/scenes/intro.zerith' }, startScene: 'intro', macros: '/macros.json',
        localization: { defaultLocale: 'fr', locales: { fr: '/locales/fr.json' } } }));
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { ...config.accessibility, reducedMotion: true, typewriterSpeedMultiplier: 0 }, audio: { ...config.audio, muted: true, defaultBlipUrl: null } }));
    files['scenes/intro.zerith'] = Buffer.from(source).toString('base64');
    files['macros.json'] = Buffer.from(JSON.stringify(macro)).toString('base64');
    files['locales/fr.json'] = Buffer.from(JSON.stringify({ locale: 'fr', namespaces: { all: { greeting: '' } } })).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    return root;
}

test('creates and previews a grapheme-safe testing locale through reopen while preserving sources and default', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const root = await prepare(page);
    const baselineManifest = JSON.parse(await fsText(page, `${root}/game.json`));
    const baselineLocale = await fsText(page, `${root}/locales/fr.json`);
    await showLocalization(page);
    await page.getByText('Pseudo-localization testing', { exact: true }).click();
    await page.getByLabel('New pseudo locale ID', { exact: true }).fill('qps-layout');
    await page.getByLabel('Pseudo locale expansion percent', { exact: true }).fill('50');
    await page.getByRole('button', { name: 'Create Pseudo Locale', exact: true }).click();
    await expect(page.getByLabel('Localization locale', { exact: true })).toHaveValue('qps-layout');
    const manifest = JSON.parse(await fsText(page, `${root}/game.json`));
    expect(manifest.localization.defaultLocale).toBe('fr');
    expect(manifest.localization.locales.fr).toEqual(baselineManifest.localization.locales.fr);
    const localePath = `${root}/${manifest.localization.locales['qps-layout'].replace(/^\//u, '')}`;
    const pseudo = JSON.parse(await fsText(page, localePath));
    expect(pseudo.namespaces.all.greeting).toContain('{name} 👩‍👩‍👦');
    expect(pseudo.namespaces.all.greeting).not.toContain('Hello');
    expect(pseudo.namespaces.all.greeting).toContain('~');
    expect(pseudo.namespaces['macro.conversation'].nested).not.toBe('Macro text');
    expect(pseudo.sourceHashes).toBeUndefined();
    await page.getByLabel('Localization namespace filter', { exact: true }).selectOption('all');
    await expect(page.getByRole('textbox', { name: 'Translation all:greeting', exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Translation macro.conversation:nested', exact: true })).toHaveCount(0);
    await page.getByLabel('Localization namespace filter', { exact: true }).selectOption('');
    await expect(page.getByRole('textbox', { name: 'Translation macro.conversation:nested', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Create Pseudo Locale', exact: true }).click();
    await expect(page.getByText('Locale qps-layout conflicts with existing locale qps-layout or its filename.', { exact: true })).toBeVisible();
    expect(await fsText(page, localePath)).toBe(JSON.stringify(pseudo, undefined, 4));
    await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
    await openFixture(page, root);
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith'), root);
    await dock(page, 'preview');
    await expect.poll(() => page.evaluate(async () => Boolean((await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine))).toBe(true);
    await page.locator('label[title="Preview locale"] select').selectOption({ label: 'qps-layout' });
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expect.poll(() => page.evaluate(async () => (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine?.stateManager.system.dialogue?.text)).toContain('Ĥ');
    expect(await fsText(page, `${root}/scenes/intro.zerith`)).toBe(source);
    expect(JSON.parse(await fsText(page, `${root}/macros.json`))).toEqual(macro);
    expect(await fsText(page, `${root}/locales/fr.json`)).toBe(baselineLocale);
    expect(errors).toEqual([]);
});

test('validates nested macro translations, accepts an own empty target, and opens the actual macro source', async ({ page }) => {
    const root = await prepare(page);
    await dock(page, 'project_validation');
    await page.getByRole('button', { name: 'Validate', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: /^Validation complete/u })).toBeVisible();
    await expect(page.getByText('Missing fr text: all:greeting', { exact: true })).toHaveCount(0);
    const title = page.getByText('Missing fr text: macro.conversation:nested', { exact: true });
    await expect(title).toBeVisible();
    await title.locator('..').locator('..').locator('..').getByRole('button', { name: 'Source', exact: true }).click();
    await dock(page, 'editor');
    await expect.poll(() => page.evaluate(async () => {
        const tab = (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().activeTab();
        return { path: tab?.path, selection: tab?.jsonSelectionPath };
    })).toEqual({ path: `${root}/macros.json`, selection: ['conversation', '0', 'commands', '0'] });
    expect(JSON.parse(await fsText(page, `${root}/macros.json`))).toEqual(macro);
});
