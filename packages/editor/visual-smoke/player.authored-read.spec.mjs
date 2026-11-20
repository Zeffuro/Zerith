import { expect, test } from '@playwright/test';

const shell = page => page.locator('.zerith-player-shell');
const line = (lineId, text, instant = true, extra = {}) => ({ type: 'dialogue', speaker: '', lineId, text, instant, ...extra });
const slowText = label => `${label}. ${'Unrevealed authored text. '.repeat(200)}`;
const legacyKey = id => `zerith:web:${encodeURIComponent(id)}:zerith_read_progress:${encodeURIComponent(id)}`;
const authoredKey = id => `${legacyKey(id)}:authored-v2`;
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function snapshot(page) {
    return page.evaluate(() => {
        const engine = globalThis.authoredReadEngine;
        const handler = engine?.getHandler('dialogue');
        const node = handler?.renderer?.messageText;
        const context = engine?.flow.currentPresentationContext;
        return { read: handler?.getReadSnapshot(), mode: handler?.getSkipMode(), settled: engine?.flow.currentPresentationSettled,
            executionScene: context?.executionScene, origin: context?.provenance.origin,
            message: node?.text, visible: node?.visible, attached: !!node?.parent && !node?.destroyed,
            progress: engine?.readProgress.getAllAuthored?.() };
    });
}

async function expectAnnounced(page, text) {
    await expect(page.locator('[aria-live="polite"][role="status"]')).toHaveText(`Narrator: ${text.trim()}`);
    await expect(page.locator('#game-canvas')).toBeVisible();
}

async function expectRendered(page, text) {
    await expect.poll(() => snapshot(page)).toMatchObject({ message: text, visible: true, attached: true });
}

async function expectTyping(page, text, reference) {
    await expectAnnounced(page, text);
    await expect.poll(() => snapshot(page)).toMatchObject({ read: { revealed: false, wasRead: false }, settled: false, visible: true, attached: true });
    const before = await snapshot(page);
    expect(before.read.authoredReference).toEqual(reference);
    expect(before.mode).toBeUndefined();
    expect(before.message).not.toBe(text); expect(text.startsWith(before.message)).toBe(true);
    await settle(page);
    const after = await snapshot(page);
    expect(after.read.revealed).toBe(false); expect(after.message).not.toBe(text);
}

async function manualReveal(page, text) {
    await page.keyboard.up('Control'); await page.keyboard.press('Space');
    await expectRendered(page, text);
    await expect.poll(() => snapshot(page)).toMatchObject({ read: { revealed: true }, settled: true });
}

async function start(page) {
    await shell(page).getByRole('button', { name: 'New Game', exact: true }).click();
    await expect(shell(page)).toBeHidden();
}

async function setup(page, fixture, seeds = []) {
    if (seeds.length > 0) await page.addInitScript(entries => {
        for (const [key, raw] of entries) if (localStorage.getItem(key) === null) localStorage.setItem(key, raw);
    }, seeds);
    await page.route('**/src/main.ts', async route => {
        const response = await route.fetch(), source = await response.text();
        expect(source).toContain('await bootstrapPlayer({');
        await route.fulfill({ response, body: source.replace('await bootstrapPlayer({', 'globalThis.authoredReadEngine = await bootstrapPlayer({') });
    });
    await page.route('**/engine.config.json', route => route.fulfill({ json: {
        accessibility: { captions: true, reducedMotion: false, typewriterSpeedMultiplier: 4 },
        audio: { defaultBlipUrl: null, muted: true }, player: {},
    } }));
    await page.route('**/game.json', route => route.fulfill({ json: {
        schemaVersion: 2, id: fixture.id, title: 'Authored read check', startScene: fixture.startScene,
        scenes: Object.fromEntries(Object.keys(fixture.scenes).map(name => [name, `/authored-scenes/${encodeURIComponent(name)}.json`])),
        macros: '/authored-macros.json',
    } }));
    await page.route('**/authored-scenes/*.json', route => {
        const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1).slice(0, -5));
        return route.fulfill({ json: { schemaVersion: 2, commands: fixture.scenes[name] } });
    });
    await page.route('**/authored-macros.json', route => route.fulfill({ json: fixture.macros ?? {} }));
    await page.goto('http://127.0.0.1:1423/'); await start(page);
}

test.beforeEach(async ({ page }) => { page.__authoredReadErrors = []; page.on('pageerror', error => page.__authoredReadErrors.push(error.message)); });
test.afterEach(async ({ page }) => { await page.keyboard.up('Control'); expect(page.__authoredReadErrors).toEqual([]); });

test('a known scene ID never skips an unseen macro with the same exact unit name and ID', async ({ page }) => {
    const id = 'authored-scene-macro-collision', unseen = slowText('Unseen macro');
    await setup(page, { id, startScene: 'same', scenes: { same: [line('shared', 'Known scene'), { type: 'call', name: 'same' }, line('root-tail', 'Root tail')] },
        macros: { same: [line('shared', unseen, false), line('macro-tail', 'Macro tail')] } });
    await expectAnnounced(page, 'Known scene'); await expectRendered(page, 'Known scene');
    await expect.poll(() => snapshot(page)).toMatchObject({ read: { revealed: true }, progress: [{ lineId: 'shared', unit: { kind: 'scene', name: 'same' } }] });
    await page.keyboard.down('Control');
    await expectTyping(page, unseen, { lineId: 'shared', unit: { kind: 'macro', name: 'same' } });
    expect((await snapshot(page)).progress).not.toContainEqual({ lineId: 'shared', unit: { kind: 'macro', name: 'same' } });
    expect(await page.evaluate(key => localStorage.getItem(key), legacyKey(id))).toBeNull();
});

test('a queued macro tail under scene B remains unseen after B shared was read before reload', async ({ page }) => {
    const id = 'authored-queued-macro-collision', unseen = slowText('Queued macro tail');
    const fixture = { id, startScene: 'B', scenes: { A: [{ type: 'call', name: 'hop' }], B: [line('shared', 'Known scene B'), line('b-tail', 'Scene B tail')] },
        macros: { hop: [{ type: 'jump', to: 'B' }, line('shared', unseen, false), line('hop-tail', 'Macro after jump')] } };
    await setup(page, fixture); await expectAnnounced(page, 'Known scene B'); await expectRendered(page, 'Known scene B');
    await expect.poll(() => snapshot(page)).toMatchObject({ progress: [{ lineId: 'shared', unit: { kind: 'scene', name: 'B' } }] });
    fixture.startScene = 'A'; await page.reload(); await start(page);
    await expectAnnounced(page, unseen); await page.keyboard.down('Control');
    await expectTyping(page, unseen, { lineId: 'shared', unit: { kind: 'macro', name: 'hop' } });
    const current = await snapshot(page);
    expect(current.executionScene).toBe('B');
    expect(current.origin).toMatchObject({ kind: 'authored', address: { unit: { kind: 'macro', name: 'hop' }, path: [1] } });
    expect(current.progress).toContainEqual({ lineId: 'shared', unit: { kind: 'scene', name: 'B' } });
    expect(current.progress).not.toContainEqual({ lineId: 'shared', unit: { kind: 'macro', name: 'hop' } });
    expect(await page.evaluate(key => localStorage.getItem(key), legacyKey(id))).toBeNull();
});

test('same-unit duplicate IDs stay untrackable despite a v2 marker while opaque metadata is ignored', async ({ page }) => {
    const id = 'authored-duplicate-id', first = slowText('First duplicate'), second = slowText('Second duplicate');
    const seed = JSON.stringify({ version: 2, lines: [['scene', 'A', 'duplicate']] });
    await setup(page, { id, startScene: 'A', scenes: { A: [line('duplicate', first, false), line('duplicate', second, false),
        line('unique', 'Genuine opaque-safe unique line', true, { opaque: { nested: { type: 'dialogue', lineId: 'unique', speaker: '', text: 'Fake duplicate' } } }), line('tail', 'Tail')] } }, [[authoredKey(id), seed]]);
    await expectAnnounced(page, first); await page.keyboard.down('Control'); await expectTyping(page, first, undefined);
    expect(await page.evaluate(key => localStorage.getItem(key), authoredKey(id))).toBe(seed);
    await manualReveal(page, first); await page.keyboard.press('Space');
    await expectAnnounced(page, second); await page.keyboard.down('Control'); await expectTyping(page, second, undefined);
    expect(await page.evaluate(key => localStorage.getItem(key), authoredKey(id))).toBe(seed);
    await manualReveal(page, second); await page.keyboard.press('Space');
    await expectAnnounced(page, 'Genuine opaque-safe unique line'); await expectRendered(page, 'Genuine opaque-safe unique line');
    await expect.poll(() => snapshot(page)).toMatchObject({ read: { authoredReference: { lineId: 'unique', unit: { kind: 'scene', name: 'A' } }, revealed: true, wasRead: false } });
    const progress = (await snapshot(page)).progress;
    expect(progress).toContainEqual({ lineId: 'duplicate', unit: { kind: 'scene', name: 'A' } });
    expect(progress).toContainEqual({ lineId: 'unique', unit: { kind: 'scene', name: 'A' } });
    expect(await page.evaluate(key => localStorage.getItem(key), legacyKey(id))).toBeNull();
});

test('legacy v1 bytes never authorize skipping and canonical progress begins only after genuine reveal', async ({ page }) => {
    const id = 'authored-no-legacy-promotion', first = slowText('Legacy does not prove authored read'), tail = slowText('Unread canonical tail');
    const seed = '{"version":1,"lines":[["A","legacy"]]}';
    await setup(page, { id, startScene: 'A', scenes: { A: [line('legacy', first, false), line('tail', tail, false)] } }, [[legacyKey(id), seed]]);
    expect(await page.evaluate(() => globalThis.authoredReadEngine.readProgress.getAll())).toEqual([{ namespace: 'A', lineId: 'legacy' }]);
    await expectAnnounced(page, first); await page.keyboard.down('Control');
    await expectTyping(page, first, { lineId: 'legacy', unit: { kind: 'scene', name: 'A' } });
    expect(await page.evaluate(key => localStorage.getItem(key), legacyKey(id))).toBe(seed);
    expect(await page.evaluate(key => localStorage.getItem(key), authoredKey(id))).toBeNull();
    await manualReveal(page, first);
    await expect.poll(() => snapshot(page)).toMatchObject({ progress: [{ lineId: 'legacy', unit: { kind: 'scene', name: 'A' } }] });
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), authoredKey(id))).toEqual({ version: 2, lines: [['scene', 'A', 'legacy']] });
    expect(await page.evaluate(key => localStorage.getItem(key), legacyKey(id))).toBe(seed);
    await page.reload(); await start(page); await expectAnnounced(page, first);
    await expect.poll(() => snapshot(page)).toMatchObject({ read: { wasRead: true, revealed: false } });
    await page.keyboard.down('Control');
    await expectTyping(page, tail, { lineId: 'tail', unit: { kind: 'scene', name: 'A' } });
    expect((await snapshot(page)).progress).toEqual([{ lineId: 'legacy', unit: { kind: 'scene', name: 'A' } }]);
    expect(await page.evaluate(key => localStorage.getItem(key), legacyKey(id))).toBe(seed);
});
