import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';

const playerUrl = 'http://127.0.0.1:1423/';
const story = [
    { assetUrl: '/accessibility-stage.svg', type: 'background' },
    { id: 'rain', preset: 'rain', type: 'weather' },
    { instant: true, lineId: 'start', speaker: 'Ada', text: '{color:#ffaa88}The letter arrived at dawn.{/color} A postal clerk found it under the brass lamp in the station hall. There was no return address, only a seal drawn in blue ink.', type: 'dialogue' },
    { duration: 30_000, type: 'shake', wait: true },
    { duration: 30_000, type: 'flash', wait: true },
    { action: 'fade_out', duration: 30_000, type: 'transition' },
    { action: 'fade_in', duration: 30_000, type: 'transition' },
    { action: 'show', assetUrl: '/accessibility-stage.svg', duration: 30_000, heightRatio: 0.12, id: 'letter', transition: 'fade', type: 'sprite', x: 50 },
    { action: 'move', duration: 30_000, id: 'letter', type: 'sprite', x: 120 },
    { options: [{ label: 'Read the letter', commands: [{ instant: true, speaker: 'Ada', text: 'It has a seal.', type: 'dialogue' }] }, { label: 'Put it away' }], type: 'choice' },
];

function settings(page) {
    return page.getByRole('dialog').getByRole('button', { exact: true, name: 'Settings' });
}

async function chooseSlider(page, name, value) {
    const slider = page.getByRole('slider', { exact: true, name });
    await slider.evaluate((input, next) => { input.value = next; input.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    await expect(slider).toHaveValue(value);
}

function readStage(page) {
    return page.evaluate(() => {
        const engine = globalThis.accessibilityEngine;
        if (!engine) return;
        const { display } = engine;
        const renderer = engine.getHandler('dialogue').renderer;
        const camera = display.getLayer('background');
        const style = graphics => graphics.context.instructions.find(entry => entry.action === 'fill')?.data.style;
        const radius = display.canvas.getBoundingClientRect().height / display.height;
        const choice = display.getLayer('ui').children.flatMap(panel => panel.children).find(child => child.eventMode === 'static' && child.children?.length === 2);
        const choiceStyle = choice && style(choice.children[0]);
        const rain = engine.getHandler('weather').effects.get('rain');
        return {
            camera: [camera.x, camera.y],
            choice: choice && { alpha: choice.children[1].alpha, fill: choiceStyle.color, height: choice.height * radius, opacity: choiceStyle.alpha },
            dialogue: renderer.container && {
                alpha: renderer.messageText.alpha, colour: style(renderer.background).color,
                fontCssPixels: renderer.messageText.style.fontSize * radius, id: engine.stateManager.system.dialogue?.lineId,
                markup: renderer.messageText.text, opacity: style(renderer.background).alpha, textY: renderer.messageText.y,
                revealed: engine.flow.currentPresentationSettled, visible: renderer.container.visible,
            },
            fade: engine.stateManager.system.fadeAlpha,
            interaction: engine.flow.currentInteraction,
            sprite: engine.stateManager.system.sprites.letter?.x,
            weather: rain && rain.frameRequest === undefined,
        };
    });
}

async function renderedOrangePixels(page) {
    const png = (await page.locator('#game-canvas').screenshot()).toString('base64');
    return page.evaluate(async png => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let orange = 0;
        for (let index = 0; index < pixels.length; index += 4) {
            if (pixels[index] > pixels[index + 1] + 10 && pixels[index + 1] > pixels[index + 2] + 5) orange++;
        }
        bitmap.close();
        return orange;
    }, png);
}

async function clickStageControl(page, target) {
    const point = await page.evaluate(target => {
        const { display } = globalThis.accessibilityEngine;
        const { x, y, width, height } = display.canvas.getBoundingClientRect();
        const node = display.getLayer('ui').children.flatMap(panel => panel.children).find(child => target === 'choice'
            ? child.eventMode === 'static' && child.children?.length === 2 : child.label === target && child.visible);
        if (!node) return;
        const bounds = node.getBounds();
        return { x: x + (bounds.x + bounds.width / 2) * width / display.width, y: y + (bounds.y + bounds.height / 2) * height / display.height };
    }, target);
    expect(point).toBeDefined();
    await page.mouse.click(point.x, point.y);
}

test('scales visible text and choices, applies contrast and independent opacity, and persists reduced motion', async ({ page }, testInfo) => {
    test.setTimeout(70_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/src/main.ts', async route => {
        const response = await route.fetch();
        const code = await response.text();
        expect(code).toContain('await bootstrapPlayer({');
        await route.fulfill({ response, body: code.replace('await bootstrapPlayer({', 'globalThis.accessibilityEngine = await bootstrapPlayer({') });
    });
    await page.route('**/game.json', route => route.fulfill({ json: {
        characters: { Ada: { displayName: 'Ada', name: 'Ada' } }, id: 'accessible-stage-check', schemaVersion: 2,
        scenes: { intro: '/accessibility-scene.json' }, startScene: 'intro', title: 'The letter',
    } }));
    await page.route('**/accessibility-scene.json', route => route.fulfill({ json: story }));
    await page.route('**/accessibility-stage.svg', route => route.fulfill({
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="72"><rect width="128" height="72" fill="#acc8dc"/></svg>',
        contentType: 'image/svg+xml',
    }));
    await page.route('**/engine.config.json', route => route.fulfill({ json: {
        accessibility: { captions: true, reducedMotion: false }, audio: { defaultBlipUrl: null },
        display: { height: 720, width: 1280 }, theme: { boxAlpha: 0.85, boxColor: 0x12_23_44, fontSize: 24 },
    } }));
    await page.goto(playerUrl);
    const shell = page.locator('.zerith-player-shell');
    const back = shell.getByRole('button', { exact: true, name: 'Back' });
    await shell.getByRole('button', { exact: true, name: 'New Game' }).click();
    await expect.poll(() => readStage(page)).toMatchObject({ dialogue: { alpha: 1, colour: 0x12_23_44, opacity: 0.85, revealed: true }, weather: false });
    const initial = (await readStage(page)).dialogue.fontCssPixels;
    expect(initial).toBeGreaterThanOrEqual(13.9);
    await expect.poll(() => renderedOrangePixels(page)).toBeGreaterThan(5);
    await page.screenshot({ path: testInfo.outputPath('accessible-dialogue-default.png') });

    await page.keyboard.press('Escape');
    await settings(page).click();
    const ordinaryFont = await shell.evaluate(root => Number.parseFloat(getComputedStyle(root).fontSize));
    await chooseSlider(page, 'UI scale', '1.5');
    await chooseSlider(page, 'Text size', '36');
    await chooseSlider(page, 'Text opacity', '0.6');
    await chooseSlider(page, 'Text background opacity', '0.75');
    await shell.getByRole('checkbox', { exact: true, name: 'High contrast' }).check();
    await shell.getByRole('checkbox', { exact: true, name: 'Reduced motion' }).check();
    await expect(shell).toHaveAttribute('data-high-contrast', 'true');
    expect(await shell.evaluate(root => Number.parseFloat(getComputedStyle(root).fontSize))).toBeCloseTo(ordinaryFont * 1.5);
    await page.screenshot({ path: testInfo.outputPath('accessible-player-settings.png') });
    await back.click();
    await shell.getByRole('button', { exact: true, name: 'Resume' }).click();
    await expect.poll(readStage.bind(null, page)).toMatchObject({ dialogue: { alpha: 0.6, colour: 0, opacity: 0.75, revealed: true }, weather: true });
    const enlarged = (await readStage(page)).dialogue;
    expect(enlarged.fontCssPixels).toBeGreaterThan(initial * 1.2);
    expect(enlarged.markup).not.toContain('#ffaa88');
    await expect.poll(() => renderedOrangePixels(page), { timeout: 10_000 }).toBe(0);
    await page.screenshot({ path: testInfo.outputPath('accessible-dialogue-scaled.png') });
    if (testInfo.project.name === 'chromium-compact') {
        await clickStageControl(page, 'zerith-dialogue-scroll-down');
        await expect.poll(async () => (await readStage(page)).dialogue.textY).toBeLessThan(enlarged.textY);
        expect((await readStage(page)).interaction).toBe('dialogue');
        await page.keyboard.press('ArrowUp');
        await expect.poll(async () => (await readStage(page)).dialogue.textY).toBe(enlarged.textY);
    }
    await page.keyboard.press('Space');
    await expect.poll(() => readStage(page), { timeout: 12_000 }).toMatchObject({ camera: [0, 0], choice: { alpha: 0.6, fill: 0, opacity: 0.75 }, dialogue: { visible: false }, fade: 0, interaction: 'choice', sprite: 120 });
    const targetHeight = (await readStage(page)).choice.height;
    expect(targetHeight).toBeGreaterThanOrEqual(43.9);
    await page.screenshot({ path: testInfo.outputPath('accessible-choices.png') });
    await writeFile(testInfo.outputPath('accessibility-measurements.json'), JSON.stringify({ initial, enlarged: enlarged.fontCssPixels, targetHeight }));
    await clickStageControl(page, 'choice');
    await expect(page.getByRole('status').filter({ hasText: 'It has a seal.' })).toHaveCount(1);

    await page.reload();
    await settings(page).click();
    await expect(shell.getByRole('slider', { exact: true, name: 'UI scale' })).toHaveValue('1.5');
    await expect(shell.getByRole('slider', { exact: true, name: 'Text opacity' })).toHaveValue('0.6');
    await expect(shell.getByRole('slider', { exact: true, name: 'Text background opacity' })).toHaveValue('0.75');
    await expect(shell.getByRole('checkbox', { exact: true, name: 'High contrast' })).toBeChecked();
    await expect(shell.getByRole('checkbox', { exact: true, name: 'Reduced motion' })).toBeChecked();
    await shell.getByRole('button', { exact: true, name: 'Reset settings' }).click();
    await expect(shell.getByRole('slider', { exact: true, name: 'Text background opacity' })).toHaveValue('0.85');
    await expect(shell.getByRole('checkbox', { exact: true, name: 'High contrast' })).not.toBeChecked();
    await expect(shell.getByRole('checkbox', { exact: true, name: 'Reduced motion' })).not.toBeChecked();
    expect(errors).toEqual([]);
});
