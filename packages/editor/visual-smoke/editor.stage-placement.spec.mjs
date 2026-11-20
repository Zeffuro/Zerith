import { expect } from '@playwright/test';
import path from 'node:path';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

test.beforeEach(async ({ page }) => { await setup(page); });

async function readMacroPlacementFixture() {
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'engine.config.json', config => ({ ...config,
        accessibility: { ...config.accessibility, reducedMotion: true, typewriterSpeedMultiplier: 0 },
    }));
    return files;
}

async function placementFixture(page, maximizePreview = true, staticText = false) {
    const files = await readFixture('classic-vn-starter');
    if (staticText) replaceJson(files, 'engine.config.json', config => ({ ...config,
        accessibility: { ...config.accessibility, reducedMotion: true, typewriterSpeedMultiplier: 0 },
    }));
    replaceJson(files, 'scenes/intro.json', scene => ({ ...scene, commands: [
        { action: 'show', id: 'aria', pose: 'normal', scaleX: 1, scaleY: 1, type: 'sprite', x: 400, y: 700 },
        { action: 'show', id: 'cove', pose: 'normal', scaleX: 1, scaleY: 1, type: 'sprite', x: 900, y: 700 },
        scene.commands.find(command => command.type === 'dialogue'),
    ] }));
    replaceJson(files, 'scenes/chapter_one.json', scene => ({ ...scene, commands: [
        { action: 'show', id: 'aria', pose: 'normal', type: 'sprite', x: 200 }, scene.commands.find(command => command.type === 'dialogue'),
    ] }));
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await page.evaluate(async root => {
        const { openProjectEntry } = await import('/src/services/openProjectEntry/index.ts');
        const { useEditorStore } = await import('/src/store/useEditorStore.ts');
        await openProjectEntry(`${root}/scenes/intro.json`, 'intro.json');
        useEditorStore.getState().triggerPlay();
    }, root);
    await dock(page, 'preview');
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return useEngineBridgeStore.getState().engine?.display.getLayer('sprites').children.filter(child => child.label.startsWith('zerith-sprite:')).length;
    })).toBe(2);
    const maximize = page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Preview' }).getByRole('button', { name: 'Maximize tabset', exact: true });
    if (maximizePreview && await maximize.count()) await maximize.click();
    await page.getByRole('button', { name: 'Place characters', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Place aria', exact: true })).toBeVisible();
    return root;
}

async function source(page) {
    return page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const sprite = useEngineBridgeStore.getState().engine.display.getLayer('sprites').children.find(child => child.label === 'zerith-sprite:aria');
        return { command: useScriptStore.getState().rootScript[0], live: { scale: sprite.scale.y, x: sprite.x, y: sprite.y, zIndex: sprite.zIndex } };
    });
}

test('places a real character, snaps once, supports undo and writes scale and layer', async ({ page }, info) => {
    const root = await placementFixture(page);
    const box = page.getByRole('button', { name: 'Place aria', exact: true });
    const bounds = await box.boundingBox();
    const start = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 31, start.y - 17);
    await page.mouse.up();
    await expect.poll(async () => (await source(page)).command.x).not.toBe(400);
    const placed = await source(page);
    expect(placed.command.x % 16).toBe(0);
    expect(placed.command.y % 16).toBe(0);
    expect(placed.live.x).toBe(placed.command.x);
    await page.evaluate(async () => { const { useScriptStore } = await import('/src/store/storeBootstrap.ts'); useScriptStore.getState().undo(); });
    await expect.poll(async () => (await source(page)).live.x).toBe(400);
    await page.evaluate(async () => { const { useScriptStore } = await import('/src/store/storeBootstrap.ts'); useScriptStore.getState().redo(); });
    await expect.poll(async () => (await source(page)).live.x).toBe(placed.command.x);
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await page.getByLabel('Character scale', { exact: true }).fill('125');
    await page.getByRole('button', { name: 'Bring forward', exact: true }).click();
    await expect.poll(async () => (await source(page)).command.scaleY).toBe(1.25);
    await expect.poll(async () => (await source(page)).live.zIndex).toBeGreaterThan(0);
    await page.screenshot({ path: path.join(info.outputDir, 'character-placement.png') });
    const saved = await page.evaluate(async root => {
        const { useProjectStore } = await import('/src/store/storeBootstrap.ts');
        const { browserFsAdapter } = await import('/src/services/fs/browserFsAdapter.ts');
        const report = await useProjectStore.getState().saveAllDirtyFiles();
        return { command: JSON.parse(await browserFsAdapter.readTextFile(`${root}/scenes/intro.json`)).commands[0], failed: report.failed, skipped: report.skipped };
    }, root);
    expect(saved.failed).toEqual([]);
    expect(saved.skipped).toEqual([]);
    expect(saved.command.scaleY).toBe(1.25);
    expect(saved.command.x).toBe(placed.command.x);
    await openFixture(page, root);
    await page.evaluate(async root => {
        const { openProjectEntry } = await import('/src/services/openProjectEntry/index.ts');
        const { useEditorStore } = await import('/src/store/useEditorStore.ts');
        await openProjectEntry(`${root}/scenes/intro.json`, 'intro.json');
        useEditorStore.getState().triggerPlay();
    }, root);
    await expect.poll(async () => (await source(page)).live.scale).toBe(1.25);
    expect((await source(page)).live.x).toBe(placed.command.x);
});

test('Escape restores a drag and another scene cannot take ownership of old sprites', async ({ page }) => {
    const root = await placementFixture(page);
    const box = page.getByRole('button', { name: 'Place aria', exact: true });
    const bounds = await box.boundingBox();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 32, bounds.y + bounds.height / 2);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect((await source(page)).command.x).toBe(400);
    expect((await source(page)).live.x).toBe(400);
    await page.evaluate(async root => {
        const { openProjectEntry } = await import('/src/services/openProjectEntry/index.ts');
        await openProjectEntry(`${root}/scenes/chapter_one.json`, 'chapter_one.json');
    }, root);
    await dock(page, 'preview');
    await expect(page.getByRole('button', { name: 'Place characters', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Place aria', exact: true })).toHaveCount(0);
    expect((await source(page)).command.x).toBe(200);
    expect((await source(page)).live.x).toBe(400);
});

test('placement redraws while suspended and reopened previews retire their render loop', async ({ page }, info) => {
    const root = await placementFixture(page, true, true);
    const state = () => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return useEngineBridgeStore.getState().engine.display.app.ticker.started;
    });
    await expect.poll(state).toBe(false);
    const canvas = page.getByRole('application', { name: 'Game preview playback', exact: true }).locator('canvas');
    const bounds = await canvas.boundingBox();
    const clip = { height: bounds.height - 4, width: bounds.width - 4, x: bounds.x + 2, y: bounds.y + 2 };
    const pixels = name => page.screenshot({ clip, path: info.outputPath(`${name}.png`), style: '.zerith-placement-stage { visibility: hidden !important; }' });
    const before = await pixels('before');
    await page.getByRole('button', { name: 'Place aria', exact: true }).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(async () => (await source(page)).live.x).toBe(410);
    expect(before.equals(await pixels('moved'))).toBe(false);
    await page.evaluate(async () => { const { useScriptStore } = await import('/src/store/storeBootstrap.ts'); useScriptStore.getState().undo(); });
    await expect.poll(async () => (await source(page)).live.x).toBe(400);
    expect(before.equals(await pixels('undo'))).toBe(true);
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect.poll(state).toBe(true);
    await page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        globalThis.retiredPreview = useEngineBridgeStore.getState().engine;
    });
    await openFixture(page, root);
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const current = useEngineBridgeStore.getState().engine;
        return !!current && current !== globalThis.retiredPreview && current.display.app.ticker.started;
    })).toBe(true);
    expect(await page.evaluate(() => globalThis.retiredPreview.display.app.ticker)).toBeNull();
});

test('a new command selection for the same character writes to that command', async ({ page }) => {
    await placementFixture(page);
    const box = page.getByRole('button', { name: 'Place aria', exact: true });
    await box.click();
    await page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        const store = useScriptStore.getState();
        store.setScript([...store.rootScript, { action: 'move', duration: 0, id: 'aria', type: 'sprite', x: 300 }]);
        useScriptStore.getState().setSelectedNodePath([3]);
    });
    await box.focus();
    await page.keyboard.press('ArrowRight');
    const commands = await page.evaluate(async () => { const { useScriptStore } = await import('/src/store/storeBootstrap.ts'); return useScriptStore.getState().rootScript; });
    expect(commands[0].x).toBe(400);
    expect(commands[3].x).toBe(401);
});

test('a queued nudge cannot retarget a reordered same-character command', async ({ page }) => {
    await placementFixture(page);
    await page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        const store = useScriptStore.getState();
        store.setScript([...store.rootScript, { action: 'move', duration: 0, id: 'aria', type: 'sprite', x: 800 }]);
        useScriptStore.getState().setSelectedNodePath([0]);
    });
    await page.getByRole('button', { name: 'Place aria', exact: true }).click();
    await page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        useScriptStore.getState().moveNodeByPath([3], [], 0);
        document.querySelector('button[aria-label="Place aria"]').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
    });
    const result = await page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        return useScriptStore.getState().rootScript;
    });
    expect(result[0]).toMatchObject({ action: 'move', id: 'aria', x: 800 });
    expect(result[1]).toMatchObject({ action: 'show', id: 'aria', x: 400 });
    expect((await source(page)).live.x).toBe(400);
    await expect(page.locator('.zerith-placement-announcement')).toHaveText('Select the character again after rearranging its commands.');
});

test('places a character shown by a macro without editing the shared macro', async ({ page }, info) => {
    const root = await mountFixture(page, await readMacroPlacementFixture());
    await openFixture(page, root);
    await page.evaluate(async root => {
        const { openProjectEntry } = await import('/src/services/openProjectEntry/index.ts');
        const { useEditorStore } = await import('/src/store/useEditorStore.ts');
        await openProjectEntry(`${root}/scenes/intro.json`, 'intro.json');
        useEditorStore.getState().triggerPlay();
    }, root);
    await dock(page, 'preview');
    await page.getByRole('button', { name: 'Place characters', exact: true }).click();
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return useEngineBridgeStore.getState().engine?.display.getLayer('sprites').children.filter(child => child.label.startsWith('zerith-sprite:')).length;
    })).toBe(2);
    const box = page.getByRole('button', { name: 'Place aria', exact: true });
    await box.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        return useScriptStore.getState().rootScript.some(command => command.type === 'sprite' && command.id === 'aria' && command.action === 'move');
    })).toBe(true);
    const before = await page.evaluate(async root => {
        const { useProjectStore, useScriptStore } = await import('/src/store/storeBootstrap.ts');
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const { browserFsAdapter } = await import('/src/services/fs/browserFsAdapter.ts');
        return { dirty: [...useProjectStore.getState().dirtyFiles], macros: await browserFsAdapter.readTextFile(`${root}/data/macros.json`),
            past: useScriptStore.getState().past.length, index: useEngineBridgeStore.getState().engine.currentIndex,
            x: useEngineBridgeStore.getState().engine.display.getLayer('sprites').children.find(sprite => sprite.label === 'zerith-sprite:aria').x };
    }, root);
    expect(before.dirty).toContain(`${root}/scenes/intro.json`);
    expect(before.dirty).not.toContain(`${root}/data/macros.json`);
    await page.evaluate(async () => { const { useScriptStore } = await import('/src/store/storeBootstrap.ts'); useScriptStore.getState().undo(); });
    await expect.poll(async () => page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        return useScriptStore.getState().rootScript.some(command => command.type === 'sprite');
    })).toBe(false);
    await page.evaluate(async () => { const { useScriptStore } = await import('/src/store/storeBootstrap.ts'); useScriptStore.getState().redo(); });
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return useEngineBridgeStore.getState().engine.display.getLayer('sprites').children.find(sprite => sprite.label === 'zerith-sprite:aria').x;
    })).toBe(before.x);
    expect(await page.evaluate(async root => {
        const { browserFsAdapter } = await import('/src/services/fs/browserFsAdapter.ts');
        return browserFsAdapter.readTextFile(`${root}/data/macros.json`);
    }, root)).toBe(before.macros);
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await page.getByLabel('Character scale', { exact: true }).fill('120');
    await page.getByLabel('Character X', { exact: true }).fill('600');
    await page.getByRole('button', { name: 'Center', exact: true }).focus();
    await expect.poll(() => page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return { command: useScriptStore.getState().rootScript.find(command => command.type === 'sprite' && command.id === 'aria'), x: useEngineBridgeStore.getState().engine.display.getLayer('sprites').children.find(sprite => sprite.label === 'zerith-sprite:aria').x };
    })).toMatchObject({ command: { scaleY: 1.2, x: 600 }, x: 600 });
    await page.getByRole('button', { name: 'Close placement options', exact: true }).click();
    await page.screenshot({ path: info.outputPath('macro-placement.png') });
});

test('arranges both macro characters through repeated edits and undo and redo', async ({ page }) => {
    const root = await mountFixture(page, await readMacroPlacementFixture());
    await openFixture(page, root);
    await page.evaluate(async root => {
        const { openProjectEntry } = await import('/src/services/openProjectEntry/index.ts');
        const { useEditorStore } = await import('/src/store/useEditorStore.ts');
        await openProjectEntry(`${root}/scenes/intro.json`, 'intro.json');
        useEditorStore.getState().triggerPlay();
    }, root);
    await dock(page, 'preview');
    await page.getByRole('button', { name: 'Place characters', exact: true }).click();
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return useEngineBridgeStore.getState().engine?.display.getLayer('sprites').children.filter(child => child.label.startsWith('zerith-sprite:')).length;
    })).toBe(2);
    const state = () => page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const sprites = useEngineBridgeStore.getState().engine.display.getLayer('sprites').children;
        return {
            live: Object.fromEntries(['aria', 'cove'].map(id => [id, sprites.find(sprite => sprite.label === `zerith-sprite:${id}`).x])),
            moves: useScriptStore.getState().rootScript.filter(command => command.type === 'sprite').map(command => [command.id, command.x]),
        };
    });
    const macros = () => page.evaluate(async root => {
        const { browserFsAdapter } = await import('/src/services/fs/browserFsAdapter.ts');
        return browserFsAdapter.readTextFile(`${root}/data/macros.json`);
    }, root);
    const originalMacros = await macros();
    const baseline = await state();
    const ariaX = Math.round(baseline.live.aria + 1);
    const coveX = Math.round(baseline.live.cove + 1);
    const nudge = async (id, x) => {
        await page.getByRole('button', { name: `Place ${id}`, exact: true }).focus();
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await state()).live[id]).toBe(x);
    };
    await nudge('aria', ariaX);
    await nudge('cove', coveX);
    await nudge('aria', ariaX + 1);
    await nudge('cove', coveX + 1);
    await expect.poll(state).toEqual({ live: { aria: ariaX + 1, cove: coveX + 1 }, moves: [['aria', ariaX + 1], ['cove', coveX + 1]] });
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: 'Place characters', exact: true }).click();
    const history = async (action, aria, cove, moves) => {
        await page.evaluate(async action => {
            const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
            useScriptStore.getState()[action]();
        }, action);
        await expect.poll(state).toEqual({ live: { aria, cove }, moves });
    };
    await history('undo', ariaX + 1, coveX, [['aria', ariaX + 1], ['cove', coveX]]);
    await history('undo', ariaX, coveX, [['aria', ariaX], ['cove', coveX]]);
    await history('undo', ariaX, baseline.live.cove, [['aria', ariaX]]);
    await history('undo', baseline.live.aria, baseline.live.cove, []);
    await history('redo', ariaX, baseline.live.cove, [['aria', ariaX]]);
    await history('redo', ariaX, coveX, [['aria', ariaX], ['cove', coveX]]);
    await history('redo', ariaX + 1, coveX, [['aria', ariaX + 1], ['cove', coveX]]);
    await history('redo', ariaX + 1, coveX + 1, [['aria', ariaX + 1], ['cove', coveX + 1]]);
    await nudge('aria', ariaX + 2);
    await history('undo', ariaX + 1, coveX + 1, [['aria', ariaX + 1], ['cove', coveX + 1]]);
    expect(await macros()).toBe(originalMacros);

    await page.evaluate(async () => {
        const { useScriptStore } = await import('/src/store/storeBootstrap.ts');
        const store = useScriptStore.getState();
        store.setScript([{ text: 'An inserted line.', type: 'dialogue' }, ...store.rootScript]);
    });
    const beforeRejectedEdit = await state();
    await page.getByRole('button', { name: 'Place cove', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.zerith-placement-announcement')).toHaveText('Play the scene again after changing its commands.');
    expect(await state()).toEqual(beforeRejectedEdit);
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: 'Place characters', exact: true }).click();
    await page.getByRole('button', { name: 'Place cove', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('.zerith-placement-announcement')).toHaveText('Play the scene again after changing its commands.');
    expect(await state()).toEqual(beforeRejectedEdit);
    expect(await macros()).toBe(originalMacros);
});

test('placement options keep the full docked preview canvas', async ({ page }, info) => {
    await placementFixture(page, false);
    const canvas = page.getByRole('application', { name: 'Game preview playback', exact: true }).locator('canvas');
    const initial = await canvas.boundingBox();
    const header = page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Preview' });
    await expect(header.getByRole('button', { name: 'Options', exact: true })).toBeVisible();
    const placementButton = await header.getByRole('button', { name: 'Options', exact: true }).boundingBox();
    expect(placementButton.width).toBe(20);
    expect(placementButton.height).toBe(20);
    await expect(page.getByRole('dialog', { name: 'Placement options' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Placement options' })).toBeVisible();
    expect(await canvas.boundingBox()).toEqual(initial);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Options', exact: true })).toBeFocused();
    await expect(page.getByRole('dialog', { name: 'Placement options' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    expect(await canvas.boundingBox()).toEqual(initial);
    await page.getByRole('button', { name: 'Place characters', exact: true }).click();
    await page.getByRole('button', { name: 'Options', exact: true }).click();
    await page.getByLabel('Placement character', { exact: true }).selectOption('aria');
    await page.getByLabel('Character X', { exact: true }).fill('500');
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Placement options' })).toHaveCount(0);
    await expect.poll(async () => (await source(page)).live.x).toBe(500);
    expect(await canvas.boundingBox()).toEqual(initial);
    await page.screenshot({ path: info.outputPath('docked-placement.png') });
});
