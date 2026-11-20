import { expect, test } from '@playwright/test';

const shell = page => page.locator('.zerith-player-shell');
const line = (lineId, text = lineId, instant = true) => ({ type: 'dialogue', speaker: '', text, instant, ...(lineId ? { lineId } : {}) });
const progressKey = id => `zerith:web:${encodeURIComponent(id)}:zerith_read_progress:${encodeURIComponent(id)}:authored-v2`;
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function setup(page, commands, id = 'read-skip-check') {
    await page.unroute('**/src/main.ts');
    await page.route('**/src/main.ts', async route => {
        const response = await route.fetch();
        const text = await response.text();
        expect(text).toContain('await bootstrapPlayer({');
        await route.fulfill({ response, body: text.replace('await bootstrapPlayer({', 'globalThis.readEngine = await bootstrapPlayer({') });
    });
    await page.unroute('**/engine.config.json');
    await page.unroute('**/game.json');
    await page.route('**/engine.config.json', route => route.fulfill({ json: {
        accessibility: { captions: true, reducedMotion: false, typewriterSpeedMultiplier: 4 },
        audio: { defaultBlipUrl: null, muted: true }, player: {},
    } }));
    await page.route('**/game.json', route => route.fulfill({ json: {
        schemaVersion: 2, id, title: 'Read skip check', startScene: 'intro', scenes: { intro: '/read-skip-scene.json' },
    } }));
    await page.unroute('**/read-skip-scene.json');
    await page.route('**/read-skip-scene.json', route => route.fulfill({ json: { schemaVersion: 2, commands } }));
    await page.goto('http://127.0.0.1:1423/');
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(shell(page)).toBeHidden();
}

async function expectQuietLine(page, text) {
    await expect(page.locator('#game-canvas')).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
        const node = globalThis.readEngine?.getHandler('dialogue')?.renderer?.messageText;
        return node ? { text: node.text, visible: node.visible, attached: !!node.parent && !node.destroyed } : undefined;
    })).toEqual({ text, visible: true, attached: true });
}

async function watchQuietRestore(page) {
    await page.evaluate(() => {
        const region = document.querySelector('[aria-live="polite"][role="status"]');
        if (!region) throw new Error('Missing dialogue announcement live region.');
        const state = { text: region.textContent, mutations: 0 };
        const observer = new MutationObserver(records => { state.mutations += records.length; });
        observer.observe(region, { childList: true, characterData: true, subtree: true });
        globalThis.quietRestoreAnnouncement = { region, state, observer };
    });
}
async function expectQuietRestore(page) {
    const result = await page.evaluate(() => {
        const { region, state, observer } = globalThis.quietRestoreAnnouncement;
        state.mutations += observer.takeRecords().length; observer.disconnect();
        return { before: state.text, after: region.textContent, mutations: state.mutations,
            current: region.isConnected && document.querySelector('[aria-live="polite"][role="status"]') === region };
    });
    expect(result.current).toBe(true); expect(result.after).toBe(result.before); expect(result.mutations).toBe(0);
}

async function expectLine(page, text) {
    await expect(page.locator('[role="status"]').filter({ hasText: text })).toHaveCount(1);
}

async function progress(page, id = 'read-skip-check') {
    return page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{"lines":[]}').lines, progressKey(id));
}

async function save(page, slot = 1) {
    await settle(page);
    await page.keyboard.press('s');
    await shell(page).getByRole('button', { name: `Slot ${slot}`, exact: false }).click();
    await expect(shell(page).getByRole('status')).toHaveText(`Saved to slot ${slot}.`);
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
}

async function load(page) {
    await watchQuietRestore(page);
    await page.keyboard.press('l');
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(shell(page)).toBeHidden(); await settle(page); await expectQuietRestore(page);
}

async function restart(page) {
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'Return to title', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(shell(page)).toBeHidden();
}

test('read-only skip preserves global progress through old saves, new game, reload and game isolation', async ({ page }) => {
    const commands = [line('one', 'First line'), line('two', 'Second line'), line('new', 'Unread line'), line('tail', 'Tail')];
    await setup(page, commands);
    await expectLine(page, 'First line');
    await save(page);
    await page.keyboard.press('Space');
    await expectLine(page, 'Second line');
    await expect.poll(() => progress(page)).toContainEqual(['scene', 'intro', 'two']);
    await load(page);
    await expectQuietLine(page, 'First line');
    expect(await progress(page)).toContainEqual(['scene', 'intro', 'two']);
    await restart(page);
    await page.keyboard.down('Control');
    await expectLine(page, 'Unread line');
    await settle(page);
    expect(await progress(page)).not.toContainEqual(['scene', 'intro', 'tail']);
    await page.keyboard.up('Control');
    await page.reload();
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await page.keyboard.down('Control');
    await expectLine(page, 'Tail');
    await page.keyboard.up('Control');
    await setup(page, commands, 'other-game');
    await expect.poll(() => progress(page, 'other-game')).toEqual([['scene', 'intro', 'one']]);
    expect(await progress(page)).toContainEqual(['scene', 'intro', 'two']);
});

test('backlog distinguishes first visits from previous reads and preserves status through save/load', async ({ page }) => {
    await setup(page, [line('opening', 'Opening line'), line('tail', 'Tail')], 'backlog-read-state');
    await expectLine(page, 'Opening line');
    await save(page);
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'History', exact: true }).click();
    await expect(shell(page).locator('article').filter({ hasText: 'Opening line' })).toContainText('New line');
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await load(page);
    await expectQuietLine(page, 'Opening line');
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'History', exact: true }).click();
    await expect(shell(page).locator('article').filter({ hasText: 'Opening line' })).toHaveCount(1);
    await expect(shell(page).locator('article').filter({ hasText: 'Opening line' })).toContainText('New line');
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await restart(page);
    await expectLine(page, 'Opening line');
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'History', exact: true }).click();
    await expect(shell(page).locator('article').filter({ hasText: 'Opening line' })).toContainText('Previously read');
});

test('read-only skipping does not reveal unread or unidentified typing; manual reveal remains available', async ({ page }) => {
    await setup(page, [line('slow', 'Unread typing takes time.', false), line(undefined, 'No identity takes time.', false), line('tail', 'Tail')]);
    await expectLine(page, 'Unread typing takes time.');
    await page.keyboard.down('Control');
    await settle(page);
    expect(await progress(page)).toEqual([]);
    await page.keyboard.up('Control');
    await page.keyboard.press('Space');
    await expect.poll(() => progress(page)).toContainEqual(['scene', 'intro', 'slow']);
    await page.keyboard.down('Control');
    await expectLine(page, 'No identity takes time.');
    await settle(page);
    expect(await progress(page)).toEqual([['scene', 'intro', 'slow']]);
    await page.keyboard.up('Control');
});

test('skip-all preference is persistent, can start from Settings and stops at choices', async ({ page }) => {
    await setup(page, [line('one', 'First'), line('two', 'Second'), { type: 'choice', options: [
        { label: 'Choose the route', commands: [line('branch', 'Branch'), line('tail', 'Tail')] },
    ] }]);
    await expectLine(page, 'First');
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await shell(page).getByRole('combobox', { name: 'Skip mode', exact: true }).selectOption('all');
    await shell(page).getByRole('button', { name: 'Start skipping', exact: true }).click();
    await expect.poll(() => page.evaluate(() => globalThis.readEngine.flow.currentInteraction)).toBe('choice');
    await page.keyboard.down('Control');
    await settle(page);
    expect(await page.evaluate(() => globalThis.readEngine.getHandler('dialogue').getSkipMode())).toBeUndefined();
    expect(await page.evaluate(() => globalThis.readEngine.flow.currentInteraction)).toBe('choice');
    await page.keyboard.up('Control');
    await page.keyboard.press('Enter');
    await expectLine(page, 'Branch');
    await settle(page);
    expect(await progress(page)).not.toContainEqual(['scene', 'intro', 'tail']);
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(shell(page).getByRole('combobox', { name: 'Skip mode', exact: true })).toHaveValue('all');
    await page.reload();
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(shell(page).getByRole('combobox', { name: 'Skip mode', exact: true })).toHaveValue('all');
});
