import { expect, test } from '@playwright/test';

const firstLine = 'Every classic visual novel starts with a room, a choice, and a promise.';
const shell = page => page.locator('.zerith-player-shell');
const dialogue = page => page.locator('[role="status"]').filter({ hasText: firstLine });

async function setup(page, options = {}) {
    await page.addInitScript(({ android, native }) => {
        if (android) {
            let reply;
            globalThis.zerithAndroidSaves = {
                addEventListener(_type, listener) { reply = listener; },
                postMessage(message) {
                    const { id, op } = JSON.parse(message);
                    queueMicrotask(() => reply({ data: JSON.stringify({ id, ok: op === 'list', value: [] }) }));
                },
            };
        }
        if (!native) return;
        globalThis.windowProbe = { calls: [], fail: false, fullscreen: false };
        globalThis.__ZERITH_DESKTOP__ = { gameId: 'games.eveningshift.g123456789abc', height: 720, title: 'Evening Shift', width: 1280 };
        globalThis.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
            const probe = globalThis.windowProbe;
            if (command === 'desktop_set_fullscreen') {
                probe.calls.push(args.fullscreen);
                if (probe.fail) throw new Error('Window unavailable');
                probe.fullscreen = args.fullscreen;
            }
            return { fullscreen: probe.fullscreen, height: 720, maximized: false, width: 1280 };
        } };
    }, { android: options.android, native: options.native });
    await page.route('**/engine.config.json', async route => {
        const response = await route.fetch();
        const config = await response.json();
        config.accessibility = { ...config.accessibility, captions: true, reducedMotion: true, typewriterSpeedMultiplier: 0 };
        config.player = options.player ?? {};
        config.input = options.input ?? config.input;
        await route.fulfill({ json: config });
    });
    if (options.id) await page.route('**/game.json', async route => {
        const response = await route.fetch();
        await route.fulfill({ json: { ...await response.json(), id: options.id } });
    });
    await page.goto('http://127.0.0.1:1423/');
    await expect(shell(page).getByRole('heading', { level: 1 })).toBeVisible();
}

async function start(page) {
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(shell(page)).toBeHidden();
    await expect(dialogue(page)).toHaveCount(1);
}

test('menus suspend the render loop through Back and resume the same scene on close', async ({ page }) => {
    await page.route('**/src/main.ts', async route => {
        const response = await route.fetch();
        const body = await response.text();
        expect(body).toContain('await bootstrapPlayer({');
        await route.fulfill({ response, body: body.replace('await bootstrapPlayer({', 'globalThis.renderEngine = await bootstrapPlayer({') });
    });
    const state = () => page.evaluate(() => ({
        index: globalThis.renderEngine?.currentIndex,
        running: globalThis.renderEngine?.display.app.ticker.started,
        scene: globalThis.renderEngine?.currentSceneName,
    }));
    await setup(page);
    await start(page);
    await expect.poll(async () => (await state()).running).toBe(true);
    const playing = await state();
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state()).running).toBe(false);
    await shell(page).getByRole('button', { name: 'History', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    expect(await state()).toEqual({ ...playing, running: false });
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await expect.poll(state).toEqual(playing);
    await expect(dialogue(page)).toHaveCount(1);
});

test('default menus save, continue, load and return to title without advancing on resume', async ({ page }, testInfo) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    await expect(shell(page).getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    await expect(page.locator('.zerith-desktop-display')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('title.png') });
    await start(page);
    await page.keyboard.down('Escape');
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await page.keyboard.down('Escape');
    await expect(shell(page)).toBeVisible();
    await page.keyboard.up('Escape');
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).focus();
    await page.keyboard.down(' ');
    await expect(shell(page)).toBeHidden();
    await page.keyboard.down(' ');
    await page.keyboard.up(' ');
    await expect(dialogue(page)).toHaveCount(1);
    await page.keyboard.press('s');
    await expect(shell(page).getByRole('heading', { name: 'Save game' })).toBeVisible();
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    await expect(shell(page).getByRole('status')).toHaveText('Saved to slot 1.');
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    await expect(shell(page).getByText('Replace the save in slot 1?')).toBeVisible();
    await shell(page).getByRole('button', { name: 'Cancel' }).click();
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'History', exact: true }).click();
    await expect(shell(page).getByText(firstLine, { exact: true })).toBeVisible();
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Return to title' }).click();
    await shell(page).getByRole('button', { name: 'Cancel' }).click();
    await shell(page).getByRole('button', { name: 'Return to title' }).click();
    await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(shell(page).getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    await shell(page).getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(shell(page)).toBeHidden();
    await expect(dialogue(page)).toHaveCount(1);
    await page.keyboard.press('l');
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    await expect(shell(page).getByText('Load this save? Progress since your last save will be lost.')).toBeVisible();
    await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(shell(page)).toBeHidden();
    await expect(dialogue(page)).toHaveCount(1);
    expect(errors).toEqual([]);
});

test('settings persist per game, update live text and reset to authored defaults', async ({ page }, testInfo) => {
    await setup(page, { id: 'evening-shift' });
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    const master = shell(page).getByRole('slider', { name: 'Master volume' });
    await master.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await expect(master).toHaveValue('0.05');
    await page.screenshot({ path: testInfo.outputPath('settings.png') });
    await page.reload();
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(master).toHaveValue('0.05');
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await start(page);
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    const textSize = shell(page).getByRole('slider', { name: 'Text size' });
    await textSize.focus();
    await page.keyboard.press('End');
    await expect(textSize).toHaveValue('72');
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(dialogue(page)).toHaveCount(1);
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Reset settings' }).click();
    await expect(master).toHaveValue('1');
    await expect(textSize).toHaveValue('25');
    expect(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('zerith:web:evening-shift:')))).toBe(true);
});

test('custom menus, labels, slots and separate identities apply to the real player', async ({ page }) => {
    await setup(page, { id: 'late-train', input: { menuKey: 'p', backKeys: ['Escape'] },
        player: { title: 'Late Train', subtitle: 'A station after closing', titleActions: ['settings'], pauseActions: ['resume', 'save'], saveSlots: 2, actionLabels: { 'new-game': 'Start', resume: 'Keep playing' }, accentColor: '#88aacc' } });
    await expect(shell(page).getByRole('heading', { name: 'Late Train' })).toBeVisible();
    await expect(shell(page).getByText('A station after closing')).toBeVisible();
    await expect(shell(page).getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
    await shell(page).getByRole('button', { name: 'Start', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(shell(page)).toBeHidden();
    await expect(dialogue(page)).toHaveCount(1);
    await page.keyboard.press('p');
    await expect(shell(page).getByRole('button', { name: 'Keep playing' })).toBeVisible();
    await shell(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(shell(page).locator('.zerith-shell-slot')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
});

test('display lives in Settings, reports failures and keeps Escape available in fullscreen', async ({ page }) => {
    await setup(page, { native: true });
    await start(page);
    await page.keyboard.press('F11');
    await expect.poll(() => page.evaluate(() => globalThis.windowProbe.fullscreen)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    expect(await page.evaluate(() => globalThis.windowProbe.fullscreen)).toBe(true);
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await page.evaluate(() => { globalThis.windowProbe.fail = true; });
    await shell(page).getByRole('button', { name: 'Windowed', exact: true }).click();
    await expect(shell(page).getByRole('status').filter({ hasText: 'Window unavailable' })).toBeVisible();
    await page.evaluate(() => { globalThis.windowProbe.fail = false; });
    await shell(page).getByRole('button', { name: 'Windowed', exact: true }).click();
    await expect.poll(() => page.evaluate(() => globalThis.windowProbe.fullscreen)).toBe(false);
    await page.keyboard.press('Alt+Enter');
    await expect.poll(() => page.evaluate(() => globalThis.windowProbe.fullscreen)).toBe(true);
    await expect(dialogue(page)).toHaveCount(1);
});

test('touch hold and right-click open pause with no permanent button', async ({ page }) => {
    await setup(page);
    await start(page);
    const touch = await page.context().newCDPSession(page);
    const bounds = await page.locator('canvas').boundingBox();
    const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...center, x: center.x + 42 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [center] });
    await page.waitForTimeout(670);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(shell(page)).toBeHidden();
    await expect(dialogue(page)).toHaveCount(1);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...center, x: center.x + 4 }] });
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(dialogue(page)).toHaveCount(1);
    await page.evaluate(() => {
        const schedule = globalThis.setTimeout;
        globalThis.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 550 ? 2500 : delay, ...args);
    });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] });
    await page.waitForTimeout(670);
    await expect(shell(page)).toBeHidden();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(dialogue(page)).toHaveCount(1);
    await page.locator('canvas').click({ button: 'right', position: { x: 100, y: 100 } });
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await expect(dialogue(page)).toHaveCount(1);
});

test('a touch choice selects on release, and a hold opens pause without choosing', async ({ page }) => {
    const choose = 'Read the letter';
    const branch = 'The letter was meant for you.';
    const line = text => ({ instant: true, speaker: '', text, type: 'dialogue' });
    await page.route('**/scenes/intro.json', route => route.fulfill({ json: [line(firstLine), {
        options: [{ commands: [line(branch), line('A note falls out.')], label: choose }, { label: 'Leave it closed' }],
        type: 'choice',
    }] }));
    await setup(page);
    await start(page);
    await page.getByRole('button', { exact: true, name: 'Continue story' }).press('Enter');
    const firstChoice = page.getByRole('button', { exact: true, name: choose });
    await expect(firstChoice).toBeVisible();
    const touch = await page.context().newCDPSession(page);
    const bounds = await page.locator('canvas').boundingBox();
    const target = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 - 24 };
    const down = () => touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [target] });
    const up = () => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await down();
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await up();
    await shell(page).getByRole('button', { exact: true, name: 'Resume' }).click();
    await expect(firstChoice).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [target] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...target, x: target.x + 42 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [target] });
    await up();
    await expect(firstChoice).toBeVisible();
    await down();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(firstChoice).toBeVisible();

    await down();
    await page.keyboard.press('Escape');
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await up();
    await shell(page).getByRole('button', { exact: true, name: 'Resume' }).click();
    await expect(firstChoice).toBeVisible();

    await down();
    await up();
    await expect(page.getByRole('status').filter({ hasText: branch })).toHaveCount(1);
    await expect(firstChoice).toHaveCount(0);
    await touch.detach();
});

test('Android menu icon and picture gutters work around rotation and choices', async ({ page }) => {
    const secondLine = 'The train is almost here.';
    const choose = 'Read the letter';
    const line = text => ({ instant: true, speaker: '', text, type: 'dialogue' });
    await page.route('**/scenes/intro.json', route => route.fulfill({ json: [line(firstLine), line(secondLine), {
        options: [{ commands: [line('The letter was meant for you.')], label: choose }, { label: 'Leave it closed' }],
        type: 'choice',
    }] }));
    await page.setViewportSize({ height: 844, width: 390 });
    await setup(page, { android: true });
    await expect(shell(page).getByText(/Tap the menu icon/)).toBeVisible();
    await shell(page).getByRole('button', { exact: true, name: 'Settings' }).click();
    const settingsGroups = shell(page).locator('.zerith-shell-setting-group');
    await expect(settingsGroups.locator(':scope > h3')).toHaveText(['Audio', 'Text', 'Accessibility', 'Display']);
    const layout = await settingsGroups.evaluateAll(groups => groups.map(group => ({
        border: getComputedStyle(group).borderTopWidth,
        x: group.getBoundingClientRect().x,
    })));
    expect(layout).toEqual(Array.from({ length: 4 }, () => ({ border: '1px', x: layout[0].x })));
    await shell(page).getByRole('button', { exact: true, name: 'Back' }).click();
    await start(page);

    const touch = await page.context().newCDPSession(page);
    const down = point => touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    const up = () => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const tap = async point => { await down(point); await up(); };
    const center = async locator => {
        const rect = await locator.boundingBox();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    };
    const advance = page.getByRole('button', { exact: true, name: 'Continue story' });
    const menu = page.getByRole('button', { exact: true, name: 'Game menu' });
    const resume = shell(page).getByRole('button', { exact: true, name: 'Resume' });
    const stage = page.locator('#game-container');
    const canvas = page.locator('canvas');

    const portrait = await canvas.boundingBox();
    const gutter = { x: 195, y: (portrait.y + portrait.height + (await stage.boundingBox()).height) / 2 };
    await down(gutter);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...gutter, x: 235 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [gutter] });
    await up();
    await expect(dialogue(page)).toHaveCount(1);
    await tap(gutter);
    await expect(page.getByRole('status').filter({ hasText: secondLine })).toHaveCount(1);

    await page.setViewportSize({ height: 390, width: 844 });
    await expect.poll(async () => (await canvas.boundingBox()).x).toBeGreaterThan(16);
    const picture = await canvas.boundingBox();
    const menuBounds = await menu.boundingBox();
    expect(picture.height).toBe(390);
    await expect(advance).toHaveCSS('clip-path', 'inset(50%)');
    expect(menuBounds).toEqual({ height: 46, width: 46, x: 790, y: 8 });
    expect(await menu.locator('.zerith-button-art').evaluate(node => getComputedStyle(node, '::before').maskImage)).toContain('bars.svg');
    const menuTarget = await center(menu);
    await down(menuTarget);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...menuTarget, x: menuTarget.x - 40 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [menuTarget] });
    await up();
    await expect(page.getByRole('status').filter({ hasText: secondLine })).toHaveCount(1);
    await tap(await center(menu));
    await expect(resume).toBeVisible();
    await expect(menu).toBeHidden();
    await shell(page).getByRole('button', { exact: true, name: 'Settings' }).click();
    const uiScale = shell(page).getByRole('slider', { name: 'UI scale' });
    await uiScale.press('End');
    await expect(uiScale).toHaveValue('2');
    await shell(page).getByRole('checkbox', { name: 'High contrast' }).check();
    await shell(page).getByRole('button', { exact: true, name: 'Back' }).click();
    await resume.scrollIntoViewIfNeeded();
    await tap(await center(resume));
    await expect(menu).toBeFocused();
    expect(await menu.boundingBox()).toEqual(menuBounds);
    await expect(menu).toHaveCSS('border-top-color', 'rgb(255, 255, 255)');
    await tap(await center(canvas));
    await expect(advance).toHaveAttribute('aria-disabled', 'true');

    const sideGutter = { x: 12, y: 150 };
    await tap(sideGutter);
    await expect(advance).toHaveAttribute('aria-disabled', 'true');
    await down(sideGutter);
    await expect(resume).toBeVisible();
    await up();
    await tap(await center(resume));
    const firstChoice = page.getByRole('button', { exact: true, name: choose });
    await expect(firstChoice).toBeVisible();
    await firstChoice.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'The letter was meant for you.' })).toHaveCount(1);
    await touch.detach();
});

test('holding Game menu restores focus whether the timer or release opens pause', async ({ page }) => {
    await setup(page, { android: true });
    await start(page);
    const menu = page.getByRole('button', { exact: true, name: 'Game menu' });
    const resume = shell(page).getByRole('button', { exact: true, name: 'Resume' });
    const touch = await page.context().newCDPSession(page);
    const rect = await menu.boundingBox();
    const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    for (const delayed of [false, true]) {
        await page.locator('canvas').focus();
        if (delayed) await page.evaluate(() => {
            const schedule = globalThis.setTimeout;
            globalThis.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 550 ? 60_000 : delay, ...args);
        });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center], timestamp: Date.now() / 1000 - 1 });
        if (delayed) await expect(shell(page)).toBeHidden();
        else await expect(resume).toBeVisible();
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect(resume).toBeFocused();
        await resume.click();
        await expect(menu).toBeFocused();
        await expect(dialogue(page)).toHaveCount(1);
    }
    await touch.detach();
});

test('player button art preserves labels and uses each fallback while custom images load or fail', async ({ page }) => {
    const backRequested = Promise.withResolvers();
    const failBack = Promise.withResolvers();
    await page.route('**/assets/back.png', async route => {
        backRequested.resolve();
        await failBack.promise;
        await route.fulfill({ status: 404 });
    });
    await page.route('**/assets/green%20gear.svg', route => route.fulfill({
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#32cc75"/></svg>',
        contentType: 'image/svg+xml',
    }));
    await page.route('**/assets/menu.png', route => route.fulfill({
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lRUAAAAASUVORK5CYII=', 'base64'),
        contentType: 'image/png',
    }));
    const button = name => shell(page).getByRole('button', { exact: true, name });
    const gear = button('Preferences').locator('.zerith-button-art');
    const back = button('Back').locator('.zerith-button-art');
    const mask = node => getComputedStyle(node, '::before').maskImage;

    try {
        await setup(page, {
            android: true,
            player: { actionLabels: { settings: 'Preferences' }, buttonArt: {
                back: 'assets/back.png', menu: 'assets/menu.png', settings: 'assets/green gear.svg',
            } },
        });
        await expect(button('Preferences')).toHaveText('Preferences');
        await expect(gear).toHaveAttribute('aria-hidden', 'true');
        await expect(gear.locator('img')).toHaveCSS('visibility', 'visible');
        await expect(gear.locator('img')).toHaveAttribute('src', /\/assets\/green%20gear\.svg$/u);
        await button('Preferences').press('Enter');
        await backRequested.promise;
        await expect(button('Back')).toBeFocused();
        await expect(back.locator('img')).toHaveCSS('visibility', 'hidden');
        await expect.poll(() => back.evaluate(mask)).toContain('arrow-left.svg');
        expect(await back.evaluate(node => getComputedStyle(node, '::before').visibility)).toBe('visible');
        failBack.resolve();
        await expect(back.locator('img')).toHaveCount(0);
        await expect(button('Back')).toBeFocused();
        await button('Back').press('Enter');
        await expect(button('Preferences')).toBeFocused();

        await start(page);
        const menu = page.getByRole('button', { exact: true, name: 'Game menu' });
        await expect(menu.locator('img')).toHaveCSS('visibility', 'visible');
        await expect(menu.locator('img')).toHaveCSS('pointer-events', 'none');
        const touch = await page.context().newCDPSession(page);
        const menuRect = await menu.boundingBox();
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
            { x: menuRect.x + menuRect.width / 2, y: menuRect.y + menuRect.height / 2 },
        ] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await expect(button('Resume')).toBeVisible();
        await button('Resume').click();
        await expect(menu).toBeFocused();
        await touch.detach();
    } finally {
        failBack.resolve();
    }
});

test('gamepad menus handle focus, confirm, back and held buttons on resume', async ({ page }) => {
    await page.addInitScript(() => {
        globalThis.padProbe = { axes: [0, 0], buttons: Array.from({ length: 16 }, () => ({ pressed: false })) };
        Object.defineProperty(navigator, 'getGamepads', { value: () => [globalThis.padProbe] });
    });
    await setup(page);
    await start(page);
    await page.evaluate(() => { globalThis.padProbe.buttons[9].pressed = true; });
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(shell(page)).toBeHidden();
    await expect(dialogue(page)).toHaveCount(1);
    await page.evaluate(() => { globalThis.padProbe.buttons[9].pressed = false; });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => { globalThis.padProbe.buttons[9].pressed = true; });
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
    await page.evaluate(() => { globalThis.padProbe.buttons[9].pressed = false; globalThis.padProbe.buttons[13].pressed = true; });
    await expect(shell(page).getByRole('button', { name: 'Save', exact: true })).toBeFocused();
    await page.evaluate(() => { globalThis.padProbe.buttons[13].pressed = false; globalThis.padProbe.buttons[0].pressed = true; });
    await expect(shell(page).getByRole('heading', { name: 'Save game' })).toBeVisible();
    await page.evaluate(() => { globalThis.padProbe.buttons[0].pressed = false; globalThis.padProbe.buttons[1].pressed = true; });
    await expect(shell(page).getByRole('heading', { name: 'Paused' })).toBeVisible();
});

test('Auto-Advance enabled in Settings holds the current line until resume', async ({ page }) => {
    await setup(page);
    await start(page);
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await shell(page).getByRole('checkbox', { name: 'Auto-Advance' }).check();
    await page.waitForTimeout(1700);
    await expect(dialogue(page)).toHaveCount(1);
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(page.locator('[role="status"]').filter({ hasText: 'The promise is simple: every line should be easy to find again.' })).toHaveCount(1);
});


test('save write failures preserve the existing slot and keep the menu usable', async ({ page }) => {
    await setup(page, { id: 'platform-four' });
    await start(page);
    await page.keyboard.press('s');
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    await expect(shell(page).getByRole('status')).toHaveText('Saved to slot 1.');
    const original = await page.evaluate(() => localStorage.getItem('zerith:web:platform-four:zerith_save_1'));
    await page.evaluate(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
            if (key.endsWith(':zerith_save_1')) throw new DOMException('Storage is full.', 'QuotaExceededError');
            return write.call(this, key, value);
        };
    });
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(shell(page).getByRole('status')).toHaveText('Storage is full.');
    expect(await page.evaluate(() => localStorage.getItem('zerith:web:platform-four:zerith_save_1'))).toBe(original);
    await shell(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(shell(page).getByRole('heading', { name: 'Save game' })).toBeVisible();
});


test('authored menu appearance reaches title and pause with responsive controls', async ({ page }) => {
    await setup(page, { player: {
        titleAlignment: 'right', menuFont: 'serif', menuFontSize: 20, menuWidth: 500,
        buttonHeight: 60, cornerStyle: 'pill', panelColor: '#123456', panelOpacity: .8,
        textColor: '#eeeeee', buttonColor: '#654321', backgroundOpacity: .3,
    } });
    const root = shell(page);
    await expect(root).toHaveAttribute('data-title-alignment', 'right');
    const appearance = await root.evaluate(element => {
        const panel = element.querySelector('.zerith-shell-panel');
        const button = element.querySelector('.zerith-shell-menu button:last-child');
        const style = getComputedStyle(element);
        return { font: style.fontFamily, size: style.fontSize, color: style.color,
            panel: getComputedStyle(panel).backgroundColor, radius: getComputedStyle(button).borderRadius,
            height: button.getBoundingClientRect().height, button: getComputedStyle(button).backgroundColor,
            fits: element.scrollWidth <= element.clientWidth };
    });
    expect(appearance).toMatchObject({ font: 'Georgia, serif', size: '20px', color: 'rgb(238, 238, 238)',
        panel: 'rgba(18, 52, 86, 0.8)', radius: '999px', button: 'rgb(101, 67, 33)', fits: true });
    expect(appearance.height).toBeGreaterThanOrEqual(60);
    await start(page);
    await page.keyboard.press('Escape');
    await expect(root.getByRole('heading', { name: 'Paused' })).toBeVisible();
    expect(await root.getByRole('button', { name: 'Resume', exact: true }).evaluate(element => getComputedStyle(element).minHeight)).toBe('60px');
});
