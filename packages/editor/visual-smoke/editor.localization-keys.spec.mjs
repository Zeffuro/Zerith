import { expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const originals = ['Left translation', 'Right translation', 'Own translation'];
const updates = ['Left updated 🐈', 'Right updated', 'Own updated'];
const sources = ['Left source', 'Right source', 'Own source'];

async function show(page) {
    await page.evaluate(async () => (await import('/src/services/localizationWorkbench.ts')).openLocalizationWorkbenchTab());
    const restore = page.getByRole('button', { name: 'Restore tabset', exact: true });
    if (await restore.count()) await restore.click();
    await dock(page, 'editor');
    await page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Editor' }).getByRole('button', { name: 'Maximize tabset', exact: true }).click();
    await expect(page.getByRole('combobox', { name: 'Localization locale', exact: true })).toHaveValue('__proto__');
}

function input(page, source) {
    return page.getByText(source, { exact: true }).locator('xpath=ancestor::div[textarea][1]').getByRole('textbox');
}

test('keeps colon-pair identities independent and preserves own special locale keys through CSV, save and reload', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config, audio: { ...config.audio, defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, scenes: { left: '/scenes/left.json', right: '/scenes/right.json', own: '/scenes/own.json' }, startScene: 'left',
        localization: JSON.parse('{"defaultLocale":"__proto__","locales":{"__proto__":"/locales/own.json"}}') }));
    for (const [index, [name, namespace, lineId]] of [['left', 'a:b', 'c'], ['right', 'a', 'b:c'], ['own', '__proto__', 'constructor']].entries()) {
        files[`scenes/${name}.json`] = Buffer.from(JSON.stringify({ localeNamespace: namespace, commands: [{ type: 'dialogue', speaker: '', lineId, text: sources[index], instant: true }] })).toString('base64');
    }
    files['locales/own.json'] = Buffer.from('{"$schema":"zerith/locale","locale":"__proto__","schemaVersion":2,"namespaces":{"a:b":{"c":"Left translation"},"a":{"b:c":"Right translation"},"__proto__":{"constructor":"Own translation"}},"__proto__":{"keep":[1,2]}}').toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await show(page);
    for (const [index, source] of sources.entries()) {
        await expect(input(page, source)).toHaveValue(originals[index]);
        await input(page, source).fill(updates[index]);
    }
    for (const [index, source] of sources.entries()) await expect(input(page, source)).toHaveValue(updates[index]);
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
    const csv = await readFile(await (await downloading).path(), 'utf8');
    expect(csv).toContain('"__proto__","a:b","c"');
    expect(csv).toContain('"__proto__","a","b:c"');
    expect(csv).toContain('"__proto__","__proto__","constructor"');
    for (const [index, source] of sources.entries()) await input(page, source).fill(originals[index]);
    await page.evaluate(csv => {
        globalThis.showOpenFilePicker = async () => [{ getFile: async () => new File([csv], 'own.csv', { type: 'text/csv' }), kind: 'file', name: 'own.csv' }];
    }, csv);
    await page.getByRole('button', { name: 'Import CSV', exact: true }).click();
    const review = page.getByRole('dialog', { name: 'Review CSV import', exact: true });
    await expect(review).toContainText('3 of 3 entries change');
    await review.getByRole('button', { name: 'Apply Drafts', exact: true }).click();
    for (const [index, source] of sources.entries()) await expect(input(page, source)).toHaveValue(updates[index]);
    await page.getByRole('button', { name: 'Save Locale', exact: true }).click();
    await expect(page.getByText('Saved __proto__.', { exact: true })).toBeVisible();
    const saved = JSON.parse(await page.evaluate(async root => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/locales/own.json`), root));
    expect(saved.namespaces['a:b'].c).toBe(updates[0]);
    expect(saved.namespaces.a['b:c']).toBe(updates[1]);
    expect(Object.hasOwn(saved.namespaces, '__proto__')).toBe(true);
    expect(saved.namespaces.__proto__.constructor).toBe(updates[2]);
    expect(Object.hasOwn(saved, '__proto__')).toBe(true);
    expect(saved.__proto__).toEqual({ keep: [1, 2] });
    expect(await page.evaluate(() => Object.prototype.constructor === Object && !Object.hasOwn(Object.prototype, 'b:c'))).toBe(true);
    await page.evaluate(async () => (await import('/src/store/actions/projectOpenActions.ts')).closeProject());
    await openFixture(page, root);
    await show(page);
    for (const [index, source] of sources.entries()) await expect(input(page, source)).toHaveValue(updates[index]);
    expect(errors).toEqual([]);
});
