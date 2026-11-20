import { describe, expect, it, vi } from 'vitest';

import { buildProjectValidationPanelRows } from '../../components/tools/projectValidationPanelModel';
import { createProjectValidationReport } from '../projectValidationReport';

vi.mock('@pixi/sound', () => ({ sound: {} }));

describe('projectValidationReport', () => {
    it('reports graph, localization, and backlog status issues', async () => {
        const files = new Map<string, string>([
            ['/project/game.json', JSON.stringify({
                localization: {
                    defaultLocale: 'en',
                    locales: {
                        en: '/locales/en.json',
                    },
                },
                scenes: {
                    intro: '/scenes/intro.json',
                    orphan: '/scenes/orphan.json',
                },
                startScene: 'intro',
            })],
            ['/project/locales/en.json', JSON.stringify({
                $schema: 'zerith/locale',
                locale: 'en',
                namespaces: {
                    'scene.intro': {
                        'intro.001': 'Localized.',
                        'intro.unused': 'Unused.',
                    },
                },
            })],
            ['/project/scenes/intro.json', JSON.stringify({
                $schema: 'zerith/scene',
                commands: [
                    {
                        lineId: 'intro.001',
                        speaker: 'Ari',
                        text: 'Localized.',
                        type: 'dialogue',
                    },
                    {
                        speaker: 'Ari',
                        text: 'Needs an ID.',
                        type: 'dialogue',
                    },
                    {
                        lineId: 'intro.duplicate',
                        speaker: 'Ari',
                        text: 'First duplicate.',
                        type: 'dialogue',
                    },
                    {
                        lineId: 'intro.duplicate',
                        speaker: 'Ari',
                        text: 'Second duplicate.',
                        type: 'dialogue',
                    },
                    {
                        to: 'missing_scene',
                        type: 'jump',
                    },
                ],
                localeNamespace: 'scene.intro',
            })],
            ['/project/scenes/orphan.json', JSON.stringify([])],
        ]);

        const report = await createProjectValidationReport('/project', {
            readTextFile: (path) => {
                const value = files.get(path);
                if (value === undefined) throw new Error(`Missing file: ${path}`);
                return Promise.resolve(value);
            },
        });

        expect(report.graph.issues.map((issue) => issue.code)).toEqual([
            'missing_scene',
            'unreachable_scene',
        ]);
        expect(report.localization.referenceCount).toBe(3);
        expect(report.localization.localeReports[0]).toMatchObject({
            locale: 'en',
            status: 'ok',
        });
        expect(report.localization.localeReports[0]?.status === 'ok'
            ? report.localization.localeReports[0].missing.map((entry) => entry.lineId)
            : []).toEqual(['intro.duplicate', 'intro.duplicate']);
        expect(report.localization.localeReports[0]?.status === 'ok'
            ? report.localization.localeReports[0].unused
            : []).toEqual([{ lineId: 'intro.unused', namespace: 'scene.intro' }]);
        expect(report.backlog.missingLineIds).toHaveLength(1);
        expect(report.backlog.duplicateLineIds).toMatchObject([
            {
                lineId: 'intro.duplicate',
                namespace: 'scene.intro',
            },
        ]);
    });

    it('returns a clean report for reachable localized content', async () => {
        const files = new Map<string, string>([
            ['/project/game.json', JSON.stringify({
                localization: {
                    locales: {
                        en: '/locales/en.json',
                    },
                },
                scenes: {
                    intro: '/scenes/intro.json',
                },
                startScene: 'intro',
            })],
            ['/project/locales/en.json', JSON.stringify({
                locale: 'en',
                namespaces: {
                    'scene.intro': {
                        'intro.001': 'Ready.',
                    },
                },
            })],
            ['/project/scenes/intro.json', JSON.stringify({
                commands: [
                    {
                        lineId: 'intro.001',
                        speaker: 'Ari',
                        text: 'Ready.',
                        type: 'dialogue',
                    },
                ],
                localeNamespace: 'scene.intro',
            })],
        ]);

        const report = await createProjectValidationReport('/project', {
            readTextFile: (path) => Promise.resolve(files.get(path) ?? ''),
        });
        const localeReport = report.localization.localeReports[0];

        expect(report.graph.issues).toEqual([]);
        expect(localeReport?.status === 'ok' ? localeReport.missing : []).toEqual([]);
        expect(localeReport?.status === 'ok' ? localeReport.unused : []).toEqual([]);
        expect(report.backlog.missingLineIds).toEqual([]);
        expect(report.backlog.duplicateLineIds).toEqual([]);
    });
});


describe('macro translation coverage and real source descriptors', () => {
    it.each([false, true])('covers inline=%s macros, nested known branches and valid own empty targets', async inline => {
        const macros = { greet: [{ lineId: 'same', speaker: '', text: 'Macro greeting', type: 'dialogue' }, { options: [{ commands: [{ key: 'flag', onTrue: [{ lineId: 'nested', speaker: '', text: 'Nested', type: 'dialogue' }], type: 'if' }], label: 'Go', labelId: 'go' }], type: 'choice' }] };
        const manifest = { localization: { locales: { fr: { locale: 'fr', namespaces: { 'custom.macro': { go: '', same: '' }, 'scene.intro': { same: '' } } } }, macroNamespaces: { greet: 'custom.macro' } }, macros: inline ? macros : '/macros.json', scenes: { intro: [{ lineId: 'same', speaker: '', text: 'Scene greeting', type: 'dialogue' }] }, startScene: 'intro' };
        const files = new Map([['/Game/game.json', JSON.stringify(manifest)], ['/Game/macros.json', JSON.stringify(macros)]]);
        const report = await createProjectValidationReport('/Game', { readTextFile: path => Promise.resolve(files.get(path) ?? '') });
        const locale = report.localization.localeReports[0];
        expect(locale.status).toBe('ok');
        if (locale.status !== 'ok') throw new Error('Expected locale');
        expect(locale.missing.map(entry => entry.lineId)).toEqual(['nested']);
        expect(locale.unused).toEqual([]);
        const row = buildProjectValidationPanelRows(report).find(row => row.title.startsWith('Missing fr text:'));
        expect(row?.detail).toContain('macro greet');
        expect(row?.source).toEqual({ filePath: inline ? '/Game/game.json' : '/Game/macros.json', jsonPath: [...(inline ? ['macros'] : []), 'greet', '1', 'options', '0', 'commands', '0', 'onTrue', '0'] });
        expect(locale.missing[0]).toMatchObject({ macroName: 'greet', namespace: 'custom.macro', sourceFile: inline ? '/Game/game.json' : '/Game/macros.json',
            sourceJsonPath: [...(inline ? ['macros'] : []), 'greet', '1', 'options', '0', 'commands', '0', 'onTrue', '0'] });
    });

    it('defaults special macro unit names through own namespace lookup and refuses unsupported wrapper/array formats', async () => {
        const macros = Object.fromEntries([['constructor', [{ lineId: 'id', speaker: '', text: 'Text', type: 'dialogue' }]], ['__proto__', [{ lineId: 'id', speaker: '', text: 'Other', type: 'dialogue' }]]]);
        const manifest = { localization: { locales: { fr: { locale: 'fr', namespaces: {} } }, macroNamespaces: {} }, macros: '/macros.json', scenes: {} };
        let value: unknown = macros;
        const readTextFile = (path: string) => Promise.resolve(JSON.stringify(path.endsWith('game.json') ? manifest : value));
        const report = await createProjectValidationReport('/Game', { readTextFile });
        expect(report.localization.references.map(entry => entry.namespace)).toEqual(['macro.constructor', 'macro.__proto__']);
        for (const invalid of [[{ commands: [], name: 'greet' }], { macros: { greet: [] } }]) {
            value = invalid;
            const invalidReport = await createProjectValidationReport('/Game', { readTextFile });
            expect(invalidReport.reachability.status).toBe('unavailable');
            if (invalidReport.reachability.status === 'unavailable') expect(invalidReport.reachability.reason).toMatch(/Macros must|must be a command array/);
        }
    });
});


it('finds missing known macro child references while leaving plugin-shaped children opaque', async () => {

    const macros = { nested: [
        { commands: [macroLine('block')], type: 'block' }, { key: 'flag', onFalse: [macroLine('if')], type: 'if' },
        { body: [macroLine('for')], from: 0, iterator: 'i', to: 1, type: 'for' }, { body: [macroLine('while')], key: 'flag', type: 'while' },
        { options: [{ commands: [macroLine('option')], label: 'Choice', labelId: 'label' }], type: 'choice' },
        { body: [macroLine('opaque2')], commands: [macroLine('opaque')], type: 'plugin' },
    ] };
    const manifest = { localization: { locales: { fr: { locale: 'fr', namespaces: {} } } }, macros: '/macros.json', scenes: {} };
    const report = await createProjectValidationReport('/Game', { readTextFile: path => Promise.resolve(JSON.stringify(path.endsWith('game.json') ? manifest : macros)) });
    expect(report.localization.references.map(entry => entry.lineId)).toEqual(['block', 'if', 'for', 'while', 'label', 'option']);
    const locale = report.localization.localeReports[0];
    expect(locale.status === 'ok' ? locale.missing.map(entry => entry.lineId) : []).toEqual(['block', 'if', 'for', 'while', 'label', 'option']);
});

function macroLine(lineId: string) { return { lineId, speaker: '', text: 'Text', type: 'dialogue' }; }

describe('saved project reachability', () => {
    const malformed: unknown = JSON.parse('null');
    it.each([
        ['scene with a malformed background', [{ type: 'background' }, { options: [{ label: 'Continue' }], type: 'choice' }], {}],
        ['unused macro with a malformed background', [], { unused: [{ type: 'background' }] }],
        ['unused metadata-like macro with malformed contents', [], { $unused: [malformed] }],
        ['choice with a malformed sibling', [{ options: [{ commands: [{ to: 'missing', type: 'jump' }], label: 'Valid' }, malformed], type: 'choice' }], {}],
        ['null command', [malformed, macroLine('surviving')], {}],
    ])('reports unavailable after Player rejects a %s', async (_case, commands, macros) => {
        const report = await loadReachabilityReport({
            '/game.json': { macros: 'macros.json', scenes: { intro: [macroLine('intro')], unused: 'unused.json' } },
            '/macros.json': macros,
            '/unused.json': commands,
        });
        expect(report.reachability).toMatchObject({
            startScene: 'intro',
            status: 'unavailable',
        });
        if (report.reachability.status === 'unavailable') expect(report.reachability.reason).toContain('Player could not validate');
        expect(report.backlog.entries.map(entry => entry.lineId)).toContain('intro');
        expect(report.scenes).toHaveLength(2);
    });

    it('uses the Player default and reports evidence at exact option and queued source paths', async () => {
        const report = await loadReachabilityReport({
            '/game.json': {
                localization: { locales: { fr: { locale: 'fr', namespaces: { authored: { empty: '' } } } } },
                scenes: {
                    earlier: [],
                    intro: { commands: [
                        { label: 'show', type: 'goto' },
                        { options: [{ label: 'Hidden', labelId: 'hidden' }], type: 'choice' },
                        { name: 'show', type: 'label' },
                        { options: [
                            { commands: [{ to: 'later', type: 'jump' }, macroLine('queued'), { assetUrl: '/assets/bg/found.webp', type: 'background' }], label: 'Same', labelId: 'empty' },
                            { commands: [{ assetUrl: 'assets/bg/missing.webp', type: 'background' }, { to: 'missing', type: 'jump' }], label: 'Same', labelId: 'missing' },
                        ], type: 'choice' },
                    ], localeNamespace: 'authored' },
                    later: 'later.json',
                },
            },
            '/later.json': { commands: [] },
        }, path => {
            const name = path === '/project' ? 'assets' : (path === '/project/assets' ? 'bg' : 'found.webp');
            return Promise.resolve([{ isDirectory: name !== 'found.webp', isFile: name === 'found.webp', isSymlink: false, name }]);
        });
        expect(report.scenes.map(scene => scene.commandJsonPath)).toEqual([['scenes', 'earlier'], ['scenes', 'intro', 'commands'], ['commands']]);
        const result = report.reachability;
        expect(result.status).toBe('analyzed');
        if (result.status !== 'analyzed') throw new Error(result.reason);
        expect(result.assetCoverage).toBe('checked');
        expect(result.traversal).toMatchObject({
            brokenReferences: [{ command: { address: { path: [3, 'options', 1, 'commands', 1] }, witness: 2 }, kind: 'missing-scene', target: 'missing' }],
            choices: [{ address: { path: [1] }, coverage: 'unreachable' }, { address: { path: [3] }, coverage: 'reached' }],
            complete: true,
            startScene: 'intro',
        });
        expect(result.issues).toMatchObject([
            { address: { path: [3, 'options', 1] }, kind: 'missing-translation', lineId: 'missing', locale: 'fr', namespace: 'authored' },
            { address: { path: [3, 'options', 0, 'commands', 1], unit: { name: 'intro' } }, command: { executionScene: 'later', witness: 1 },
                kind: 'missing-translation', lineId: 'queued', locale: 'fr', namespace: 'authored' },
            { address: { path: [3, 'options', 1, 'commands', 0, 'assetUrl'] }, assetUrl: '/assets/bg/missing.webp', command: { witness: 2 }, kind: 'missing-local-asset' },
        ]);
    });

    it('records a directory access failure as incomplete without claiming a file is missing', async () => {
        const report = await loadReachabilityReport({
            '/game.json': { scenes: { intro: [{ assetUrl: '/assets/local.webp', type: 'background' }] } },
        }, () => Promise.reject(new Error('Access denied')));
        expect(report.reachability).toMatchObject({ assetCoverage: 'incomplete', issues: [], status: 'analyzed', traversal: { complete: true } });
    });

    it('checks ordinary sprite images outside assets and marks ambiguous pose resources unverified', async () => {
        const report = await loadReachabilityReport({ '/game.json': { scenes: { intro: [
            { action: 'show', assetUrl: './images/missing.png', id: 'ada', type: 'sprite' },
            { action: 'show', assetUrl: 'images/conditional.png', id: 'ada', pose: 'smile', type: 'sprite' },
        ] } } }, () => Promise.resolve([]));
        expect(report.reachability).toMatchObject({ assetCoverage: 'incomplete', issues: [
            { address: { path: [0, 'assetUrl'] }, assetUrl: '/images/missing.png', kind: 'missing-local-asset' },
        ], status: 'analyzed' });
    });

    it('does not use stock transfer rules when a runtime plugin is declared', async () => {
        const report = await loadReachabilityReport({ '/game.json': { runtimePlugins: ['plugin.js'], scenes: { intro: [] } } });
        expect(report.reachability).toMatchObject({ startScene: 'intro', status: 'unavailable' });
        if (report.reachability.status === 'unavailable') expect(report.reachability.reason).toContain('runtime plugins');
    });
});

function loadReachabilityReport(
    files: Record<string, unknown>,
    readDirectory?: NonNullable<Parameters<typeof createProjectValidationReport>[1]>['readDirectory'],
) {
    return createProjectValidationReport('/project', {
        readDirectory,
        readTextFile: path => {
            const relativePath = path.slice('/project'.length);
            if (!Object.hasOwn(files, relativePath)) throw new Error(`Missing file: ${path}`);
            return Promise.resolve(JSON.stringify(files[relativePath]));
        },
    });
}
