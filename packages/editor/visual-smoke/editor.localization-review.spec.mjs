import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const text = 'A👩‍🚀é';
const initial = `scene intro\nnamespace review\nAlice: "${text}" [lineId="shared",tags=["route"],instant=true]\n: "Empty source" [lineId="empty",instant=true]\ncall conversation\n`;
const other = `scene other\nnamespace review\nBob: "${text}" [lineId="shared",tags=["gentle"],instant=true]\n`;
const input = (page, id) => page.getByRole('textbox', { name: `Translation review:${id}`, exact: true });
const row = (page, id) => input(page, id).locator('..');

async function show(page) {
    await page.evaluate(async () => (await import('/src/services/localizationWorkbench.ts')).openLocalizationWorkbenchTab());
    await dock(page, 'editor');
    await page.getByLabel('Localization locale', { exact: true }).selectOption('fr');
    await page.getByLabel('Localization review filter', { exact: true }).selectOption('all');
    await expect(input(page, 'shared')).toBeVisible();
}

async function prepare(page, conflict = false) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { intro: '/scenes/intro.zerith', other: '/scenes/other.zerith' }, startScene: 'intro', macros: '/macros.json',
        localization: { defaultLocale: 'fr', locales: { fr: '/locales/fr.json' } } }));
    files['scenes/intro.zerith'] = Buffer.from(initial).toString('base64');
    files['scenes/other.zerith'] = Buffer.from(conflict ? other.replace(`"${text}"`, '"Different source"') : other).toString('base64');
    files['macros.json'] = Buffer.from(JSON.stringify({ conversation: [{ instant: true, lineId: 'macro', speaker: '', text: 'Macro source', type: 'dialogue' }] })).toString('base64');
    files['locales/fr.json'] = Buffer.from(JSON.stringify({ locale: 'fr', namespaces: { review: { shared: 'French shared', empty: '' }, 'macro.conversation': { macro: 'Macro FR' } }, translator: { kept: '雪' } })).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await show(page);
    return root;
}

async function bundle(page, root) {
    return JSON.parse(await page.evaluate(async root => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/locales/fr.json`), root));
}

async function save(page) {
    await page.getByRole('button', { name: 'Save Locale', exact: true }).click();
    await expect(page.getByText('Saved fr.', { exact: true })).toBeVisible();
}

async function importJson(page, value) {
    await page.evaluate(value => {
        globalThis.showOpenFilePicker = async () => [{ getFile: () => Promise.resolve(new File([JSON.stringify(value)], 'fr.translator.json', { type: 'application/json' })), kind: 'file', name: 'fr.translator.json' }];
    }, value);
    await page.getByRole('button', { name: 'Import Drafts', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Review JSON import', exact: true });
    await expect(dialog).toBeVisible();
    return dialog;
}

test.beforeEach(async ({ page }) => {
    page.__reviewErrors = [];
    page.on('pageerror', error => page.__reviewErrors.push(error.message));
});
test.afterEach(async ({ page }) => { expect(page.__reviewErrors).toEqual([]); });

test('reviews source hashes, shared speakers, graphemes and empty targets through save, source editing and staged JSON import', async ({ page }) => {
    const root = await prepare(page);
    await expect(row(page, 'shared')).toContainText('Speakers: Alice, Bob');
    await expect(row(page, 'shared')).toContainText('Tags: gentle, route');
    await expect(row(page, 'shared')).toContainText('3 graphemes');
    await expect(row(page, 'empty')).toContainText('Empty translation');
    await expect(page.getByRole('button', { name: 'Fill Missing (0)', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Mark Reviewed (3)', exact: true }).click();
    await expect(row(page, 'shared')).toContainText('reviewed');
    await save(page);
    const first = await bundle(page, root);
    expect(first.sourceHashes.review.shared).toMatch(/^sha256-v1:[a-f0-9]{64}$/u);
    expect(first.namespaces.review.empty).toBe('');
    for (const [name, before] of [['intro', initial], ['other', other]]) {
        await page.evaluate(async ({ root, name }) => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/${name}.zerith`, `${name}.zerith`, { forceView: 'json' }), { root, name });
        await expect.poll(() => page.evaluate(async expected => {
            const resource = performance.getEntriesByType('resource').find(entry => /\/monaco-editor\.js(?:\?|$)/u.test(entry.name));
            if (!resource) return false;
            const api = await import(resource.name);
            return api.editor.getEditors().some(editor => editor.getModel()?.getValue() === expected);
        }, before)).toBe(true);
        await page.locator('.monaco-editor').first().click();
        await page.keyboard.press('Control+a');
        await page.keyboard.insertText(before.replace(`"${text}"`, '"Changed 👩‍🚀"'));
        await page.keyboard.press('Control+s');
        await expect.poll(() => page.evaluate(async () => (await import('/src/store/useWorkbenchStore.ts')).useWorkbenchStore.getState().activeTab()?.dirty)).toBe(false);
    }
    await show(page);
    await expect(row(page, 'shared')).toContainText('needs-review');
    await expect(row(page, 'empty')).toContainText('reviewed');
    await row(page, 'shared').getByRole('button', { name: 'Mark Reviewed', exact: true }).click();
    await save(page);
    const reviewed = await bundle(page, root);
    expect(reviewed.sourceHashes.review.shared).not.toBe(first.sourceHashes.review.shared);
    const incoming = { locale: 'fr', entries: [{ namespace: 'review', lineId: 'shared', value: 'Imported French' }] };
    let dialog = await importJson(page, incoming);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(input(page, 'shared')).toHaveValue('French shared');
    dialog = await importJson(page, incoming);
    await dialog.getByRole('button', { name: 'Apply Drafts', exact: true }).click();
    await expect(input(page, 'shared')).toHaveValue('Imported French');
    expect((await bundle(page, root)).namespaces.review.shared).toBe('French shared');
    await save(page);
    const imported = await bundle(page, root);
    expect(imported.sourceHashes.review.shared).toBeUndefined();
    expect(imported.sourceHashes.review.empty).toBe(first.sourceHashes.review.empty);
    expect(imported.namespaces.review.empty).toBe('');
    expect(imported.translator).toEqual({ kept: '雪' });
    await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
    await openFixture(page, root);
    await show(page);
    await expect(input(page, 'shared')).toHaveValue('Imported French');
    await expect(row(page, 'shared')).toContainText('untracked');
    await expect(row(page, 'empty')).toContainText('reviewed');
});

test('shows conflicting source variants and blocks editing, review and import for their shared identity', async ({ page }) => {
    await prepare(page, true);
    await expect(row(page, 'shared').getByRole('alert')).toContainText('Conflicting source texts');
    await expect(input(page, 'shared')).toBeDisabled();
    await expect(row(page, 'shared')).toContainText(text);
    await expect(row(page, 'shared')).toContainText('Different source');
    await expect(row(page, 'shared').getByRole('button', { name: 'Mark Reviewed', exact: true })).toBeDisabled();
    await page.evaluate(() => {
        globalThis.showOpenFilePicker = async () => [{ getFile: () => Promise.resolve(new File([JSON.stringify({ locale: 'fr', entries: [{ namespace: 'review', lineId: 'shared', value: 'Rejected' }] })], 'conflict.json', { type: 'application/json' })), kind: 'file', name: 'conflict.json' }];
    });
    await page.getByRole('button', { name: 'Import Drafts', exact: true }).click();
    await expect(page.getByText(/Conflicting source ID review:shared/u)).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Review JSON import', exact: true })).toHaveCount(0);
    await expect(input(page, 'shared')).toHaveValue('French shared');
});
