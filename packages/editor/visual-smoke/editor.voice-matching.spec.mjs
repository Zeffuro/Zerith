import { expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const folder = 'assets/voice';
const sceneClip = `${folder}/custom.chapter/shared.wav`;
const macroClip = `${folder}/custom.macro/shared.wav`;
const ambiguousClip = `${folder}/custom.chapter/duplicate.wav`;
const source = 'scene intro\nnamespace custom.chapter\n'
    + ': "Matched scene" [lineId="shared",instant=true]\ncall conversation\n'
    + ': "Explicit wins" [lineId="explicit",instant=true,voice="assets/manual.wav"]\n'
    + ': "Locale wins" [lineId="localized",instant=true,voice="assets/manual.wav"]\n'
    + ': "Missing recording" [lineId="missing",instant=true]\n'
    + ': "Ambiguous recording" [lineId="duplicate",instant=true]\n';

function recording(seconds) {
    const samples = Math.round(seconds * 8_000);
    const bytes = Buffer.alloc(44 + samples * 2);
    bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(8_000, 24); bytes.writeUInt32LE(16_000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36); bytes.writeUInt32LE(samples * 2, 40);
    for (let sample = 0; sample < samples; sample++) bytes.writeInt16LE(Math.round(800 * Math.sin(sample * 2 * Math.PI * 220 / 8_000)), 44 + sample * 2);
    return bytes.toString('base64');
}

async function captureVoiceStarts(page) {
    await page.addInitScript(() => {
        globalThis.recordedVoiceStarts = [];
        globalThis.recordedVoiceOffsets = [];
        globalThis.voiceStartTimes = [];
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args) {
            const milliseconds = Math.round((this.buffer?.duration ?? 0) * 1_000);
            if (milliseconds > 0) {
                globalThis.recordedVoiceStarts.push(milliseconds);
                globalThis.recordedVoiceOffsets.push(args[1]);
                globalThis.voiceStartTimes.push(performance.now());
            }
            return start.apply(this, args);
        };
    });
}

const starts = page => page.evaluate(() => globalThis.recordedVoiceStarts);
const engineState = page => page.evaluate(async () => {
    const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
    const engine = useEngineBridgeStore.getState().engine;
    return { settled: engine?.flow.currentPresentationSettled, text: engine?.stateManager.system.dialogue?.text };
});
const previewNext = page => page.evaluate(async () => {
    const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
    return useEngineBridgeStore.getState().engine.flow.playNext();
});

test('authors localized recordings and presentation resources from the Localization Workspace', async ({ page }, testInfo) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await captureVoiceStarts(page);
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    const writer = 'scene intro\nnamespace chapter\ncall stage\n: "Original scene" [lineId="shared",instant=true]\ncall conversation\n';
    const image = color => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="${color}"/></svg>`;
    const knownMacro = { 'macro.conversation': { shared: '/assets/macro-fr.wav' } };
    const locale = { locale: 'fr', namespaces: { chapter: { shared: 'Scène française' }, 'macro.conversation': { shared: 'Macro française' } } };
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { captions: true, reducedMotion: true }, audio: { defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, characters: {}, items: {}, macros: '/macros.json', scenes: { intro: '/scenes/intro.zerith' }, startScene: 'intro',
        voiceMatching: { directory: 'assets/voice', extension: 'wav' }, localization: { defaultLocale: 'fr', locales: { fr: '/locales/fr.json' },
            profiles: { fr: { custom: 'keep', voices: knownMacro } } } }));
    Object.assign(files, {
        'scenes/intro.zerith': Buffer.from(writer).toString('base64'),
        'macros.json': Buffer.from(JSON.stringify({ stage: [{ assetUrl: '/assets/stage.svg', type: 'background' }],
            conversation: [{ instant: true, lineId: 'shared', speaker: '', text: 'Original macro', type: 'dialogue' }] })).toString('base64'),
        'locales/fr.json': Buffer.from(JSON.stringify(locale)).toString('base64'),
        'assets/codicon.ttf': (await readFile('node_modules/monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.ttf')).toString('base64'),
        'assets/stage.svg': Buffer.from(image('#ff0000')).toString('base64'), 'assets/stage-fr.svg': Buffer.from(image('#0000ff')).toString('base64'),
        'assets/dub.sheet.json': Buffer.from(JSON.stringify({ cues: { take: { duration: 0.35, start: 0.15 } }, source: 'dub.wav' })).toString('base64'),
        'assets/dub.wav': recording(0.85), 'assets/macro-fr.wav': recording(0.6), 'assets/voice/chapter/shared.wav': recording(1.2),
    });
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    const read = name => page.evaluate(async ({ name, root }) => (await import('/src/services/fs/browserFsAdapter.ts')).browserFsAdapter.readTextFile(`${root}/${name}`), { name, root });
    const localization = async () => {
        await page.evaluate(async () => (await import('/src/services/localizationWorkbench.ts')).openLocalizationWorkbenchTab({ locale: 'fr' }));
        await dock(page, 'editor');
    };
    await localization();
    if (testInfo.project.name === 'chromium-compact') await page.getByTitle('Editor Theme', { exact: true }).selectOption('classicLight');
    await page.getByRole('button', { name: 'Edit voice chapter:shared', exact: true }).click();
    const resources = page.locator('details').filter({ has: page.getByText('Locale resources', { exact: true }) });
    await expect(resources.getByLabel('Dialogue for localized voice')).toHaveValue(JSON.stringify(['chapter', 'shared']));
    const voicePath = resources.getByLabel('Voice recording path');
    await voicePath.fill('/assets/dub.sheet.json:take');
    await resources.getByLabel('Voice volume multiplier').fill('0.75');
    const saved = async name => {
        await resources.getByRole('button', { name, exact: true }).click();
        await expect(resources.getByRole('status')).toHaveText('Saved resources for fr.');
    };
    await saved('Save voice');
    await expect(resources.getByLabel('Audiosheet cue')).toHaveValue('take');
    const rawManifest = () => page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/game.json`, 'game.json', { forceView: 'json' }), root);
    const saveRaw = async () => {
        const input = page.locator('.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea:not([readonly])').first();
        await input.focus();
        await page.keyboard.press('Control+s');
        await expect.poll(() => page.evaluate(async root => {
            const { useWorkbenchStore } = await import('/src/store/useWorkbenchStore.ts');
            return useWorkbenchStore.getState().tabs.find(tab => tab.path === `${root}/game.json`)?.dirty === true;
        }, root)).toBe(false);
    };
    const original = await read('game.json');
    await rawManifest();
    await expect(page.locator('.monaco-editor').first()).toBeVisible();
    await page.evaluate(async ({ original, root }) => {
        const script = await (await fetch('/src/services/monacoSetup.ts')).text();
        const monaco = await import(script.match(/import \* as monaco from ["']([^"']+)["']/u)[1]);
        const model = monaco.editor.getModels().find(candidate => candidate.uri.path === `${root}/game.json`);
        model.setValue(JSON.stringify({ ...JSON.parse(original), title: 'Raw manifest edit' }, undefined, 2));
    }, { original, root });
    await localization();
    await page.getByRole('button', { name: 'Edit voice chapter:shared', exact: true }).click();
    await resources.getByRole('button', { name: 'Save voice', exact: true }).click();
    await expect(resources.getByRole('alert')).toContainText('unsaved');
    expect(await read('game.json')).toBe(original);
    await rawManifest();
    await saveRaw();
    await expect.poll(async () => JSON.parse(await read('game.json')).title).toBe('Raw manifest edit');
    await localization();
    await page.getByRole('button', { name: 'Edit voice chapter:shared', exact: true }).click();
    await resources.getByLabel('Locale font path').fill('/assets/codicon.ttf');
    await resources.getByLabel('Font family', { exact: true }).fill('French test font');
    await saved('Save font');
    await resources.getByLabel('Source image path').fill('/assets/stage.svg');
    await resources.getByLabel('Replacement image path').fill('/assets/stage-fr.svg');
    await saved('Save image');
    await resources.getByRole('group', { name: 'Voice recordings' }).screenshot({ path: testInfo.outputPath('localization-voice.png') });

    const withResources = await read('game.json');
    await rawManifest();
    await saveRaw();
    expect(JSON.parse(await read('game.json'))).toEqual(JSON.parse(withResources));
    await localization();
    const record = { assetUrl: '/assets/dub.sheet.json', cue: 'take', volume: 0.75 };
    expect(JSON.parse(await read('game.json')).localization.profiles.fr).toEqual({ custom: 'keep', font: { assetUrl: '/assets/codicon.ttf', family: 'French test font' },
        images: { '/assets/stage.svg': '/assets/stage-fr.svg' }, voices: { ...knownMacro, chapter: { shared: record } } });
    expect(await read('locales/fr.json')).toBe(JSON.stringify(locale));
    expect(await read('scenes/intro.zerith')).toBe(writer);

    await page.getByTitle('Use selected locale in preview', { exact: true }).click();
    await openPreview(page, root);
    await expect.poll(() => engineState(page)).toEqual({ settled: true, text: 'Scène française' });
    await expect.poll(() => starts(page)).toEqual([850]);
    expect(await page.evaluate(() => globalThis.recordedVoiceOffsets)).toEqual([0.15]);
    await expect.poll(() => page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        const font = engine.getHandler('dialogue').renderer.messageText.style.fontFamily;
        const source = engine.display.getLayer('background').children[0]?.texture?.source?.resource;
        if (!source) return;
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d'); context.drawImage(source, 0, 0, 1, 1);
        return { fontLoaded: [...document.fonts].some(face => face.family === font && face.status === 'loaded'), pixel: [...context.getImageData(0, 0, 1, 1).data] };
    })).toEqual({ fontLoaded: true, pixel: [0, 0, 255, 255] });
    await previewNext(page);
    await expect.poll(() => engineState(page)).toEqual({ settled: true, text: 'Macro française' });
    await expect.poll(() => starts(page)).toEqual([850, 600]);
    await page.getByTitle('Stop Preview', { exact: true }).click();

    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const dialog = page.getByRole('dialog', { name: 'Export Game' });
    await dialog.getByLabel('Export for').selectOption('generic-web');
    await dialog.getByText('Advanced', { exact: true }).click();
    await dialog.getByLabel('Base URL').fill('/locale-resources/');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const exported = unzipSync(await readFile(await (await downloading).path()));
    const compiled = JSON.parse(Buffer.from(exported['zerith.content.json']).toString('utf8'));
    for (const path of ['assets/codicon.ttf', 'assets/stage-fr.svg', 'assets/dub.sheet.json', 'assets/dub.wav']) {
        expect(exported[path]).toBeDefined();
        expect(compiled.cache.entries[path].hash).toMatch(/^[a-f0-9]{64}$/u);
    }
    const runtime = await page.context().newPage();
    try {
        await captureVoiceStarts(runtime);
        await runtime.route('**/locale-resources/**', route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.slice('/locale-resources/'.length)) || 'index.html';
            if (!exported[name]) return route.fulfill({ status: 404 });
            const type = { css: 'text/css', html: 'text/html', js: 'text/javascript', svg: 'image/svg+xml', ttf: 'font/ttf', wav: 'audio/wav' }[name.split('.').at(-1)] ?? 'application/json';
            return route.fulfill({ body: Buffer.from(exported[name]), contentType: type });
        });
        await runtime.goto('http://127.0.0.1:1422/locale-resources/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click();
        await expect(runtime.getByRole('status').filter({ hasText: 'Scène française' })).toHaveCount(1);
        await expect.poll(() => starts(runtime)).toEqual([850]);
        expect(await runtime.evaluate(() => globalThis.recordedVoiceOffsets)).toEqual([0.15]);
    } finally { await runtime.close(); }

    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await openFixture(page, root);
    await localization();
    await page.getByRole('button', { name: 'Edit voice chapter:shared', exact: true }).click();
    await expect(resources.getByLabel('Audiosheet cue')).toHaveValue('take');
    await voicePath.fill('/assets/dub.wav');
    await expect(resources.getByLabel('Audiosheet cue')).toHaveValue('');
    await saved('Save voice');
    expect(JSON.parse(await read('game.json')).localization.profiles.fr.voices.chapter.shared).toEqual({ assetUrl: '/assets/dub.wav', volume: 0.75 });
    await saved('Remove voice');
    await expect(resources.getByLabel('Voice recording path')).toHaveValue('');
    expect(JSON.parse(await read('game.json')).localization.profiles.fr.voices).toEqual(knownMacro);
    expect(errors).toEqual([]);
});

async function openPreview(page, root) {
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/scenes/intro.zerith`, 'intro.zerith'), root);
    await dock(page, 'preview');
    await expect.poll(async () => (await engineState(page)).settled !== undefined).toBe(true);
    await page.getByTitle('Play Preview', { exact: true }).click();
}

async function fixture(page) {
    await captureVoiceStarts(page);
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    const macro = [{ instant: true, lineId: ' shared ', speaker: '', text: 'Matched macro', type: 'dialogue' }];
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { captions: true, reducedMotion: true }, audio: { defaultBlipUrl: null } }));
    replaceJson(files, 'game.json', manifest => ({ ...manifest, characters: {}, items: {}, macros: '/macros.json',
        localization: { defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: {} } }, macroNamespaces: { conversation: 'custom.macro' },
            profiles: { fr: { voices: { 'custom.chapter': { localized: 'assets/locale.wav' } } } } },
        scenes: { intro: '/scenes/intro.zerith', other: { commands: [{ ...macro[0], lineId: 'duplicate', text: 'Conflicting source' }], localeNamespace: 'custom.chapter' } },
        startScene: 'intro' }));
    files['scenes/intro.zerith'] = Buffer.from(source).toString('base64');
    files['macros.json'] = Buffer.from(JSON.stringify({ conversation: macro })).toString('base64');
    Object.assign(files, {
        [ambiguousClip]: recording(1.25), [macroClip]: recording(1.15), [sceneClip]: recording(1.3),
        [`${folder}/custom.chapter/explicit.wav`]: recording(1.05), [`${folder}/custom.chapter/localized.wav`]: recording(1.1),
        'assets/locale.wav': recording(0.8), 'assets/manual.wav': recording(0.65),
    });
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    return root;
}

async function enableMatching(page, root) {
    await page.evaluate(async root => (await import('/src/services/openProjectEntry/index.ts')).openProjectEntry(`${root}/game.json`, 'game.json', { forceView: 'timeline' }), root);
    await page.getByRole('button', { name: 'Paths', exact: true }).click();
    await page.getByLabel('Match voice files by line ID').check();
    await expect(page.getByLabel('Voice folder')).toHaveValue(folder);
    await expect(page.getByLabel('Audio extension')).toHaveValue('wav');
    const settings = page.getByRole('group', { name: 'Automatic voice matching' });
    const widths = await settings.evaluate(group => ({
        form: group.getBoundingClientRect().width,
        pane: group.closest('.manifest-editor').getBoundingClientRect().width,
    }));
    expect(widths.form).toBeGreaterThan(Math.min(200, widths.pane * 0.75));
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByText('Saved project settings.', { exact: true })).toBeVisible();
    return settings;
}

test('matches voice by authored line ID in Preview and an exported game', async ({ page }, testInfo) => {
    const root = await fixture(page);
    const settings = await enableMatching(page, root);
    await settings.screenshot({ path: testInfo.outputPath('voice-matching-settings.png') });
    await openFixture(page, root);
    await openPreview(page, root);
    const previewLine = text => expect.poll(() => engineState(page)).toEqual({ settled: true, text });
    await previewLine('Matched scene');
    await expect.poll(() => starts(page)).toEqual([1300]);
    await page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        engine.saves.save(1);
        const saved = await engine.saves.load(1);
        if (!saved) throw new Error('Preview save is unavailable.');
        await engine.applySaveState(saved);
    });
    await previewLine('Matched scene');
    expect(await starts(page)).toEqual([1300]);
    await previewNext(page);
    await previewLine('Matched macro');
    await expect.poll(() => starts(page)).toEqual([1300, 1150]);
    await page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        const handler = engine.getHandler('dialogue');
        const keepNextLine = context => {
            const { origin } = context.provenance;
            if (context.commandType !== 'dialogue' || origin.kind !== 'authored' || origin.address.unit.kind !== 'scene') return;
            handler.setAutoAdvanceDelay(undefined);
            engine.events.off('flow:execution', keepNextLine);
        };
        engine.events.on('flow:execution', keepNextLine);
        handler.setAutoAdvanceDelay(100);
    });
    await previewLine('Explicit wins');
    await expect.poll(() => starts(page)).toEqual([1300, 1150, 650]);
    expect(await page.evaluate(() => globalThis.voiceStartTimes[2] - globalThis.voiceStartTimes[1])).toBeGreaterThan(1050);
    await previewNext(page);
    await previewLine('Locale wins');
    await expect.poll(() => starts(page)).toEqual([1300, 1150, 650, 800]);
    await previewNext(page);
    await previewLine('Missing recording');
    await previewNext(page);
    await previewLine('Ambiguous recording');
    expect(await starts(page)).toEqual([1300, 1150, 650, 800]);

    await page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        const overlay = engine.overlay;
        overlay.open();
        overlay.showPanel(overlay.panels.find(panel => panel.id === 'history'));
        overlay.focus.navigate('up');
        overlay.focus.confirm();
    });
    await expect.poll(() => starts(page)).toEqual([1300, 1150, 650, 800, 1300]);
    await page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        useEngineBridgeStore.getState().engine.overlay.close();
    });
    await previewLine('Ambiguous recording');

    await page.getByTitle('Stop Preview', { exact: true }).click();
    await dock(page, 'project_validation');
    await page.getByRole('button', { name: 'Validate', exact: true }).click();
    await expect(page.getByText('No matching recording', { exact: true })).toBeVisible();
    await expect(page.getByText('Ambiguous voice file match', { exact: true }).first()).toBeVisible();
    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openExportGameModal());
    const dialog = page.getByRole('dialog', { name: 'Export Game' });
    await dialog.getByLabel('Export for').selectOption('generic-web');
    await dialog.getByText('Advanced', { exact: true }).click();
    await dialog.getByLabel('Base URL').fill('/voice-test/');
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const exported = unzipSync(await readFile(await (await downloading).path()));
    const compiled = JSON.parse(Buffer.from(exported['zerith.content.json']).toString('utf8'));
    expect(Buffer.from(exported['scenes/intro.zerith']).toString('utf8')).toBe(source);
    expect(compiled.voiceMatching.paths).toEqual(expect.arrayContaining([macroClip, sceneClip]));
    expect(compiled.voiceMatching.paths).not.toContain(ambiguousClip);
    for (const path of [macroClip, sceneClip]) {
        expect(compiled.assets.all.audio).toContain(path);
        expect(compiled.cache.entries[path].hash).toMatch(/^[a-f0-9]{64}$/u);
    }
    const runtime = await page.context().newPage();
    const audioRequests = [], missing = [];
    try {
        await captureVoiceStarts(runtime);
        await runtime.route('**/voice-test/**', route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.slice('/voice-test/'.length)) || 'index.html';
            if (name.endsWith('.wav')) audioRequests.push(name);
            if (!exported[name]) { missing.push(name); return route.fulfill({ status: 404 }); }
            const extension = name.split('.').at(-1);
            const contentType = { css: 'text/css', html: 'text/html', js: 'text/javascript', png: 'image/png', wav: 'audio/wav' }[extension] ?? 'application/json';
            return route.fulfill({ body: Buffer.from(exported[name]), contentType });
        });
        await runtime.goto('http://127.0.0.1:1422/voice-test/');
        await runtime.getByRole('button', { name: 'New Game', exact: true }).click();
        for (const [index, [text, milliseconds]] of [['Matched scene', 1300], ['Matched macro', 1150], ['Explicit wins', 650], ['Locale wins', 800]].entries()) {
            if (index > 0) await runtime.keyboard.press('Space');
            await expect(runtime.getByRole('status').filter({ hasText: text })).toHaveCount(1);
            await expect.poll(async () => (await starts(runtime))[index]).toBe(milliseconds);
        }
        for (const text of ['Missing recording', 'Ambiguous recording']) {
            await runtime.keyboard.press('Space');
            await expect(runtime.getByRole('status').filter({ hasText: text })).toHaveCount(1);
        }
        expect(await starts(runtime)).toEqual([1300, 1150, 650, 800]);
        expect(audioRequests).not.toContain(ambiguousClip);
        expect(missing).toEqual([]);
    } finally { await runtime.close(); }
});

test('matching files remain unused until the project opts in', async ({ page }, testInfo) => {
    const root = await fixture(page);
    await page.getByTitle('Editor Theme', { exact: true }).selectOption('classicLight');
    const settings = await enableMatching(page, root);
    await settings.screenshot({ path: testInfo.outputPath('voice-matching-settings.png') });
    await page.getByLabel('Match voice files by line ID').uncheck();
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByText('Saved project settings.', { exact: true })).toBeVisible();
    await openFixture(page, root);
    await openPreview(page, root);
    await expect.poll(() => engineState(page)).toEqual({ settled: true, text: 'Matched scene' });
    await previewNext(page);
    await expect.poll(() => engineState(page)).toEqual({ settled: true, text: 'Matched macro' });
    expect(await starts(page)).toEqual([]);
});
