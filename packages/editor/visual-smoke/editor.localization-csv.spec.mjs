import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const sourceText = 'Source, "café"\n次の行 👩🏽‍🚀';
const lineLabel = 'Translation csv:line';
const quoteLabel = 'Translation csv:quote';
const original = { line: 'Bonjour', quote: "'Saved literal" };
const csvHeaders = 'locale,namespace,lineId,kind,sourceText,value,status,literalEncoding';

async function project(page) {
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, audio: { ...config.audio, defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, localization: { defaultLocale: 'fr', locales: { fr: '/locales/fr.json' } }, scenes: { intro: '/scenes/intro.json' }, startScene: 'intro' }));
    files['scenes/intro.json'] = Buffer.from(JSON.stringify({ commands: [
        { lineId: 'line', speaker: '', text: sourceText, type: 'dialogue' },
        { lineId: 'quote', speaker: '', text: 'Literal source', type: 'dialogue' },
    ], localeNamespace: 'csv', schemaVersion: 2 })).toString('base64');
    files['locales/fr.json'] = Buffer.from(JSON.stringify({ $schema: 'zerith/locale', locale: 'fr', namespaces: { csv: original }, schemaVersion: 2 }, undefined, 2)).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await show(page);
    return root;
}

async function show(page) {
    await page.evaluate(async () => (await import('/src/services/localizationWorkbench.ts')).openLocalizationWorkbenchTab());
    await dock(page, 'editor');
    await expect(page.getByRole('textbox', { name: lineLabel, exact: true })).toBeEnabled();
}

async function bytes(page, root) {
    return page.evaluate(async root => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/locales/fr.json`), root);
}

async function importCsv(page, text) {
    await page.evaluate(text => {
        globalThis.showOpenFilePicker = async () => [{
            getFile: () => Promise.resolve(new File([text], 'fr.translator.csv', { type: 'text/csv' })),
            kind: 'file', name: 'fr.translator.csv',
        }];
    }, text);
    await page.getByRole('button', { name: 'Import CSV', exact: true }).click();
    return page.getByRole('dialog', { name: 'Review CSV import', exact: true });
}

function translatorCsv(value) {
    const row = ['fr', 'csv', 'line', 'dialogue', sourceText, value, 'translated', 'plain'];
    return `${csvHeaders}\r\n${row.map(cell => `"${cell.replaceAll('"', '""')}"`).join(',')}\r\n`;
}

test.describe('localization CSV workflow', () => {
    test.beforeEach(async ({ page }) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.__csvErrors = errors;
        await setup(page);
    });
    test.afterEach(async ({ page }) => { expect(page.__csvErrors).toEqual([]); });

    test('downloads and reimports multiline Unicode and spreadsheet literals, then saves and reopens', async ({ page }) => {
        const root = await project(page);
        const initialBytes = await bytes(page, root);
        const line = page.getByRole('textbox', { name: lineLabel, exact: true });
        const quote = page.getByRole('textbox', { name: quoteLabel, exact: true });
        const translated = '=1+2\n更新, "café" 👩🏽‍🚀';
        await line.fill(translated);
        await quote.fill("'Literal translation");
        const downloading = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
        const download = await downloading;
        expect(download.suggestedFilename()).toBe('fr.translator.csv');
        expect(await download.failure()).toBeNull();
        const csv = await readFile(await download.path(), 'utf8');
        expect(csv).toContain('"locale","namespace","lineId","kind","sourceText","value","status","literalEncoding"\r\n');
        expect(csv).toContain('"Source, ""café""\n次の行 👩🏽‍🚀"');
        expect(csv).toContain('"\'=1+2\n更新, ""café"" 👩🏽‍🚀"');
        expect(csv).toContain('"\'\'Literal translation"');
        expect(csv).toContain('"apostrophe-v1"');
        expect(await bytes(page, root)).toBe(initialBytes);

        await line.fill(original.line);
        await quote.fill(original.quote);
        const review = await importCsv(page, `\uFEFF${csv}`);
        await expect(review).toContainText('2 of 2 entries change');
        await expect(review).toContainText(translated);
        await expect(line).toHaveValue(original.line);
        await expect(quote).toHaveValue(original.quote);
        expect(await bytes(page, root)).toBe(initialBytes);
        await review.getByRole('button', { name: 'Apply Drafts', exact: true }).click();
        await expect(review).toHaveCount(0);
        await expect(line).toHaveValue(translated);
        await expect(quote).toHaveValue("'Literal translation");
        expect(await bytes(page, root)).toBe(initialBytes);
        await page.getByRole('button', { name: 'Save Locale', exact: true }).click();
        await expect(page.getByText('Saved fr.', { exact: true })).toBeVisible();
        expect(JSON.parse(await bytes(page, root)).namespaces.csv).toEqual({ line: translated, quote: "'Literal translation" });

        await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
        await openFixture(page, root);
        await show(page);
        await expect(line).toHaveValue(translated);
        await expect(quote).toHaveValue("'Literal translation");
        expect(await page.evaluate(async () => [...(await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().dirtyFiles])).toEqual([]);
    });

    test('rejects source changes made after review without overwriting translations', async ({ page }) => {
        const root = await project(page);
        const initialBytes = await bytes(page, root);
        const review = await importCsv(page, translatorCsv('Imported translation'));
        await expect(review).toContainText('1 of 1 entries change');
        await page.evaluate(async root => {
            const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
            const { useProjectStore } = await import('/src/store/storeBootstrap.ts');
            const path = `${root}/scenes/intro.json`;
            const scene = JSON.parse(await fs.readTextFile(path));
            scene.commands[0].text = 'Source revised after CSV review';
            await fs.writeTextFile(path, JSON.stringify(scene));
            if (!await useProjectStore.getState().loadManifest()) throw new Error('Expected source refresh');
        }, root);
        await review.getByRole('button', { name: 'Apply Drafts', exact: true }).click();
        await expect(review).toHaveCount(0);
        await expect(page.getByText('Source changed for csv:line. Export a fresh file before importing.', { exact: true })).toBeVisible();
        await expect(page.getByRole('textbox', { name: lineLabel, exact: true })).toHaveValue(original.line);
        expect(await bytes(page, root)).toBe(initialBytes);
        expect(await page.evaluate(async () => [...(await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().dirtyFiles])).toEqual([]);
    });

    test('rejects draft changes made after review and retains the newer unsaved translation', async ({ page }) => {
        const root = await project(page);
        const initialBytes = await bytes(page, root);
        const review = await importCsv(page, translatorCsv('Imported translation'));
        await expect(review).toContainText('1 of 1 entries change');
        await page.evaluate(async () => {
            const { editLocalizationDraft } = await import('/src/services/localizationDrafts.ts');
            editLocalizationDraft('fr', bundle => ({ ...bundle, namespaces: { ...bundle.namespaces, csv: { ...bundle.namespaces.csv, line: 'Newer manual translation' } } }));
        });
        await review.getByRole('button', { name: 'Apply Drafts', exact: true }).click();
        await expect(review).toHaveCount(0);
        await expect(page.getByText('Locale editor changed while reviewing this file. Import it again.', { exact: true })).toBeVisible();
        await expect(page.getByRole('textbox', { name: lineLabel, exact: true })).toHaveValue('Newer manual translation');
        expect(await bytes(page, root)).toBe(initialBytes);
        expect(await page.evaluate(async () => [...(await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().dirtyFiles])).toEqual([`${root}/locales/fr.json`]);
    });

    test('rejects malformed CSV without opening a review or changing saved bytes', async ({ page }) => {
        const root = await project(page);
        const initialBytes = await bytes(page, root);
        const review = await importCsv(page, 'namespace,lineId,value\r\ncsv,line,Invalid import');
        await expect(page.getByText(/^CSV headers must contain exactly:/)).toBeVisible();
        await expect(review).toHaveCount(0);
        await expect(page.getByRole('textbox', { name: lineLabel, exact: true })).toHaveValue(original.line);
        expect(await bytes(page, root)).toBe(initialBytes);
        expect(await page.evaluate(async () => [...(await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().dirtyFiles])).toEqual([]);
    });
});
