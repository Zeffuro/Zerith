import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile, writeFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, setup, test } from './authoringHelpers.mjs';

const caption = 'Stage note for {location}';
const scene = [
    'scene intro', 'set location = "the east wing"',
    'command {"type":"background","assetUrl":"/assets/stage.svg"}',
    ': "Ready for the shot." [instant=true]', 'call focus_east',
    'call stage_caption', 'call insert_image', 'call close_scene',
    ': "The composition finished." [instant=true]',
].join('\n') + '\n';

const originalMacros = {
    $schema: 'zerith/macros',
    original_beat: [{ duration: 15, type: 'wait' }],
};

function fixtureFiles() {
    const image = color => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="72"><rect width="128" height="72" fill="${color}"/></svg>`;
    return Object.fromEntries(Object.entries({
        'game.json': {
            macros: '/data/macros.json', schemaVersion: 2, scenes: { intro: '/scenes/intro.zerith' },
            startScene: 'intro', title: 'Composition Check',
        },
        'engine.config.json': {
            accessibility: { captions: true, reducedMotion: false }, audio: { defaultBlipUrl: null },
            display: { height: 720, width: 1280 }, schemaVersion: 2,
        },
        'data/macros.json': originalMacros,
        'scenes/intro.zerith': scene,
        'assets/stage.svg': `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="72"><rect width="128" height="72" fill="#0000ff"/><rect x="75" width="53" height="72" fill="#ff0000"/></svg>`,
        'assets/insert.svg': image('#22dd22'),
        'assets/ending.svg': image('#ffcc00'),
    }).map(([name, value]) => [name, Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64')]));
}

test('creates editable composition macros and plays them in Preview and the exported Player', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const root = await mountFixture(page, fixtureFiles());
    await openFixture(page, root);
    const macrosPath = `${root}/data/macros.json`;
    const open = (path, view) => page.evaluate(async ({ path, view }) => {
        const { openProjectEntry } = await import('/src/services/openProjectEntry/index.ts');
        return openProjectEntry(path, path.split('/').at(-1), { forceView: view });
    }, { path, view });
    const read = path => page.evaluate(async path => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(path), path);
    const readMacros = async () => JSON.parse(await read(macrosPath));

    await open(macrosPath, 'timeline');
    await dock(page, 'editor');
    if (testInfo.project.name === 'chromium-compact') {
        await page.getByTitle('Editor Theme', { exact: true }).selectOption('classicLight');
    }
    const presetButton = page.getByRole('button', { name: 'Composition presets…', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Composition presets', exact: true });
    await presetButton.click();
    await expect(dialog.getByLabel('Preset').locator('option')).toHaveCount(13);
    await dialog.getByLabel('Macro name').fill('original_beat');
    await dialog.getByRole('button', { name: 'Create macro', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveText('A macro with this name already exists.');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(presetButton).toBeFocused();
    expect(await readMacros()).toEqual(originalMacros);

    const create = async (id, name, values) => {
        await presetButton.click();
        await dialog.getByLabel('Preset').selectOption(id);
        await dialog.getByLabel('Macro name').fill(name);
        for (const [label, value] of values) await dialog.getByLabel(label, { exact: typeof label === 'string' }).fill(value);
        if (id === 'camera-focus') await dialog.screenshot({ path: testInfo.outputPath('composition-presets.png') });
        await dialog.getByRole('button', { name: 'Create macro', exact: true }).click();
        await expect(dialog).toHaveCount(0);
    };
    await create('camera-focus', 'focus_east', [
        ['Focal point X', '0.75'], ['Focal point Y', '0.5'], ['Zoom factor', '2'], ['Travel each way (ms)', '180'], ['Hold (ms)', '2100'],
    ]);
    await create('caption', 'stage_caption', [['Text', caption], ['Display time (ms)', '2200']]);
    await create('cut-in', 'insert_image', [['Cut-in image', '/assets/insert.svg'], [/Cut-in sprite ID/u, 'cue_insert'], ['Hold (ms)', '3000']]);
    await create('scene-transition', 'close_scene', [['New background', '/assets/ending.svg'], ['Fade out (ms)', '50'], ['Fade in (ms)', '50']]);
    expect(await readMacros()).toEqual(originalMacros);
    const macrosDirty = () => page.evaluate(async path =>
        (await import('/src/store/storeBootstrap.ts')).useProjectStore.getState().isFileDirty(path), macrosPath);
    await expect.poll(macrosDirty).toBe(true);
    await page.keyboard.press('Control+s');
    await expect.poll(macrosDirty).toBe(false);
    expect(Object.keys(await readMacros())).toEqual([
        '$schema', 'original_beat', 'focus_east', 'stage_caption', 'insert_image', 'close_scene',
    ]);
    const saved = {
        ...originalMacros,
        focus_east: [{ duration: 180, hold: 2100, motion: 'ease', type: 'camera', xRatio: 0.75, yRatio: 0.5, zoom: 2 }],
        stage_caption: [{ duration: 2200, style: 'caption', text: caption, type: 'screen_text' }],
        insert_image: [
            { action: 'show', anchorX: 0.5, anchorY: 0.5, assetUrl: '/assets/insert.svg', duration: 140, fit: 'contain',
                heightRatio: 0.72, id: 'cue_insert', transition: 'fade', type: 'sprite', widthRatio: 0.72, xRatio: 0.5, yRatio: 0.5, zIndex: 1000 },
            { duration: 3000, type: 'wait' },
            { action: 'hide', duration: 140, id: 'cue_insert', transition: 'fade', type: 'sprite' },
        ],
        close_scene: [
            { action: 'fade_out', duration: 50, type: 'transition' }, { assetUrl: '/assets/ending.svg', type: 'background' },
            { action: 'fade_in', duration: 50, type: 'transition' },
        ],
    };
    expect(await readMacros()).toEqual(saved);
    const scenePath = `${root}/scenes/intro.zerith`;
    expect(await read(scenePath)).toBe(scene);
    await open(scenePath);
    await dock(page, 'preview');
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return useEngineBridgeStore.getState().engine?.scenes.getTemplate('focus_east')?.[0]?.type;
    })).toBe('camera');
    await page.getByTitle('Play Preview', { exact: true }).click();
    const preview = () => page.evaluate(async () => {
        const engine = (await import('/src/store/useEngineBridgeStore.ts')).useEngineBridgeStore.getState().engine;
        return {
            scale: engine.display.getLayer('background').scale.x, uiScale: engine.display.getLayer('ui').scale.x,
            screenText: engine.display.getLayer('ui').children.flatMap(panel => panel.children.map(child => child.text)),
            settled: engine.flow.currentPresentationSettled, sprites: Object.keys(engine.stateManager.system.sprites ?? {}),
            text: engine.stateManager.system.dialogue?.text,
        };
    });
    const expectPreview = () => expect.poll(preview, { intervals: [100], timeout: 10_000 });
    await expectPreview().toMatchObject({ scale: 1, settled: true, text: 'Ready for the shot.' });
    await page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        void useEngineBridgeStore.getState().engine.flow.playNext();
    });
    await expectPreview().toMatchObject({ scale: 2, uiScale: 1 });
    await expectPreview().toMatchObject({ scale: 1, screenText: expect.arrayContaining(['Stage note for the east wing']) });
    await expectPreview().toMatchObject({ scale: 1, sprites: ['cue_insert'], uiScale: 1 });
    await expectPreview().toMatchObject({ scale: 1, settled: true, sprites: [], text: 'The composition finished.' });
    await page.getByTitle('Stop Preview', { exact: true }).click();

    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const exportDialog = page.getByRole('dialog', { name: 'Export Game' });
    await exportDialog.getByLabel('Export for').selectOption('generic-web');
    await exportDialog.getByText('Advanced', { exact: true }).click();
    await exportDialog.getByLabel('Base URL').fill('/composition-check/');
    const downloading = page.waitForEvent('download');
    await exportDialog.getByRole('button', { name: 'Export', exact: true }).click();
    const zip = unzipSync(await readFile(await (await downloading).path()));
    const compiled = JSON.parse(Buffer.from(zip['zerith.content.json']).toString('utf8'));
    expect(compiled.assets.byScene.intro.textures).toEqual(expect.arrayContaining(['/assets/stage.svg', '/assets/insert.svg', '/assets/ending.svg']));
    const runtime = await page.context().newPage();
    runtime.on('pageerror', error => errors.push(error.message));
    try {
        await runtime.route('**/composition-check/**', route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.slice('/composition-check/'.length)) || 'index.html';
            if (!zip[name]) return route.fulfill({ status: 404 });
            const type = { css: 'text/css', html: 'text/html', js: 'text/javascript', svg: 'image/svg+xml' }[name.split('.').at(-1)] ?? 'application/json';
            return route.fulfill({ body: Buffer.from(zip[name]), contentType: type });
        });
        await runtime.clock.install();
        await runtime.goto('http://127.0.0.1:1422/composition-check/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click({ timeout: 10_000 });
        const canvas = runtime.locator('#game-canvas');
        await expect(runtime.getByRole('status').filter({ hasText: 'Ready for the shot.' })).toHaveCount(1);
        const expectFrame = async (rgb, name) => {
            let frame;
            await expect.poll(async () => {
                if (name) await runtime.clock.fastForward(250);
                frame = await canvas.screenshot();
                return centerPixel(runtime, frame);
            }, { intervals: [100], timeout: 15_000 }).toEqual(rgb);
            if (name) await writeFile(testInfo.outputPath(name), frame);
        };
        await expectFrame([0, 0, 255]);
        // Step through the transient shots so screenshot latency cannot consume a hold.
        await runtime.clock.pauseAt(await runtime.evaluate(() => Date.now() + 5_000));
        await runtime.keyboard.press('Space');
        await expectFrame([255, 0, 0], 'camera-focus.png');
        const caption = runtime.getByRole('status').filter({ hasText: 'Stage note for the east wing' });
        await expect.poll(async () => {
            await runtime.clock.fastForward(350);
            return caption.count();
        }, { timeout: 10_000, intervals: [50] }).toBe(1);
        await runtime.clock.fastForward(2_200);
        await expectFrame([34, 221, 34], 'cut-in.png');
        await runtime.clock.resume();
        await expect(runtime.getByRole('status').filter({ hasText: 'The composition finished.' })).toHaveCount(1, { timeout: 10_000 });
        await expectFrame([255, 204, 0]);
    } finally {
        await runtime.close();
    }
    expect(errors).toEqual([]);
});

async function centerPixel(page, frame) {
    const png = frame.toString('base64');
    return page.evaluate(async png => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const context = new OffscreenCanvas(1, 1).getContext('2d');
        context.drawImage(image, Math.floor(image.width / 2), Math.floor(image.height / 2), 1, 1, 0, 0, 1, 1);
        image.close();
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    }, png);
}
