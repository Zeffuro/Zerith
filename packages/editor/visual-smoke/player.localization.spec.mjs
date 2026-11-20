import { expect, test } from '@playwright/test';

const shell = page => page.locator('.zerith-player-shell');
const line = (lineId, text) => ({ instant: true, lineId, speaker: '', text, type: 'dialogue' });
const savedKey = 'zerith:web:locale-runtime-check:zerith_save_1';
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function setup(page) {
    await page.route('**/src/main.ts', async route => {
        const response = await route.fetch();
        const source = await response.text();
        expect(source).toContain('await bootstrapPlayer({');
        await route.fulfill({ response, body: source.replace('await bootstrapPlayer({', 'globalThis.localeEngine = await bootstrapPlayer({') });
    });
    await page.route('**/engine.config.json', route => route.fulfill({ json: {
        accessibility: { captions: true, reducedMotion: true, typewriterSpeedMultiplier: 0 },
        audio: { defaultBlipUrl: null, muted: true }, player: {},
    } }));
    const en = { locale: 'en', namespaces: { chapter: { tail: 'English tail' }, sharedMacro: { greeting: 'Hello {name}', option: 'English option', branch: 'English branch' } } };
    const fr = { locale: 'fr', namespaces: { chapter: { tail: 'Fin française' }, sharedMacro: { greeting: 'Bonjour {name}', option: 'Option française', branch: 'Branche française' } } };
    await page.route('**/game.json', route => route.fulfill({ json: {
        schemaVersion: 2, id: 'locale-runtime-check', title: 'Locale runtime check', startScene: 'intro',
        scenes: { intro: '/locale-scene.zerith' }, macros: '/locale-macros.json',
        localization: { defaultLocale: 'en', locales: { en, fr: '/locales/fr.json' }, macroNamespaces: { conversation: 'sharedMacro' } },
    } }));
    await page.route('**/locales/fr.json', route => route.fulfill({ json: fr }));
    await page.route('**/locale-scene.zerith', route => route.fulfill({ body: 'scene intro\nnamespace chapter\nset name = "Ada"\ncall conversation\n: "Source tail" [lineId="tail",instant=true]\n', contentType: 'text/plain' }));
    await page.route('**/locale-macros.json', route => route.fulfill({ json: { conversation: [
        line('greeting', 'Source hello {name}'),
        { type: 'choice', options: [{ label: 'Source option', labelId: 'option', commands: [line('branch', 'Source branch')] }] },
    ] } }));
    await page.goto('http://127.0.0.1:1423/');
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(shell(page)).toBeHidden();
}

async function expectQuietLine(page, text) {
    await expect(page.locator('#game-canvas')).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
        const node = globalThis.localeEngine?.getHandler('dialogue')?.renderer?.messageText;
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
    await expect(page.getByRole('status').filter({ hasText: text })).toHaveCount(1);
}

async function save(page, overwrite = false) {
    await settle(page);
    await page.keyboard.press('s');
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    if (overwrite) await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(shell(page).getByRole('status')).toHaveText('Saved to slot 1.');
    const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), savedKey);
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    return saved;
}

async function language(page, label) {
    await settle(page);
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'Settings', exact: true }).click();
    await shell(page).getByRole('combobox', { name: 'Language', exact: true }).selectOption({ label });
    await expect(shell(page)).toContainText('Language applies when starting a new game or loading a save.');
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
}

async function load(page, quiet = false) {
    if (quiet) await watchQuietRestore(page);
    await settle(page);
    await page.keyboard.press('l');
    await shell(page).getByRole('button', { name: 'Slot 1', exact: false }).click();
    await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    if (quiet) { await expect(shell(page)).toBeHidden(); await settle(page); await expectQuietRestore(page); }
}

test.beforeEach(async ({ page }) => {
    page.__localeErrors = [];
    page.on('pageerror', error => page.__localeErrors.push(error.message));
});
test.afterEach(async ({ page }) => { expect(page.__localeErrors).toEqual([]); });

test('localizes writer namespaces and nested macro choices at presentation time across language changes and saves', async ({ page }) => {
    await setup(page);
    await expectLine(page, 'Hello Ada');
    const first = await save(page);
    expect(first.continuation.replay.command.text).toBe('Source hello {name}');
    await language(page, 'fr');
    await expectLine(page, 'Hello Ada');
    await load(page, true);
    await expect(shell(page)).toBeHidden();
    await expectQuietLine(page, 'Bonjour Ada');
    const second = await save(page, true);
    expect(second.continuation.sourceFingerprint).toBe(first.continuation.sourceFingerprint);
    expect(second.continuation.replay.command.text).toBe('Source hello {name}');
    await page.keyboard.press('Space');
    await expect.poll(() => page.evaluate(() => globalThis.localeEngine.flow.currentInteraction)).toBe('choice');
    expect(await page.evaluate(() => {
        const labels = [];
        const visit = node => { if (typeof node.text === 'string') labels.push(node.text); for (const child of node.children ?? []) visit(child); };
        visit(globalThis.localeEngine.display.getLayer('ui'));
        return labels;
    })).toContain('Option française');
    expect(await page.evaluate(() => globalThis.localeEngine.flow.captureSaveContinuation().replay.command.options[0].label)).toBe('Source option');
    await settle(page);
    await page.keyboard.press('Enter');
    await expectLine(page, 'Branche française');
    await page.keyboard.press('Space');
    await expectLine(page, 'Fin française');
    const history = await page.evaluate(() => globalThis.localeEngine.history.getAll().map(entry => entry.text));
    expect(history).toContain('Hello Ada');
    expect(history).toContain('Branche française');
    expect(history).not.toContain('Bonjour Ada');
    expect(await page.evaluate(() => globalThis.localeEngine.readProgress.getAllAuthored())).toContainEqual({ lineId: 'greeting', unit: { kind: 'macro', name: 'conversation' } });
});

test('keeps the active language after a failed load and preserves source text as an explicit persisted selection', async ({ page }) => {
    await setup(page);
    await expectLine(page, 'Hello Ada');
    await save(page);
    await language(page, 'fr');
    await page.evaluate(key => {
        const saved = JSON.parse(localStorage.getItem(key));
        saved.continuation.sourceFingerprint = 'changed-content';
        localStorage.setItem(key, JSON.stringify(saved));
    }, savedKey);
    await load(page);
    await expect(shell(page).getByRole('status')).toContainText('content changed');
    await shell(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Back', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Resume', exact: true }).click();
    await page.keyboard.press('Space');
    await expect.poll(() => page.evaluate(() => globalThis.localeEngine.flow.currentInteraction)).toBe('choice');
    await settle(page);
    await page.keyboard.press('Enter');
    await expectLine(page, 'English branch');
    await language(page, 'Source text');
    await page.keyboard.press('Escape');
    await shell(page).getByRole('button', { name: 'Return to title', exact: true }).click();
    await shell(page).getByRole('button', { name: 'Confirm', exact: true }).click();
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await expectLine(page, 'Source hello Ada');
    await page.reload();
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await expectLine(page, 'Source hello Ada');
});
