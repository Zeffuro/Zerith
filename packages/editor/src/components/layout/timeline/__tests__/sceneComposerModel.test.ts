import { describe, expect, it } from 'vitest';

import type { PluginNode } from '../../../../plugins/types';

import {
    resolveGraphLabelInsertIndex,
    resolveGraphLabelInsertion,
    resolveMissingGraphLabelCreations,
    resolveMissingGraphMacroCreations,
    resolveMissingGraphSceneCreations,
    resolveSceneComposerTargetIndex,
    summarizeSceneComposer,
    summarizeSceneGraph,
} from '../sceneComposerModel';
import { formatSceneComposerPath, summarizeSceneComposerSelection } from '../sceneComposerPathModel';

describe('sceneComposerModel', () => {
    it('summarizes the active stage state through the full scene', () => {
        const snapshot = summarizeSceneComposer([
            { assetUrl: '/assets/bg/studio.svg', type: 'background' },
            { action: 'play', assetUrl: '/assets/bgm/theme.ogg', type: 'bgm' },
            { action: 'show', assetUrl: '/assets/sprites/aria.svg', id: 'aria', pose: 'smile', type: 'sprite', xRatio: 0.25 },
            { lineId: 'intro.001', speaker: 'Aria', text: 'Hello.', type: 'dialogue', voice: '/assets/voice/001.ogg' },
            { assetUrl: '/assets/sfx/chime.wav', type: 'sfx' },
            { action: 'hide', id: 'aria', type: 'sprite' },
            { action: 'start', id: 'rain-window', layer: 'foreground', preset: 'rain', type: 'weather' },
        ] satisfies PluginNode[]);

        expect(snapshot.background).toBe('/assets/bg/studio.svg');
        expect(snapshot.bgm).toBe('play /assets/bgm/theme.ogg');
        expect(snapshot.sprites).toEqual([]);
        expect(snapshot.weather).toEqual([
            {
                action: 'start',
                id: 'rain-window',
                layer: 'foreground',
                preset: 'rain',
            },
        ]);
        expect(snapshot.totals).toMatchObject({
            backgrounds: 1,
            bgm: 1,
            dialogue: 1,
            sfx: 1,
            sprites: 2,
            voice: 1,
            weather: 1,
        });
        expect(snapshot.warnings).toEqual([]);
    });

    it('limits the snapshot to the selected root command', () => {
        const nodes: PluginNode[] = [
            { assetUrl: '/assets/bg/studio.svg', type: 'background' },
            { action: 'show', id: 'aria', pose: 'neutral', type: 'sprite' },
            { action: 'hide', id: 'aria', type: 'sprite' },
        ];

        const snapshot = summarizeSceneComposer(nodes, { selectedPaths: [[1]] });

        expect(snapshot.targetIndex).toBe(1);
        expect(snapshot.coveredCommands).toBe(2);
        expect(snapshot.selection).toEqual({
            breadcrumb: 'Command 2',
            count: 1,
            path: [1],
            pathKey: '1',
        });
        expect(snapshot.sprites).toEqual([
            {
                action: 'show',
                assetUrl: undefined,
                id: 'aria',
                pose: 'neutral',
                x: undefined,
                y: undefined,
            },
        ]);
    });

    it('reports dialogue staging warnings', () => {
        const snapshot = summarizeSceneComposer([
            { speaker: 'Aria', text: 'Missing metadata.', type: 'dialogue' },
        ] satisfies PluginNode[]);

        expect(snapshot.totals.missingLineIds).toBe(1);
        expect(snapshot.warnings).toEqual([
            'No background is active before dialogue.',
            'No visible sprites are active before dialogue.',
            '1 dialogue lines need line IDs.',
        ]);
    });

    it('follows macro calls when summarizing stage state', () => {
        const snapshot = summarizeSceneComposer([
            { name: 'enter_studio_evening', type: 'call' },
            { action: 'show', id: 'aria', pose: 'smile', type: 'sprite' },
            { lineId: 'chapter_one.opening.001', speaker: 'Aria', text: 'Ready.', type: 'dialogue' },
        ] satisfies PluginNode[], {
            macros: [
                {
                    commands: [
                        { action: 'fade_out', type: 'transition' },
                        { assetUrl: '/assets/bg/studio-evening.svg', type: 'background' },
                        { action: 'fade_in', type: 'transition' },
                    ],
                    name: 'enter_studio_evening',
                },
            ],
        });

        expect(snapshot.background).toBe('/assets/bg/studio-evening.svg');
        expect(snapshot.totals.backgrounds).toBe(1);
        expect(snapshot.totals.transitions).toBe(2);
        expect(snapshot.warnings).toEqual([]);
    });

    it('does not recurse forever through cyclic macro calls', () => {
        const snapshot = summarizeSceneComposer([
            { name: 'loop', type: 'call' },
        ] satisfies PluginNode[], {
            macros: [
                {
                    commands: [
                        { name: 'loop', type: 'call' },
                        { assetUrl: '/assets/bg/studio.svg', type: 'background' },
                    ],
                    name: 'loop',
                },
            ],
        });

        expect(snapshot.background).toBe('/assets/bg/studio.svg');
        expect(snapshot.totals.backgrounds).toBe(1);
    });

    it('summarizes graph labels, gotos, and jump targets for the active scene', () => {
        const snapshot = summarizeSceneComposer([
            { name: 'start', type: 'label' },
            {
                options: [
                    { commands: [{ label: 'start', type: 'goto' }], label: 'Loop' },
                    { commands: [{ to: 'missing-scene', type: 'jump' }], label: 'Leave' },
                ],
                type: 'choice',
            },
            { to: 'credits', type: 'jump' },
        ] satisfies PluginNode[], {
            knownScenes: ['intro', 'credits'],
            sceneName: 'intro',
        });

        expect(snapshot.graph).toEqual({
            calls: [],
            currentSceneName: 'intro',
            gotos: [{
                label: 'start',
                path: [1, 'options', 0, 'commands', 0],
                status: 'ok',
                targetPath: [0],
            }],
            jumps: [
                {
                    path: [1, 'options', 1, 'commands', 0],
                    status: 'missing',
                    targetScene: 'missing-scene',
                },
                {
                    path: [2],
                    status: 'ok',
                    targetScene: 'credits',
                },
            ],
            labels: [{
                name: 'start',
                path: [0],
            }],
            missingTargets: 1,
        });
        expect(snapshot.warnings).toContain('1 graph target need attention.');
    });

    it('summarizes macro calls in the scene graph', () => {
        const snapshot = summarizeSceneComposer([
            { name: 'setup_stage', type: 'call' },
            {
                commands: [
                    { name: 'missing_macro', type: 'call' },
                ],
                type: 'block',
            },
            { name: '', type: 'call' },
        ] satisfies PluginNode[], {
            macros: [
                {
                    commands: [{ assetUrl: '/assets/bg/studio.svg', type: 'background' }],
                    name: 'setup_stage',
                },
            ],
        });

        expect(snapshot.graph.calls).toEqual([
            {
                macroName: 'setup_stage',
                path: [0],
                status: 'ok',
            },
            {
                macroName: 'missing_macro',
                path: [1, 'commands', 0],
                status: 'missing',
            },
            {
                macroName: '',
                path: [2],
                status: 'missing',
            },
        ]);
        expect(snapshot.graph.missingTargets).toBe(2);
        expect(snapshot.warnings).toContain('2 graph targets need attention.');
    });

    it('keeps graph paths and duplicate label resolution across selected stage prefixes', () => {
        const nodes = [
            { assetUrl: '/studio.png', type: 'background' },
            {
                body: [{ name: 'loop', type: 'label' }],
                commands: [{ name: 'loop', type: 'label' }],
                onFalse: [{ label: 'loop', type: 'goto' }],
                onTrue: [{ to: 'next', type: 'jump' }],
                options: [{ commands: [{ name: 'loop', type: 'label' }] }],
                type: 'plugin.branch',
            },
            { assetUrl: '/station.png', type: 'background' },
        ] satisfies PluginNode[];
        const graph = summarizeSceneGraph(nodes, { knownScenes: ['next'] });
        expect(graph.labels.map(label => label.path)).toEqual([[1, 'commands', 0], [1, 'body', 0], [1, 'options', 0, 'commands', 0]]);
        expect(graph.gotos).toEqual([{ label: 'loop', path: [1, 'onFalse', 0], status: 'ok', targetPath: [1, 'options', 0, 'commands', 0] }]);
        expect(graph.jumps).toEqual([{ path: [1, 'onTrue', 0], status: 'ok', targetScene: 'next' }]);
        const first = summarizeSceneComposer(nodes, { selectedPaths: [[0]] }, graph);
        const last = summarizeSceneComposer(nodes, { selectedPaths: [[2]] }, graph);
        expect([first.background, last.background]).toEqual(['/studio.png', '/station.png']);
        expect(first.graph).toBe(graph);
        expect(last.graph).toBe(graph);
    });

    it('resolves selected root command indices only', () => {
        expect(resolveSceneComposerTargetIndex([['options', 0]], 3)).toBeUndefined();
        expect(resolveSceneComposerTargetIndex([[4], [1]], 3)).toBe(1);
    });

    it('formats nested command paths as author-facing breadcrumbs', () => {
        expect(formatSceneComposerPath([])).toBe('Scene root');
        expect(formatSceneComposerPath([1, 'options', 0, 'commands', 0])).toBe('Command 2 > Option 1 > Command 1');
        expect(formatSceneComposerPath([2, 'onFalse', 0])).toBe('Command 3 > False branch > Command 1');
        expect(formatSceneComposerPath([0, 'body', 1])).toBe('Command 1 > Body > Command 2');
    });

    it('summarizes the first valid selected command path', () => {
        expect(summarizeSceneComposerSelection([
            [8],
            [2, 'options', 1, 'commands', 0],
        ], 4)).toEqual({
            breadcrumb: 'Command 3 > Option 2 > Command 1',
            count: 2,
            path: [2, 'options', 1, 'commands', 0],
            pathKey: '2.options.1.commands.0',
        });
    });

    it('resolves root insertion points for graph label creation', () => {
        expect(resolveGraphLabelInsertIndex([2, 'options', 0, 'commands', 0], 5)).toBe(3);
        expect(resolveGraphLabelInsertIndex(['options', 0], 5)).toBe(5);
        expect(resolveGraphLabelInsertIndex([8], 5)).toBe(5);
    });

    it('resolves nested insertion points for graph label creation', () => {
        expect(resolveGraphLabelInsertion([2], 5)).toEqual({
            arrayPath: [],
            index: 3,
            nodePath: [3],
        });
        expect(resolveGraphLabelInsertion([2, 'options', 0, 'commands', 0], 5)).toEqual({
            arrayPath: [2, 'options', 0, 'commands'],
            index: 1,
            nodePath: [2, 'options', 0, 'commands', 1],
        });
        expect(resolveGraphLabelInsertion(['options', 0], 5)).toEqual({
            arrayPath: [],
            index: 5,
            nodePath: [5],
        });
    });

    it('resolves bulk missing label creations in safe insertion order', () => {
        expect(resolveMissingGraphLabelCreations([
            { label: 'root', path: [1], status: 'missing' },
            { label: 'nested', path: [2, 'options', 0, 'commands', 0], status: 'missing' },
            { label: 'root', path: [3], status: 'missing' },
            { label: 'known', path: [4], status: 'ok', targetPath: [0] },
            { label: '', path: [5], status: 'missing' },
        ], 6)).toEqual([
            {
                arrayPath: [2, 'options', 0, 'commands'],
                index: 1,
                label: 'nested',
                nodePath: [2, 'options', 0, 'commands', 1],
                sourcePath: [2, 'options', 0, 'commands', 0],
            },
            {
                arrayPath: [],
                index: 2,
                label: 'root',
                nodePath: [2],
                sourcePath: [1],
            },
        ]);
    });

    it('resolves unique missing jump scenes for bulk creation', () => {
        expect(resolveMissingGraphSceneCreations([
            { path: [0], status: 'missing', targetScene: 'ending' },
            { path: [1], status: 'ok', targetScene: 'credits' },
            { path: [2], status: 'missing', targetScene: 'ending' },
            { path: [3], status: 'missing', targetScene: ' bonus ' },
            { path: [4], status: 'missing', targetScene: '' },
        ])).toEqual(['ending', 'bonus']);
    });

    it('resolves unique missing macro calls for bulk creation', () => {
        expect(resolveMissingGraphMacroCreations([
            { macroName: 'setup', path: [0], status: 'missing' },
            { macroName: 'known', path: [1], status: 'ok' },
            { macroName: 'setup', path: [2], status: 'missing' },
            { macroName: ' reveal ', path: [3], status: 'missing' },
            { macroName: '', path: [4], status: 'missing' },
        ])).toEqual(['setup', 'reveal']);
    });
});
