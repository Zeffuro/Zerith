import { describe, expect, it, vi } from 'vitest';

import type { FlowContinuation } from '../../managers/flowContinuation';
import type { Script } from '../../types';

import { BlockHandler } from '../../handlers/BlockHandler';
import { CallHandler } from '../../handlers/CallHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { GotoHandler } from '../../handlers/GotoHandler';
import { IfHandler } from '../../handlers/IfHandler';
import { JumpHandler } from '../../handlers/JumpHandler';
import { WhileHandler } from '../../handlers/WhileHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { createBackgroundCarryRoute } from '../backgroundCarryRoute';
import { authoredProvenance, unknownProvenance } from '../commandProvenance';

const scene = 'A';
const line = (text: string) => ({ speaker: '', text, type: 'dialogue' });
const moved = { assetUrl: 'images/old.png', type: 'background' };
const goBack = { label: 'start', type: 'goto' };
const start = { name: 'start', type: 'label' };

function makeRoute(point: FlowContinuation, commandIndex: number, templates = new Map<string, Script>()) {
    const script = point.runtimeScript.flatMap(entry => entry.kind === 'original' ? [entry.command] : []);
    const route = createBackgroundCarryRoute(new Map([[scene, script]]), scene, commandIndex, templates);
    return (target: FlowContinuation) => route(scene, target);
}

function rootPoint(script: Script, displayedIndex: number): FlowContinuation {
    return {
        injectedCommands: [],
        nextIndex: displayedIndex + 1,
        provenance: {
            injected: [], occurrence: 30, replay: authoredProvenance('scene', scene, [displayedIndex]),
            runtime: script.map(() => 'original'), units: [], version: 1,
        },
        replay: { command: script[displayedIndex], kind: 'dialogue' },
        runtimeScript: script.map((command, originalIndex) => ({ command, kind: 'original', originalIndex })),
        sourceFingerprint: 'verified source',
    };
}

describe('later background carryover', () => {
    it.each([
        { generated: 'for-iterator', loop: { from: 0, to: 1, type: 'for' }, navigation: goBack },
        { generated: 'while-continuation', loop: { all: [], maxIterations: 2, type: 'while' }, navigation: { to: scene, type: 'jump' } },
    ])('matches a captured loop replay and pending $generated through macro scopes', async ({ generated, loop, navigation }) => {
        const script = [start, line('Opening'), moved, { name: 'route', type: 'call' }];
        const macros = { presentation: [line('Revisited')], route: [{ ...loop, body: [navigation, { name: 'presentation', type: 'call' }] }] };
        const events = new EventBus();
        const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        scenes.loadOwnedContent({ [scene]: script }, macros);
        await scenes.jumpToScene(scene, 3);
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        flow.registerHandlers([
            new GotoHandler(logger as never, scenes), new JumpHandler(scenes), new CallHandler(logger as never, scenes, flow),
            new ForHandler(flow), new WhileHandler(flow, logger as never, { has: () => false } as never, { get: () => false } as never),
            { autoNext: true, execute: () => {}, type: 'set' }, { autoNext: false, execute: () => {}, type: 'dialogue' },
        ]);
        try {
            flow.start();
            for (let index = 0; index < 70; index++) await Promise.resolve();
            const point = flow.captureSaveContinuation();
            expect(logger.error).not.toHaveBeenCalled();
            expect(point.nextIndex).toBe(0);
            const provenance = point.provenance!;
            const replay = provenance.replay!;
            expect(replay.frames.map(frame => frame.macro)).toEqual(['route', 'presentation']);
            expect(replay.iterations[0]).toMatchObject({ frame: replay.frames[0].id, index: 0 });
            expect(provenance.injected[0].origin).toMatchObject({ kind: 'generated', reason: generated });
            const carries = makeRoute(point, 2, new Map(Object.entries(macros)));
            expect(carries(point)).toBe(true);
            expect(carries({ ...point, provenance: { ...provenance, replay: { ...replay, iterations: [] } } })).toBe(false);
            const [next, ...tail] = provenance.injected;
            const switchedIteration = next.iterations.map(iteration => ({ ...iteration, index: 5 }));
            expect(carries({ ...point, provenance: { ...provenance, injected: [{ ...next, iterations: switchedIteration }, ...tail] } })).toBe(false);
        } finally {
            flow.destroy();
        }
    });

    it.each([goBack, { to: scene, type: 'jump' }])('matches a real queued presentation after a nested $type', async navigation => {
        const outerTail = line('Outside the macro');
        const script = [start, line('Opening'), moved, { commands: [
            { key: 'flag', onTrue: [{ name: 'route', type: 'call' }], type: 'if' },
            outerTail,
        ], type: 'block' }];
        const macro = [navigation, line('Revisited'), line('Still in the macro')];
        const events = new EventBus();
        const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        scenes.loadOwnedContent({ [scene]: script }, { route: macro });
        await scenes.jumpToScene(scene, 3);
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        flow.registerHandlers([
            new GotoHandler(logger as never, scenes), new JumpHandler(scenes),
            new BlockHandler(flow), new CallHandler(logger as never, scenes, flow),
            new IfHandler(flow, { has: () => false } as never, { get: () => true } as never),
            { autoNext: false, execute: () => {}, type: 'dialogue' },
        ]);
        try {
            flow.start();
            for (let index = 0; index < 60; index++) await Promise.resolve();
            const point = flow.captureSaveContinuation();
            expect(logger.error).not.toHaveBeenCalled();
            expect(point.nextIndex).toBe(0);
            expect(point.replay?.command).toEqual(macro[1]);
            expect(point.injectedCommands).toEqual([macro[2], outerTail]);
            const carries = makeRoute(point, 2, new Map([['route', macro]]));
            expect(carries(point)).toBe(true);
            expect(carries({ ...point, nextIndex: 1 })).toBe(false);
            const packet = point.provenance!;
            expect(carries({ ...point, injectedCommands: [], provenance: { ...packet, injected: [] } })).toBe(false);
            const detached = { ...packet.injected[0], frames: packet.injected[0].frames.map(frame => ({ ...frame, id: frame.id + 1 })) };
            expect(carries({ ...point, provenance: { ...packet, injected: [detached, packet.injected[1]] } })).toBe(false);
        } finally {
            flow.destroy();
        }
    });

    it('matches the authored occurrence after goto even when a skipped line has identical content', () => {
        const duplicate = line('Identical');
        const script = [start, duplicate, { label: 'later', type: 'goto' }, duplicate,
            { name: 'later', type: 'label' }, moved, goBack];
        const reached = rootPoint(script, 1);
        const carries = makeRoute(reached, 5);
        expect(carries(reached)).toBe(true);
        expect(carries(rootPoint(script, 3))).toBe(false);
        expect(carries({ ...reached, provenance: { ...reached.provenance!, replay: unknownProvenance('external') } })).toBe(false);
    });

    it.each([
        { from: 0, to: 49_999, type: 'for' },
        { all: [], body: [{ key: 'text', type: 'set', value: 'ready' }], maxIterations: 50_000, type: 'while' },
    ])('can reach a revisit after a long $type loop with only state effects', loop => {
        const script = [start, line('Opening'), moved, loop, goBack];
        const point = rootPoint(script, 1);
        expect(makeRoute(point, 2)(point)).toBe(true);
    });

    it('can reach a short loop revisit when another branch has a long generated tail', () => {
        const command = {
            key: 'shortRoute',
            onFalse: [{ body: [{ duration: 0, type: 'wait' }], key: 'keepWaiting', maxIterations: 50_000, type: 'while' }],
            onTrue: [{ body: [goBack], from: 0, to: 0, type: 'for' }],
            type: 'if',
        };
        const point = rootPoint([start, line('Opening'), moved, command], 1);
        expect(makeRoute(point, 2)(point)).toBe(true);
    });

    it.each([
        { assetUrl: 'other.png', type: 'background' },
        { assetUrl: 'other.png', type: 'scene_change' },
        { to: 'another-scene', type: 'jump' },
        { commands: [goBack], type: 'plugin.opaque' },
        { body: [goBack], maxIterations: 1, type: 'while' },
        { all: [], onFalse: [goBack], type: 'if' },
        { label: 'loop', type: 'goto' },
    ])('rejects apparent carryover past $type when the valid goto is unreachable', frontier => {
        const script = [start, line('Opening'), moved, { name: 'loop', type: 'label' }, frontier,
            ...(['if', 'while'].includes(frontier.type) ? [] : [goBack])];
        const point = rootPoint(script, 1);
        expect(makeRoute(point, 2)(point)).toBe(false);
    });

    it('cannot use inserted scene entries as authored navigation', () => {
        const point = rootPoint([start, line('Opening'), moved], 1);
        point.runtimeScript.push({ command: goBack, kind: 'injected' });
        expect(makeRoute(point, 2)(point)).toBe(false);
    });
});
