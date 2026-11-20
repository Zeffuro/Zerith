import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const namespace = 'chapter:foyer';
const source = 'Welcome <inside> & listen.\n"Look up" 👩🏽‍🚀';
const translation = 'Bienvenue <ici> & écoutez.\n"Là-haut" 👩🏽‍🚀';
const optionSource = 'Step inside';
const optionTranslation = 'Entrez';
const original = { archived: 'Ancien', blank: 'À effacer', welcome: 'Bonjour' };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (page, id) => page.getByRole('textbox', { name: `Translation ${namespace}:${id}`, exact: true });

async function openLocalization(page) {
    await page.evaluate(async () => (await import('/src/services/localizationWorkbench.ts')).openLocalizationWorkbenchTab());
    await dock(page, 'editor');
    await expect(field(page, 'welcome')).toBeEnabled();
}

async function project(page, testInfo) {
    await setup(page);
    if (testInfo.project.name === 'chromium-compact') await page.getByRole('combobox', { name: 'Editor Theme' }).selectOption('classicLight');
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({
        ...config,
        accessibility: { ...config.accessibility, captions: true },
        audio: { ...config.audio, defaultBlipUrl: null, muted: true },
    }));
    replaceJson(files, 'game.json', manifest => ({
        ...manifest, localization: { defaultLocale: 'fr', locales: { fr: '/locales/fr.json' } }, scenes: { intro: '/scenes/intro.json' }, startScene: 'intro',
    }));
    files['scenes/intro.json'] = Buffer.from(JSON.stringify({ commands: [
        { instant: true, lineId: 'welcome', speaker: '', text: source, type: 'dialogue' },
        { options: [{ label: optionSource, labelId: 'enter', commands: [
            { instant: true, lineId: 'blank', speaker: '', text: 'A deliberate blank', type: 'dialogue' },
            { instant: true, lineId: 'pending', speaker: '', text: 'Untranslated line', type: 'dialogue' },
        ] }], type: 'choice' },
    ], localeNamespace: namespace, schemaVersion: 2 })).toString('base64');
    files['locales/fr.json'] = Buffer.from(JSON.stringify({ locale: 'fr', namespaces: { [namespace]: original }, schemaVersion: 2 })).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await openLocalization(page);
    return root;
}

const readProject = (page, root, file) => page.evaluate(async path => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(path), `${root}/${file}`);
const setFormat = (page, format) => page.getByRole('combobox', { name: 'Translator format' }).selectOption(format);

async function exportFile(page, label, extension) {
    const downloading = page.waitForEvent('download');
    await button(page, `Export ${label}`).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(`fr.translator.${extension}`);
    expect(await download.failure()).toBeNull();
    return readFile(await download.path(), 'utf8');
}

async function importFile(page, label, filename, text) {
    await page.evaluate(({ filename, text }) => {
        globalThis.showOpenFilePicker = async () => [{
            getFile: () => Promise.resolve(new File([text], filename)),
            kind: 'file', name: filename,
        }];
    }, { filename, text });
    await button(page, `Import ${label}`).click();
    return page.getByRole('dialog', { name: `Review ${label} import`, exact: true });
}

async function translateFile(page, format, text) {
    if (format === 'po') {
        expect(text).toContain('msgid "Step inside"\nmsgstr ""');
        expect(text).toContain('msgctxt "z-');
        return text.replace('msgstr "Bonjour"', `msgstr ${JSON.stringify(translation)}`)
            .replace('msgid "Step inside"\nmsgstr ""', 'msgid "Step inside"\nmsgstr "Entrez"')
            .replace(/(msgctxt "[^"]+"\nmsgid "A deliberate blank"\n)msgstr "À effacer"/u, '#. Zerith-Empty-Target\n$1msgstr ""');
    }
    return page.evaluate(({ text, source, translation, optionSource, optionTranslation }) => {
        const xml = new DOMParser().parseFromString(text, 'application/xml');
        const namespace = xml.documentElement.namespaceURI;
        for (const unit of xml.getElementsByTagNameNS(namespace, 'unit')) {
            const segment = unit.getElementsByTagNameNS(namespace, 'segment')[0];
            const sourceText = segment.getElementsByTagNameNS(namespace, 'source')[0].textContent;
            if (sourceText === 'Untranslated line') {
                segment.appendChild(xml.createElementNS(namespace, 'target'));
                continue;
            }
            const value = new Map([[source, translation], [optionSource, optionTranslation], ['A deliberate blank', '']]).get(sourceText);
            if (value === undefined) continue;
            const target = segment.getElementsByTagNameNS(namespace, 'target')[0] ?? segment.appendChild(xml.createElementNS(namespace, 'target'));
            segment.setAttribute('state', 'translated');
            target.textContent = value;
        }
        return new XMLSerializer().serializeToString(xml);
    }, { optionSource, optionTranslation, source, text, translation });
}

for (const [format, label, extension] of [['po', 'PO', 'po'], ['xliff', 'XLIFF', 'xlf']]) {
    test(`${label} downloads, reviews and saves translated dialogue and choices`, async ({ page }, testInfo) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const root = await project(page, testInfo);
        const saved = await readProject(page, root, 'locales/fr.json');
        const scene = await readProject(page, root, 'scenes/intro.json');
        await setFormat(page, format);
        const exported = await exportFile(page, label, extension);
        await testInfo.attach(`translator.${extension}`, { body: exported, contentType: 'text/plain' });
        expect(exported).not.toContain('Ancien');
        expect(exported).toContain('Untranslated line');
        const translated = await translateFile(page, format, exported);
        expect(translated).not.toBe(exported);
        const review = await importFile(page, label, `fr.${extension}`, translated);
        await expect(review).toContainText('3 of 3 entries change');
        await expect(review).toContainText('Skipped 1 entry');
        await expect(review).toContainText('Entrez');
        await expect(field(page, 'welcome')).toHaveValue(original.welcome);
        expect(await readProject(page, root, 'locales/fr.json')).toBe(saved);
        await button(review, 'Cancel').click();
        await expect(field(page, 'welcome')).toHaveValue(original.welcome);

        await importFile(page, label, `fr.${extension}`, translated);
        await button(review, 'Apply Drafts').click();
        await expect(field(page, 'welcome')).toHaveValue(translation);
        await expect(field(page, 'enter')).toHaveValue(optionTranslation);
        await expect(field(page, 'blank')).toHaveValue('');
        expect(await readProject(page, root, 'locales/fr.json')).toBe(saved);
        await button(page, 'Save Locale').click();
        await expect(page.getByText('Saved fr.', { exact: true })).toBeVisible();
        const bundle = JSON.parse(await readProject(page, root, 'locales/fr.json'));
        expect(bundle.namespaces[namespace]).toEqual({ ...original, blank: '', enter: optionTranslation, welcome: translation });
        expect(await readProject(page, root, 'scenes/intro.json')).toBe(scene);

        await page.getByTitle('Use selected locale in preview', { exact: true }).click();
        await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.json`, 'intro.json'), root);
        await dock(page, 'preview');
        await page.getByTitle('Play Preview', { exact: true }).click();
        const preview = page.getByRole('application', { name: /^Game preview/u });
        await expect(preview.getByRole('status')).toContainText(/Bienvenue\s+& écoutez\./u);
        await preview.focus();
        await page.keyboard.press('Space');
        await expect(button(preview, optionTranslation)).toBeVisible();
        expect(errors).toEqual([]);
    });
}

test('XLIFF rejects wrong locale, inline codes, duplicate units, declarations and stale review', async ({ page }, testInfo) => {
    const root = await project(page, testInfo);
    const saved = await readProject(page, root, 'locales/fr.json');
    await setFormat(page, 'xliff');
    const exported = await exportFile(page, 'XLIFF', 'xlf');
    const good = await translateFile(page, 'xliff', exported);
    const unit = good.match(/<unit [\s\S]+?<\/unit>/u)[0];
    for (const [text, error] of [
        [good.replace('trgLang="fr"', 'trgLang="de"'), /Translator file is for de/],
        [good.replace('<source>', '<source><ph id="1"/>'), /Inline XLIFF codes are unsupported/],
        [good.replace('</source>', '</source>stray text'), /XLIFF segments must contain a source/],
        [good.replace('</file>', unit + '</file>'), /Duplicate XLIFF entry/],
        ['<!DOCTYPE xliff>' + good, /entity declarations are unsupported/],
        [good.replace('version="2.0"', 'version="1.2"'), /must use version 2.0/],
    ]) {
        const review = await importFile(page, 'XLIFF', 'invalid.xlf', text);
        await expect(review).toHaveCount(0);
        await expect(page.getByText(error)).toBeVisible();
        expect(await readProject(page, root, 'locales/fr.json')).toBe(saved);
    }

    const cdata = good.replace('<target>Entrez</target>', '<target><![CDATA[<!DOCTYPE html>]]></target>');
    const review = await importFile(page, 'XLIFF', 'fr.xlf', cdata);
    await expect(review).toContainText('<!DOCTYPE html>');
    await button(review, 'Cancel').click();

    await importFile(page, 'XLIFF', 'fr.xlf', good);
    await expect(review).toBeVisible();
    await page.evaluate(async root => {
        const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
        const path = `${root}/scenes/intro.json`;
        const scene = JSON.parse(await fs.readTextFile(path));
        scene.commands[0].text = 'Revised source after review';
        await fs.writeTextFile(path, JSON.stringify(scene));
        if (!await (await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().loadManifest()) throw new Error('Expected source refresh');
    }, root);
    await button(review, 'Apply Drafts').click();
    await expect(page.getByText(/Source changed for chapter:foyer:welcome/u)).toBeVisible();
    await expect(field(page, 'welcome')).toHaveValue(original.welcome);
    expect(await readProject(page, root, 'locales/fr.json')).toBe(saved);
});
