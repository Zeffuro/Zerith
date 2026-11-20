import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { mountFixture, openFixture, readFixture, setup, test } from './authoringHelpers.mjs';

const guideName = 'Your First Visual Novel';
const opening = 'Welcome to the studio.';
const revisedOpening = 'Welcome back to the studio.';
const french = 'Bienvenue à l’atelier.';
const button = (page, name) => page.getByRole('button', { name, exact: true });
const tab = (page, name) => page.getByRole('tablist', { name: 'Open files' }).getByRole('tab', { name, exact: true });

async function chooseMenu(page, menu, item) {
    await button(page, menu).click();
    await page.getByRole('menuitem', { name: item }).click();
}

async function readProjectFile(page, root, file) {
    return page.evaluate(async path => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(path), `${root}/${file}`);
}

async function createTutorial(page) {
    const root = await mountFixture(page, {});
    await page.evaluate(async root => {
        const { browserFsAdapter } = await import('/src/services/fs/browserFsAdapter.ts');
        const folder = await browserFsAdapter.getDirectoryHandle(root);
        globalThis.showDirectoryPicker = async () => folder;
    }, root);
    await chooseMenu(page, 'Help', guideName);
    await expect(page.getByRole('heading', { name: 'Create a project', exact: true })).toBeVisible();
    await button(page, 'Create tutorial project').press('Enter');
    const dialog = page.getByRole('dialog', { name: 'New Project', exact: true });
    await expect(dialog.getByRole('radio', { name: /^First VN Tutorial/u })).toHaveAttribute('aria-checked', 'true');
    await button(dialog, 'Browse...').click();
    await button(dialog, 'Create Project').click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Introduce Aria', exact: true })).toBeVisible();
    return root;
}

test('guides a first project through Preview, translation, save and load, and ZIP export', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(60_000);
    await setup(page);
    if (testInfo.project.name === 'chromium-compact') await page.getByRole('combobox', { name: 'Editor Theme' }).selectOption('classicLight');
    const root = await createTutorial(page);
    const guide = page.getByRole('region', { name: guideName, exact: true });
    await test.step('Edit an authored character without reopening the project', async () => {
        await guide.screenshot({ path: testInfo.outputPath('guide-character.png') });
        await button(guide, 'Open characters').click();
        await page.getByLabel('Display Name', { exact: true }).fill('Aria Vale');
        await button(page, 'Apply').click();
        await expect(page.getByText('Saved characters.', { exact: true })).toBeVisible();
        await tab(page, guideName).click();
        await expect(guide.getByRole('status')).toHaveText('Step 2 of 7');
        await button(guide, 'Next').click();
    });
    await test.step('Edit and save the stable greeting line', async () => {
        await button(guide, 'Open Writer scene').click();
        const source = await readProjectFile(page, root, 'scenes/first_vn.zerith');
        const revised = source.replace(opening, revisedOpening);
        const editor = page.locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea:not([readonly])').first();
        await editor.focus();
        await page.keyboard.press('Control+a');
        await editor.evaluate((input, text) => {
            const clipboardData = new DataTransfer();
            clipboardData.setData('text/plain', text);
            input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
        }, revised);
        await page.keyboard.press('Control+s');
        await expect.poll(() => page.evaluate(async () => {
            const { useWorkbenchStore } = await import('/src/store/useWorkbenchStore.ts');
            const current = useWorkbenchStore.getState().activeTab();
            return current?.dirty ? undefined : current?.savedTextContent;
        })).toContain(revisedOpening);
        expect(await readProjectFile(page, root, 'scenes/first_vn.zerith')).toContain(revisedOpening);
        await tab(page, guideName).click();
        await button(guide, 'Next').click();
    });
    await test.step('Preview the saved character and Writer dialogue', async () => {
        await button(guide, 'Open scene for Preview').click();
        await button(page, 'Play Preview').click();
        const preview = page.getByRole('application', { name: /^Game preview/u });
        await expect(preview.getByRole('status')).toHaveText(`Aria Vale: ${revisedOpening}`);
        await preview.focus();
        await page.keyboard.press('Space');
        await button(preview, 'Sketch the room').press('Enter');
        await expect(preview.getByRole('status')).toHaveText('Aria Vale: Start with the light on the desk.');
        await button(page, 'Stop Preview').click();
        await tab(page, guideName).click();
        await button(guide, 'Next').click();
    });
    await test.step('Translate the edited line and verify the guided save', async () => {
        await button(guide, 'Open Localization').click();
        const target = page.getByRole('textbox', { name: 'Translation first_vn:welcome', exact: true });
        await expect(target.locator('..')).toContainText(revisedOpening);
        await page.getByPlaceholder('New locale', { exact: true }).fill('fr');
        await button(page, 'Add locale').click();
        await expect(page.getByRole('combobox', { name: 'Localization locale' })).toHaveValue('fr');
        await target.fill(french);
        await button(page, 'Save Locale').click();
        await expect(page.getByText('Saved fr.', { exact: true })).toBeVisible();
        await tab(page, guideName).click();
        await button(guide, 'Next').click();
        await button(guide, 'Open Playtests').click();
        await page.getByLabel('Playtest name', { exact: true }).fill('Studio choice');
        await page.getByLabel('Starting command', { exact: true }).fill('5');
        await button(page, 'Check save and load').click();
        await expect(page.locator('.zerith-playtests').getByRole('status')).toHaveText('Save and load passed at a choice in “first_vn”.', { timeout: 20_000 });
        await button(guide, 'Next').click();
    });
    await button(guide, 'Open Export Game').click();
    const dialog = page.getByRole('dialog', { name: 'Export Game', exact: true });
    await expect(dialog.getByLabel('Export for')).toHaveValue('itch-html5');
    const download = page.waitForEvent('download');
    await button(dialog, 'Export').click();
    const bytes = unzipSync(await readFile(await (await download).path()));
    expect(bytes['index.html']).toBeDefined();
    expect(Buffer.from(bytes['scenes/first_vn.zerith']).toString()).toContain(revisedOpening);
    expect(Buffer.from(bytes['assets/bgm/studio-loop.wav']).subarray(0, 4).toString()).toBe('RIFF');
    expect(JSON.parse(Buffer.from(bytes['locales/fr.json']).toString()).namespaces.first_vn.welcome).toBe(french);
});

test('applying project settings refreshes the open Localization catalog and keeps the project session', async ({ page }) => {
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(60_000);
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    const scene = 'scene studio\nnamespace studio\naria: "A new saved scene." [lineId="new-greeting", instant=true]\n';
    files['scenes/studio.zerith'] = Buffer.from(scene).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await chooseMenu(page, 'View', 'Localization');
    const row = page.getByRole('textbox', { name: 'Translation studio:new-greeting', exact: true });
    await page.getByPlaceholder('Filter line IDs or text...', { exact: true }).fill('new-greeting');
    await expect(row).toHaveCount(0);

    await button(page, 'game.json').click();
    await button(page, 'Scenes').click();
    await page.getByPlaceholder('scene_key', { exact: true }).fill('studio');
    await page.getByPlaceholder('/scripts/scene.json', { exact: true }).fill('/scenes/studio.zerith');
    await button(page, 'Add').click();
    await button(page, 'General').click();
    await page.getByText('Start Scene', { exact: true }).locator('..').locator('select').selectOption('studio');
    await button(page, 'Apply').click();
    await expect(page.getByText('Saved project settings.', { exact: true })).toBeVisible();
    await expect(tab(page, 'Localization')).toBeVisible();
    await tab(page, 'Localization').click();
    await page.getByPlaceholder('Filter line IDs or text...', { exact: true }).fill('new-greeting');
    await expect(row.locator('..')).toContainText('A new saved scene.');
    expect(JSON.parse(await readProjectFile(page, root, 'game.json')).startScene).toBe('studio');
});

test('leaving the guide cancels a pending character reveal', async ({ page }) => {
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(60_000);
    await setup(page);
    await createTutorial(page);
    await page.evaluate(async () => {
        const { browserFsAdapter } = await import('/src/services/fs/browserFsAdapter.ts');
        const original = browserFsAdapter.readTextFile.bind(browserFsAdapter);
        browserFsAdapter.readTextFile = async path => {
            if (!path.endsWith('/data/characters.json')) return original(path);
            browserFsAdapter.readTextFile = original;
            await new Promise(resolve => { globalThis.releaseTutorialRead = resolve; });
            try { return await original(path); }
            finally { globalThis.tutorialReadComplete = true; }
        };
    });
    await button(page, 'Open characters').click();
    await expect.poll(() => page.evaluate(() => typeof globalThis.releaseTutorialRead)).toBe('function');
    await tab(page, 'first_vn.zerith').click();
    await page.evaluate(() => globalThis.releaseTutorialRead());
    await expect.poll(() => page.evaluate(() => globalThis.tutorialReadComplete)).toBe(true);
    await expect(tab(page, 'first_vn.zerith')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'characters.json')).toHaveCount(0);
});
