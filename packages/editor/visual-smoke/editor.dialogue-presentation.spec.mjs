import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, setup, test } from './authoringHelpers.mjs';

const line = 'Watch{wait:1300} the clock.';
const revealedLine = 'Watch the clock.';
const original = '# Keep stage notes.\r\nscene intro\r\n'
    + 'command {"type":"sprite","action":"show","id":"ada","pose":"neutral","xRatio":0.5,"yRatio":0.5,"anchorX":0.5,"anchorY":0.5,"heightRatio":0.6}\r\n'
    + `ada: "${line}" [lineId="ada.explain", voice="/assets/line.wav", presentation={ "custom": "keep" }] # preserve\r\n`
    + ': "Next line." [lineId="ada.next", instant=true]\r\n';

function recording(milliseconds, frequency) {
    const samples = milliseconds * 8;
    const bytes = Buffer.alloc(44 + samples * 2);
    bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(8_000, 24); bytes.writeUInt32LE(16_000, 28); bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
    for (let sample = 0; sample < samples; sample++) bytes.writeInt16LE(Math.round(1000 * Math.sin(sample * frequency * Math.PI / 4000)), 44 + sample * 2);
    return bytes;
}

function projectFiles() {
    const image = color => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${color}"/></svg>`;
    return Object.fromEntries(Object.entries({
        'game.json': {
            characters: { ada: { animations: { alternate: { frames: ['/assets/open.svg', '/assets/talk.svg'], loop: true, speed: 90 } },
                displayName: 'Ada', name: 'ada', poses: { close: '/assets/close.svg', neutral: '/assets/neutral.svg', open: '/assets/open.svg' } } },
            schemaVersion: 2, scenes: { intro: '/scenes/intro.zerith' }, startScene: 'intro', title: 'Line Timeline Check',
        },
        'engine.config.json': { accessibility: { captions: true, reducedMotion: false }, audio: { defaultBlipUrl: null }, schemaVersion: 2 },
        'scenes/intro.zerith': original,
        'assets/neutral.svg': image('#888888'),
        'assets/open.svg': image('#ff0000'),
        'assets/talk.svg': image('#dd0000'),
        'assets/close.svg': image('#0000ff'),
        'assets/line.wav': recording(740, 220),
        'assets/clack.wav': recording(160, 420),
    }).map(([name, value]) => [
        name, Buffer.from(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).toString('base64'),
    ]));
}

async function observeAudio(context) {
    await context.addInitScript(() => {
        globalThis.lineTimelineAudio = [];
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args) {
            const duration = Math.round((this.buffer?.duration ?? 0) * 1_000);
            if (duration) globalThis.lineTimelineAudio.push(duration);
            return start.apply(this, args);
        };
    });
}

test('authors a dialogue presentation in Writer and plays its poses, camera and sound in Preview and Player', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await observeAudio(page);
    await setup(page);
    const root = await mountFixture(page, projectFiles());
    await openFixture(page, root);
    const path = `${root}/scenes/intro.zerith`;
    await page.evaluate(async path => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(path, 'intro.zerith', { forceView: 'timeline' }), path);
    await dock(page, 'editor');
    if (testInfo.project.name === 'chromium-compact') {
        await page.getByTitle('Editor Theme', { exact: true }).selectOption('classicLight');
    }
    await page.locator('[data-node-path="1"]').click({ position: { x: 10, y: 10 } });
    await dock(page, 'inspector');
    if (testInfo.project.name === 'chromium-compact') {
        await page.locator('.flexlayout__tabset_tabbar_outer').filter({ hasText: 'Inspector' })
            .getByRole('button', { name: 'Maximize tabset', exact: true }).click();
    }

    const summary = page.locator('summary').filter({ hasText: /^Presentation timeline/u });
    const timeline = page.locator('details').filter({ has: summary });
    await summary.click();
    await timeline.getByLabel('Start pose').selectOption('ada.open');
    await timeline.getByLabel('End pose').selectOption('ada.close');
    await timeline.getByLabel('Talk animation').selectOption('animation:alternate');
    await timeline.getByRole('button', { name: 'Add cue', exact: true }).click();
    const camera = timeline.locator('fieldset').nth(0);
    await camera.getByLabel('Effect').selectOption('camera');
    await camera.getByLabel('Zoom', { exact: true }).fill('2');
    await camera.getByLabel('Travel each way (ms)').fill('110');
    await camera.getByLabel('Hold (ms)').fill('650');
    await timeline.screenshot({ path: testInfo.outputPath('dialogue-presentation.png') });
    await timeline.getByRole('button', { name: 'Add cue', exact: true }).click();
    const sound = timeline.locator('fieldset').nth(1);
    await sound.getByLabel('At (ms)').fill('1050');
    await sound.getByLabel('Effect').selectOption('sfx');
    await sound.getByLabel('Sound asset').fill('/assets/clack.wav');
    await sound.getByLabel('Sound asset').press('Enter');

    const saved = () => page.evaluate(async path => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(path), path);
    expect(await saved()).toBe(original);
    await page.evaluate(async () => (await import('/src/store/actions/globalShortcutActions.ts')).executeGlobalShortcutAction('save'));
    const nextSource = await saved();
    const parsed = await page.evaluate(async text => {
        const response = await (await import('/src/services/sceneDocuments/reader.ts')).compileSceneDocument('/intro.zerith', text);
        return response.result.success ? response.result.scene.commands[1] : response.result.diagnostics;
    }, nextSource);
    expect(parsed).toMatchObject({ lineId: 'ada.explain', text: line, voice: '/assets/line.wav', presentation: {
        cues: [
            { at: 0, effect: { duration: 110, hold: 650, type: 'camera', zoom: 2 } },
            { at: 1050, effect: { assetUrl: '/assets/clack.wav', type: 'sfx' } },
        ], custom: 'keep', endPose: 'ada.close', startPose: 'ada.open', talkAnimation: 'alternate',
    } });
    expect(nextSource.replace(/presentation=\{.*\}/u, 'presentation={ "custom": "keep" }')).toBe(original);

    await dock(page, 'preview');
    const preview = await page.evaluateHandle(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        return () => {
            const engine = useEngineBridgeStore.getState().engine;
            return engine && { camera: engine.display.getLayer('sprites').scale.x, current: engine.stateManager.system.dialogue?.text,
                pose: engine.stateManager.system.sprites.ada?.pose, settled: engine.flow.currentPresentationSettled,
                talking: engine.stateManager.system.sprites.ada?.animation };
        };
    });
    await page.waitForFunction(read => Boolean(read()), preview);
    const [shot] = await Promise.all([
        page.waitForFunction(read => {
            const frame = read();
            return frame?.camera === 2 && frame;
        }, preview, { timeout: 15_000 }),
        page.getByTitle('Play Preview', { exact: true }).click(),
    ]);
    expect(await shot.jsonValue()).toMatchObject({ camera: 2, pose: 'open', settled: false, talking: 'alternate' });
    await expect.poll(() => preview.evaluate(read => read()), { timeout: 15_000 }).toMatchObject({ camera: 1, current: line, pose: 'close', settled: true });
    await expect.poll(() => page.evaluate(() => globalThis.lineTimelineAudio)).toEqual([740, 160]);
    await page.getByTitle('Stop Preview', { exact: true }).click();

    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const dialog = page.getByRole('dialog', { name: 'Export Game' });
    await dialog.getByLabel('Export for').selectOption('generic-web');
    await dialog.getByText('Advanced', { exact: true }).click();
    await dialog.getByLabel('Base URL').fill('/line-timeline/');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const zip = unzipSync(await readFile(await (await downloading).path()));
    const compiled = JSON.parse(Buffer.from(zip['zerith.content.json']).toString('utf8'));
    expect(compiled.scenes.intro.dependencies.audio).toEqual(['/assets/clack.wav', '/assets/line.wav']);
    expect(Buffer.from(zip['scenes/intro.zerith']).toString('utf8')).toBe(nextSource);
    const runtime = await page.context().newPage();
    await observeAudio(runtime);
    runtime.on('pageerror', error => errors.push(error.message));
    try {
        await runtime.route('**/line-timeline/**', route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.slice('/line-timeline/'.length)) || 'index.html';
            if (!zip[name]) return route.fulfill({ status: 404 });
            const type = { css: 'text/css', html: 'text/html', js: 'text/javascript', svg: 'image/svg+xml', wav: 'audio/wav', zerith: 'text/plain' }[name.split('.').at(-1)] ?? 'application/json';
            return route.fulfill({ body: Buffer.from(zip[name]), contentType: type });
        });
        await runtime.goto('http://127.0.0.1:1422/line-timeline/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click({ timeout: 10_000 });
        await expect(runtime.getByRole('status').filter({ hasText: revealedLine })).toHaveCount(1);
        await expect.poll(() => runtime.evaluate(() => globalThis.lineTimelineAudio)).toEqual([740, 160]);
        await expect.poll(async () => {
            await runtime.keyboard.press('Space');
            return runtime.getByRole('status').filter({ hasText: 'Next line.' }).count();
        }).toBe(1);
    } finally {
        await runtime.close();
    }
    expect(errors).toEqual([]);
});
