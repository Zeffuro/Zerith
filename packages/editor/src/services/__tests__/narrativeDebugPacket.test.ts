import type { Engine, ExecutionContext } from '@zeffuro/zerith-core';

import { describe, expect, it, vi } from 'vitest';

import { EventBus } from '../../../../core/src/managers/EventBus';
import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { SceneManager } from '../../../../core/src/managers/SceneManager';
import { captureNarrativeDebugPacket } from '../narrativeDebugPacket';
import { createNarrativeDebugSession } from '../narrativeDebugSession';

const context: ExecutionContext = { commandType: 'dialogue', executionScene: 'A', generation: 1, occurrence: 1,
    provenance: { frames: [], iterations: [], origin: { kind: 'unknown', reason: 'test' } } };

function fixture() {
    const release = vi.fn();
    const flow = { acquireSuspension: vi.fn(() => release), captureSaveContinuation: vi.fn<() => unknown>(() => ({ replay: { command: { text: 'Line', type: 'dialogue' }, kind: 'dialogue' } })),
        currentInteraction: 'dialogue' as 'choice' | 'dialogue' | undefined, currentPresentationContext: context as ExecutionContext | undefined, isBusy: false };
    const items = vi.fn<() => unknown[]>(() => [{ id: 'evidence', metadata: { value: 1 } }]);
    const save = vi.fn();
    const state = { score: 2 };
    const engine = { audio: { currentBgmUrl: undefined, getVolumes: () => ({ bgmVolume: 1, masterVolume: 1, sfxVolume: 1, voiceVolume: 1 }) }, currentIndex: 1, currentSceneName: 'A', flow,
        history: { serialize: () => [{ speaker: 'Ari', text: 'Line' }] }, items: { getAll: items }, saves: { save }, stateManager: { persistentState: {}, state, system: { dialogue: { speaker: 'Ari', text: 'Line' } } } };
    return { engine: engine as unknown as Engine, flow, items, release, save, state };
}

async function realFlow(kind: 'choice' | 'dialogue', shown = true) {
    const h = fixture();
    const events = new EventBus();
    const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadScenes({ A: [kind === 'dialogue' ? { speaker: '', text: 'Line', type: 'dialogue' } : { options: [{ label: 'Choose' }], type: 'choice' }] });
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    flow.registerHandlers([{ autoNext: false, execute: () => { if (kind === 'choice' && shown) events.emit('choice:shown', 1); return pending; }, type: kind }]);
    const engine = Object.assign(h.engine, { events, flow, scenes });
    return { ...h, engine, events, finish, flow, scenes };
}

async function settle() { for (let index = 0; index < 40; index++) await Promise.resolve(); }

describe('owned diagnostic packet capture', () => {
    it('captures one validated continuation under one lease without writing saves, and returns detached JSON', () => {
        const h = fixture();
        const text = captureNarrativeDebugPacket(h.engine, () => true, []);
        h.state.score = 9;
        expect(JSON.parse(text)).toMatchObject({ context, continuation: { replay: { kind: 'dialogue' } }, items: [{ id: 'evidence', metadata: { value: 1 } }], state: { score: 2 }, type: 'zerith.debugSnapshot', version: 1 });
        expect(h.flow.acquireSuspension).toHaveBeenCalledOnce();
        expect(h.flow.captureSaveContinuation).toHaveBeenCalledOnce();
        expect(h.release).toHaveBeenCalledOnce();
        expect(h.save).not.toHaveBeenCalled();
    });

    it.each(['owner', 'context', 'busy', 'unobserved choice'] as const)('refuses %s before acquiring or capturing', variant => {
        const h = fixture();
        if (variant === 'context') h.flow.currentPresentationContext = undefined;
        if (variant === 'busy') h.flow.isBusy = true;
        if (variant === 'unobserved choice') h.flow.currentInteraction = 'choice';
        expect(() => captureNarrativeDebugPacket(h.engine, () => variant !== 'owner', [])).toThrow();
        expect(h.flow.acquireSuspension).not.toHaveBeenCalled();
        expect(h.flow.captureSaveContinuation).not.toHaveBeenCalled();
    });

    it.each(['throw', 'unavailable', 'getter', 'oversize', 'owner', 'context', 'readiness'] as const)('releases its lease when %s fails during capture', variant => {
        const h = fixture();
        let owns = true;
        let ready = true;
        if (variant === 'throw') h.flow.captureSaveContinuation.mockImplementation(() => { throw new Error('Invalid content'); });
        if (variant === 'unavailable') h.flow.captureSaveContinuation.mockImplementation(() => {});
        const getter = vi.fn();
        if (variant === 'getter') h.items.mockReturnValue([Object.defineProperty({}, 'value', { enumerable: true, get: getter })]);
        if (variant === 'oversize') h.items.mockReturnValue(['x'.repeat(4 * 1024 * 1024)]);
        if (variant === 'owner') h.items.mockImplementation(() => { owns = false; return []; });
        if (variant === 'context') h.items.mockImplementation(() => { h.flow.currentPresentationContext = { ...context, occurrence: 2 }; return []; });
        if (variant === 'readiness') h.items.mockImplementation(() => { ready = false; return []; });
        expect(() => captureNarrativeDebugPacket(h.engine, () => owns, [], () => ready)).toThrow();
        expect(h.release).toHaveBeenCalledOnce();
        expect(getter).not.toHaveBeenCalled();
        expect(h.save).not.toHaveBeenCalled();
    });

    it('rejects reentrant owner changes during acquisition, readiness and release', () => {
        const h = fixture();
        let owns = true;
        h.flow.acquireSuspension.mockImplementation(() => { owns = false; return h.release; });
        expect(() => captureNarrativeDebugPacket(h.engine, () => owns, [])).toThrow();
        expect(h.release).toHaveBeenCalledOnce();
        owns = true; h.flow.acquireSuspension.mockReturnValue(h.release); h.release.mockClear();
        expect(() => captureNarrativeDebugPacket(h.engine, () => owns, [], () => { owns = false; return true; })).toThrow();
        expect(h.release).not.toHaveBeenCalled();
        owns = true; h.release.mockImplementation(() => { owns = false; });
        expect(() => captureNarrativeDebugPacket(h.engine, () => owns, [])).toThrow();
        expect(h.release).toHaveBeenCalledOnce();
    });

    it('requires both suspension and validated continuation capabilities', () => {
        const h = fixture();
        Reflect.deleteProperty(h.flow, 'acquireSuspension');
        expect(() => captureNarrativeDebugPacket(h.engine, () => true, [])).toThrow(/suspend safely/);
        expect(h.flow.captureSaveContinuation).not.toHaveBeenCalled();
        const next = fixture();
        Reflect.deleteProperty(next.flow, 'captureSaveContinuation');
        expect(() => captureNarrativeDebugPacket(next.engine, () => true, [])).toThrow(/continuation/);
        expect(next.release).toHaveBeenCalledOnce();
    });
});

describe('actual Flow presentation readiness', () => {
    it('refuses pre-entry suspended dialogue whose interaction exists but execution context is undefined', async () => {
        const h = await realFlow('dialogue');
        let release!: () => void;
        h.events.on('flow:execution', () => { release = h.flow.acquireSuspension(); });
        h.flow.start(); await settle();
        expect(h.flow.currentInteraction).toBe('dialogue');
        expect(h.flow.currentPresentationContext).toBeUndefined();
        expect(() => captureNarrativeDebugPacket(h.engine, () => true, [])).toThrow(/no established presentation/);
        release(); h.finish(); await settle(); h.flow.destroy();
    });

    it('refuses defined-context busy dialogue, then captures the established idle line exactly once', async () => {
        const h = await realFlow('dialogue');
        const session = createNarrativeDebugSession(h.engine, () => true);
        h.flow.start(); await settle();
        expect(h.flow.currentPresentationContext).toBeDefined(); expect(h.flow.isBusy).toBe(true);
        expect(session.canCopyPresentation()).toBe(false);
        expect(() => captureNarrativeDebugPacket(h.engine, () => true, [], session.canCopyPresentation)).toThrow(/established dialogue/);
        h.finish(); await settle();
        expect(h.flow.isBusy).toBe(false); expect(session.canCopyPresentation()).toBe(true);
        const capture = vi.spyOn(h.flow, 'captureSaveContinuation');
        session.pull(); session.pull();
        expect(capture).not.toHaveBeenCalled();
        const before = JSON.stringify(h.scenes.captureSceneContinuation());
        const text = captureNarrativeDebugPacket(h.engine, () => true, session.pull()?.trace ?? [], session.canCopyPresentation);
        expect(JSON.parse(text)).toMatchObject({ context: { commandType: 'dialogue' }, continuation: { replay: { command: { text: 'Line' } } } });
        expect(capture).toHaveBeenCalledOnce();
        expect(JSON.stringify(h.scenes.captureSceneContinuation())).toBe(before);
        session.dispose(); h.flow.destroy();
    });

    it('allows only a session-observed shown choice while its handler awaits selection; a late session refuses', async () => {
        const h = await realFlow('choice');
        const session = createNarrativeDebugSession(h.engine, () => true);
        h.flow.start(); await settle();
        expect(h.flow.isBusy).toBe(true); expect(session.canCopyPresentation()).toBe(true);
        const late = createNarrativeDebugSession(h.engine, () => true); late.pull();
        expect(late.canCopyPresentation()).toBe(false);
        expect(() => captureNarrativeDebugPacket(h.engine, () => true, [], late.canCopyPresentation)).toThrow(/observed choice/);
        expect(JSON.parse(captureNarrativeDebugPacket(h.engine, () => true, [], session.canCopyPresentation))).toMatchObject({ context: { commandType: 'choice' }, continuation: { replay: { kind: 'choice' } } });
        h.flow.stop(); expect(session.canCopyPresentation()).toBe(false);
        h.finish(); await settle(); session.dispose(); late.dispose(); h.flow.destroy();
    });

    it('clears observed choice readiness on a new selection and generation, and disposal detaches only its own listeners', async () => {
        const h = await realFlow('choice');
        const session = createNarrativeDebugSession(h.engine, () => true);
        h.flow.start(); await settle(); expect(session.canCopyPresentation()).toBe(true);
        const next = { ...h.flow.currentPresentationContext!, generation: 99, occurrence: 2 };
        h.events.emit('flow:execution', next);
        expect(session.canCopyPresentation()).toBe(false);
        session.dispose();
        const replacement = createNarrativeDebugSession(h.engine, () => true); replacement.pull();
        h.events.emit('choice:shown', 1);
        expect(replacement.canCopyPresentation()).toBe(true);
        expect(session.canCopyPresentation()).toBe(false);
        replacement.dispose(); h.finish(); await settle(); h.flow.destroy();
    });
});
