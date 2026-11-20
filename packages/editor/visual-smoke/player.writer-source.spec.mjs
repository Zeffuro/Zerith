import { expect, test } from '@playwright/test';

const source = [
    'scene intro', 'namespace intro', 'call prepare',
    'aria: "Writer dialogue." [lineId="intro.writer", instant=true]',
    'choice [id="route"]:',
    '  - "Continue" [id="continue", labelId="intro.continue"]:',
    '    jump ending',
].join('\n');

async function setup(page, text = source) {
    await page.route('**/engine.config.json', route => route.fulfill({ json: {
        accessibility: { captions: true, reducedMotion: true }, audio: { defaultBlipUrl: null }, player: {},
    } }));
    await page.route('**/game.json', route => route.fulfill({ json: {
        schemaVersion: 2, id: 'writer-source-check', title: 'Mixed source check', startScene: 'intro',
        scenes: { intro: '/scenes/intro.zerith', ending: '/scenes/ending.json' }, macros: '/macros.json',
    } }));
    await page.route('**/scenes/intro.zerith', route => route.fulfill({ body: text, contentType: 'text/plain;charset=utf-8' }));
    await page.route('**/scenes/ending.json', route => route.fulfill({ json: { commands: [
        { instant: true, lineId: 'ending.one', speaker: '', text: 'A JSON ending.', type: 'dialogue' },
    ] } }));
    await page.route('**/macros.json', route => route.fulfill({ json: { prepare: [
        { key: 'macroValue', type: 'set', value: 'json-macro' },
    ] } }));
    await page.route('**/src/main.ts', async route => {
        const response = await route.fetch();
        const body = await response.text();
        expect(body).toContain('await bootstrapPlayer({');
        await route.fulfill({ response, body: body.replace('await bootstrapPlayer({', 'globalThis.writerEngine = await bootstrapPlayer({') });
    });
}

test('plays writer scenes, JSON macros, nested choices and JSON scene jumps together', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    await page.goto('http://127.0.0.1:1423/');
    await page.getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(page.locator('[role="status"]').filter({ hasText: 'Writer dialogue.' })).toHaveCount(1);
    expect(await page.evaluate(() => globalThis.writerEngine.state.macroValue)).toBe('json-macro');
    await page.keyboard.press('Space');
    await expect.poll(() => page.evaluate(() => globalThis.writerEngine.flow.currentInteraction)).toBe('choice');
    await page.keyboard.press('Enter');
    await expect(page.locator('[role="status"]').filter({ hasText: 'A JSON ending.' })).toHaveCount(1);
    expect(await page.evaluate(() => globalThis.writerEngine.currentSceneName)).toBe('ending');
    expect(errors).toEqual([]);
});

test('rejects invalid current writer source with its file and location before starting a game', async ({ page }) => {
    await setup(page, 'scene intro\naria: not-a-quoted-string');
    const failure = page.waitForEvent('pageerror');
    await page.goto('http://127.0.0.1:1423/');
    expect((await failure).message).toMatch(/intro\.zerith:2:\d+:/u);
    await expect(page.getByRole('button', { name: 'New Game', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => globalThis.writerEngine)).toBeUndefined();
});
