import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, setup, test } from './authoringHelpers.mjs';

const descriptions = ['The office lights are off.', 'A note sticks out from under the door.', 'The hall is empty.'];
const commands = [
    'command { "type":"background", "assetUrl":"/assets/office.svg" } # office',
    'command { "type":"sprite", "action":"show", "id":"note", "assetUrl":"/assets/note.svg", "xRatio":0.2, "heightRatio":0.15 } # note',
    'command { "type":"scene_change", "assetUrl":"/assets/hall.svg", "duration":100 } # hall',
];
const original = ['# Keep the stage directions.', 'scene intro', ...commands.slice(0, 2),
    ': "Did you see that?" [lineId="intro.office", instant=true]', commands[2],
    ': "Let’s go." [lineId="intro.hall", instant=true]', ''].join('\r\n');

function fixtureFiles() {
    const image = color => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="72"><rect width="128" height="72" fill="${color}"/></svg>`;
    return Object.fromEntries(Object.entries({
        'game.json': { id: 'visual-descriptions-fixture', schemaVersion: 2, scenes: { intro: '/scenes/intro.zerith' }, startScene: 'intro', title: 'Visual descriptions' },
        'engine.config.json': { accessibility: { captions: true }, audio: { defaultBlipUrl: null }, schemaVersion: 2 },
        'scenes/intro.zerith': original,
        'assets/office.svg': image('#403030'),
        'assets/note.svg': image('#ffffc0'),
        'assets/hall.svg': image('#102045'),
    }).map(([name, value]) => [name, Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64')]));
}

test('authors visual descriptions and announces them in Preview and the exported Player', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const root = await mountFixture(page, fixtureFiles());
    await openFixture(page, root);
    const scenePath = `${root}/scenes/intro.zerith`;
    await page.evaluate(async path => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(path, 'intro.zerith', { forceView: 'timeline' }), scenePath);
    const compact = testInfo.project.name === 'chromium-compact';
    if (compact) await page.getByTitle('Editor Theme', { exact: true }).selectOption('classicLight');
    for (const [descriptionIndex, nodeIndex] of [0, 1, 3].entries()) {
        await dock(page, 'editor');
        await page.locator(`[data-node-path="${nodeIndex}"]`).click({ position: { x: 10, y: 10 } });
        await dock(page, 'inspector');
        if (compact) {
            await page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Inspector' })
                .getByRole('button', { name: 'Maximize tabset', exact: true }).click();
        }
        const input = page.getByRole('textbox', { name: 'Alternative description', exact: true });
        await input.fill(descriptions[descriptionIndex]);
        await expect(input).toHaveValue(descriptions[descriptionIndex]);
        if (nodeIndex === 3) await input.locator('..').screenshot({ path: testInfo.outputPath('alternative-description.png') });
        if (compact) await page.getByRole('button', { name: 'Restore tabset', exact: true }).click();
    }

    const saved = () => page.evaluate(async path => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(path), scenePath);
    expect(await saved()).toBe(original);
    await page.evaluate(async () => (await import('/src/store/actions/globalShortcutActions.ts')).executeGlobalShortcutAction('save'));
    const updated = await saved();
    expect(updated.replace(/,\s*"altText"\s*:\s*"[^"]*"/gu, '')).toBe(original);
    const parsed = await page.evaluate(async text => {
        const { compileSceneDocument } = await import('/src/services/sceneDocuments/reader.ts');
        const { result } = compileSceneDocument('/intro.zerith', text);
        return result.success ? result.scene.commands.filter(command => Object.hasOwn(command, 'altText')).map(command => command.altText) : result.diagnostics;
    }, updated);
    expect(parsed).toEqual(descriptions);

    await dock(page, 'preview');
    const preview = page.getByRole('log', { name: 'Visual descriptions', exact: true });
    await expect(preview).toBeAttached();
    await page.getByTitle('Play Preview', { exact: true }).click();
    await expect.poll(() => preview.locator(':scope > *').allTextContents()).toEqual(descriptions.slice(0, 2));
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return useEngineBridgeStore.getState().engine?.flow.currentPresentationSettled;
    })).toBe(true);
    await page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        void useEngineBridgeStore.getState().engine.flow.playNext();
    });
    await expect.poll(() => preview.locator(':scope > *').allTextContents()).toEqual(descriptions);
    await page.getByTitle('Stop Preview', { exact: true }).click();
    await expect(preview.locator(':scope > *')).toHaveCount(0);

    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const dialog = page.getByRole('dialog', { name: 'Export Game' });
    await dialog.getByLabel('Export for').selectOption('generic-web');
    await dialog.getByText('Advanced', { exact: true }).click();
    await dialog.getByLabel('Base URL').fill('/described-stage/');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const zip = unzipSync(await readFile(await (await downloading).path()));
    expect(Buffer.from(zip['scenes/intro.zerith']).toString('utf8')).toBe(updated);
    const runtime = await page.context().newPage();
    runtime.on('pageerror', error => errors.push(error.message));
    try {
        await runtime.route('**/described-stage/**', route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.slice('/described-stage/'.length)) || 'index.html';
            if (!zip[name]) return route.fulfill({ status: 404 });
            const type = { css: 'text/css', html: 'text/html', js: 'text/javascript', svg: 'image/svg+xml', zerith: 'text/plain' }[name.split('.').at(-1)] ?? 'application/json';
            return route.fulfill({ body: Buffer.from(zip[name]), contentType: type });
        });
        await runtime.goto('http://127.0.0.1:1422/described-stage/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click({ timeout: 10_000 });
        const log = runtime.getByRole('log', { name: 'Visual descriptions', exact: true });
        const disclosure = runtime.locator('summary').filter({ hasText: 'Visual descriptions' });
        const canvas = runtime.getByRole('region', { name: 'Visual descriptions', exact: true });
        const review = async expected => {
            await expect(log).toHaveCount(0);
            await disclosure.focus();
            await runtime.keyboard.press('Enter');
            await expect.poll(() => log.locator(':scope > *').allTextContents()).toEqual(expected);
            await runtime.keyboard.press('Enter');
            await expect(log).toHaveCount(0);
            await canvas.focus();
        };
        const office = runtime.getByRole('status').filter({ hasText: 'Did you see that?' });
        const hall = runtime.getByRole('status').filter({ hasText: 'Let’s go.' });
        await expect(office).toHaveCount(1);
        await review(descriptions.slice(0, 2));
        await runtime.keyboard.press('Space');
        await expect(hall).toHaveCount(1);
        await review(descriptions);
        await runtime.keyboard.press('PageUp');
        await expect(disclosure).toBeHidden();
        await runtime.keyboard.press('Space');
        await review(descriptions.slice(2));
    } finally {
        await runtime.close();
    }
    expect(errors).toEqual([]);
});
