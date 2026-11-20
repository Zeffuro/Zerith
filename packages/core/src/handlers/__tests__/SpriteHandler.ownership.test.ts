import { Container, Sprite, Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IDisplayManager, ISpritesheetManager, IStateManager } from '../../interfaces/managers';
import type { SaveState } from '../../managers/SaveManager';

import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { jointRestoreParticipants } from '../../runtime/jointRestoreRegistry';
import { capturePresentationRestoreOwners, retirePresentationRestoreOwners } from '../../runtime/presentationRestoreOwnership';
import { ReducedMotionPreference } from '../../runtime/reducedMotion';
import { createAssetManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { createDefaultSystemState } from '../../types';
import { SpriteHandler } from '../SpriteHandler';

function fixture(motion?: ReducedMotionPreference) {
    const layer = new Container();
    const events = new EventBus();
    const state = { system: createDefaultSystemState() };
    const load = vi.fn(() => Promise.resolve(Texture.EMPTY));
    const assets = createAssetManagerMock({ load: <T>() => load() as Promise<T> });
    const characters = { guide: { animations: {
        idle: { frames: ['one.png', 'two.png'], loop: true, speed: 10 },
        wave: { frames: ['one.png', 'two.png'], speed: 10 },
    }, displayName: 'Guide', name: 'Guide' } };
    const handler = new SpriteHandler(assets, { getLayer: () => layer, height: 720, width: 1280 } as unknown as IDisplayManager,
        events, createLoggerMock(), {} as ISpritesheetManager, state as IStateManager, () => ({ characters }), motion);
    return { events, handler, layer, load, state };
}

function frames() {
    let next = 0;
    const callbacks = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callbacks.set(++next, callback); return next; });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { callbacks.delete(id); });
    return { callbacks, tick: (time: number) => { const pending = [...callbacks.values()]; callbacks.clear(); for (const callback of pending) callback(time); } };
}

afterEach(() => vi.unstubAllGlobals());

describe('owned sprite presentation work', () => {
    it('resumes a restored loop after native restore ownership expires and stops it on replacement', async () => {
        const clock = frames();
        const motion = new ReducedMotionPreference(true);
        const { events, handler, layer, load, state } = fixture(motion);
        const logger = createLoggerMock();
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
        const release = flow.acquireSuspension();
        try {
            const { current } = jointRestoreParticipants(scenes, flow).flow.capture();
            state.system.sprites.guide = { animation: 'idle', assetUrl: 'guide.png' };
            load.mockResolvedValueOnce(Texture.EMPTY).mockResolvedValueOnce(Texture.EMPTY).mockResolvedValueOnce(Texture.WHITE);
            await handler.restoreSystem(state.system, current);
            const restored = layer.children[0] as Sprite;
            expect(restored.texture).toBe(Texture.EMPTY);
            expect(clock.callbacks.size).toBe(0);
            expect(current()).toBe(true);
            release();
            expect(current()).toBe(false);

            motion.set(false);
            expect(clock.callbacks.size).toBe(1);
            clock.tick(performance.now() + 100);
            expect(restored.texture).toBe(Texture.WHITE);
            const [staleFrame] = clock.callbacks.values();
            await handler.execute({ action: 'show', assetUrl: 'replacement.png', id: 'guide', type: 'sprite' });
            staleFrame(performance.now() + 200);
            expect(restored.texture).toBe(Texture.EMPTY);
            expect(clock.callbacks.size).toBe(0);
        } finally {
            release();
            handler.destroy();
            flow.destroy();
        }
    });

    it('does not adopt a restore loop whose owner expires before its frames load', async () => {
        const clock = frames();
        const motion = new ReducedMotionPreference(true);
        const { events, handler, layer, load, state } = fixture(motion);
        const logger = createLoggerMock();
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
        const release = flow.acquireSuspension();
        try {
            const { current } = jointRestoreParticipants(scenes, flow).flow.capture();
            state.system.sprites.guide = { animation: 'idle', assetUrl: 'guide.png' };
            let resolveFrame!: (value: Texture) => void;
            load.mockResolvedValueOnce(Texture.EMPTY).mockImplementationOnce(() => new Promise(resolve => { resolveFrame = resolve; }));
            const restoring = handler.restoreSystem(state.system, current);
            await vi.waitFor(() => expect(resolveFrame).toBeDefined());
            release();
            resolveFrame(Texture.WHITE);
            await restoring;
            motion.set(false);

            expect((layer.children[0] as Sprite).texture).toBe(Texture.EMPTY);
            expect(state.system.sprites.guide.animation).toBeUndefined();
            expect(clock.callbacks.size).toBe(0);
        } finally {
            release();
            handler.destroy();
            flow.destroy();
        }
    });

    it('applies show, move and hide final state when movement is suppressed', async () => {
        const clock = frames();
        const motion = new ReducedMotionPreference(true);
        const { handler, layer, state } = fixture(motion);
        const sprite = { duration: 1000, id: 'guide', transition: 'fade', type: 'sprite' } as const;
        await handler.execute({ ...sprite, action: 'show', assetUrl: 'guide.png', x: 0 });
        const [visual] = layer.children;
        expect(visual.alpha).toBe(1);
        expect(clock.callbacks.size).toBe(0);

        motion.set(false);
        const moving = handler.execute({ ...sprite, action: 'move', flip: true, x: 240 });
        expect(clock.callbacks.size).toBe(1);
        motion.set(true);
        await moving;
        expect(visual.x).toBe(240);
        expect(state.system.sprites.guide).toMatchObject({ flip: true, x: 240 });
        await handler.execute({ ...sprite, action: 'hide' });
        expect(clock.callbacks.size).toBe(0);
        expect(layer.children).toHaveLength(0);
        expect(state.system.sprites.guide).toBeUndefined();
        handler.destroy();
    });

    it('describes successful sprite actions once and stays quiet during restoration', async () => {
        frames(); const h = fixture();
        const descriptions = vi.fn<(description: string) => void>();
        h.events.on('presentation:description', description => descriptions(description));
        const sprite = { id: 'guide', type: 'sprite' } as const;
        await h.handler.execute({ ...sprite, action: 'hide', altText: 'Absent sprite' });
        await h.handler.execute({ ...sprite, action: 'show', altText: 'A guide steps out.', assetUrl: 'guide.png' });
        await h.handler.execute({ ...sprite, action: 'move', altText: 'The guide blocks the door.', transition: 'instant', x: 100 });
        await h.handler.execute({ ...sprite, action: 'pose', altText: 'The guide lifts a lantern.', assetUrl: 'lantern.png' });
        await h.handler.execute({ ...sprite, action: 'animate', altText: 'The guide waves.', animation: 'wave' });
        const saved = structuredClone(h.state.system);
        await h.handler.execute({ ...sprite, action: 'hide', altText: 'The guide leaves.' });
        await h.handler.restoreSystem(saved);
        expect(descriptions.mock.calls).toEqual([
            ['A guide steps out.'], ['The guide blocks the door.'], ['The guide lifts a lantern.'], ['The guide waves.'], ['The guide leaves.'],
        ]);
        h.handler.destroy();
    });

    it('retires pending texture work without aborting or resetting presentation during model adoption', async () => {
        const h = fixture(); let finish!: (texture: Texture) => void;
        const descriptions = vi.fn();
        h.events.on('presentation:description', descriptions);
        h.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const pending = h.handler.execute({ action: 'show', altText: 'A stale sprite', assetUrl: 'old.png', id: 'guide', type: 'sprite' });
        const abort = vi.spyOn(AbortController.prototype, 'abort');
        const capture = capturePresentationRestoreOwners([h.handler]);
        retirePresentationRestoreOwners(capture);
        expect(abort).not.toHaveBeenCalled();
        expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        h.state.system = createDefaultSystemState();
        finish(Texture.EMPTY); await pending;
        expect(h.layer.children).toHaveLength(0); expect(h.state.system.sprites).toEqual({});
        expect(descriptions).not.toHaveBeenCalled();
        abort.mockRestore(); h.handler.destroy();
    });

    it('does not attach a cancelled save animation to a newer same-ID sprite', async () => {
        frames(); const h = fixture();
        let finish!: (texture: Texture) => void;
        h.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const saved = createDefaultSystemState();
        saved.sprites.guide = { animation: 'wave', assetUrl: 'old.png', x: 1 };
        h.state.system = saved;
        const pending = h.handler.restoreSystem(saved);
        await h.handler.execute({ action: 'show', assetUrl: 'new.png', id: 'guide', type: 'sprite', x: 20 });
        finish(Texture.EMPTY); await pending;
        expect(h.state.system.sprites.guide).toMatchObject({ assetUrl: 'new.png', x: 20 });
        expect(h.state.system.sprites.guide.animation).toBeUndefined();
        expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        h.handler.destroy();
    });

    it('reports an awaited restore failure after releasing its pending presentation operation', async () => {
        const h = fixture();
        const saved = createDefaultSystemState(); saved.sprites.guide = { assetUrl: 'missing.png' };
        h.load.mockRejectedValueOnce(new Error('Missing sprite'));
        await expect(h.handler.restoreSystem(saved)).rejects.toThrow('Missing sprite');
        expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        h.handler.destroy();
    });

    it.each(['reset', 'destroy'] as const)('refuses late texture completion after %s', async action => {
        const h = fixture();
        let finish!: (texture: Texture) => void;
        h.load.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const pending = h.handler.execute({ action: 'show', assetUrl: 'old.png', id: 'guide', type: 'sprite' });
        expect(h.handler.hasPendingFiniteEffects()).toBe(true);
        h.handler[action]();
        finish(Texture.EMPTY); await pending;
        expect(h.layer.children).toHaveLength(0);
        expect(h.state.system.sprites).toEqual({});
        expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        h.handler.destroy();
    });

    it('keeps a newer same-sprite show when the older texture resolves last', async () => {
        const h = fixture();
        let finish!: (texture: Texture) => void;
        h.load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const older = h.handler.execute({ action: 'show', assetUrl: 'old.png', id: 'guide', type: 'sprite', x: 1 });
        await h.handler.execute({ action: 'show', assetUrl: 'new.png', id: 'guide', type: 'sprite', x: 20 });
        finish(Texture.EMPTY); await older;
        expect(h.layer.children).toHaveLength(1);
        expect(h.state.system.sprites.guide).toMatchObject({ assetUrl: 'new.png', x: 20 });
        h.handler.destroy();
    });

    it('settles cancelled moves and ignores a queued old frame after reset', async () => {
        const clock = frames(); const h = fixture();
        await h.handler.execute({ action: 'show', assetUrl: 'guide.png', id: 'guide', type: 'sprite', x: 0 });
        const old = h.layer.children[0] as Sprite;
        const move = h.handler.execute({ action: 'move', duration: 1000, id: 'guide', type: 'sprite', x: 100 });
        const queued = [...clock.callbacks.values()];
        expect(h.handler.hasPendingFiniteEffects()).toBe(true);
        h.handler.reset(); await move;
        h.state.system = createDefaultSystemState();
        await h.handler.execute({ action: 'show', assetUrl: 'new.png', id: 'guide', type: 'sprite', x: 25 });
        for (const callback of queued) callback(performance.now() + 2000);
        expect(old.destroyed).toBe(true);
        expect(h.state.system.sprites.guide).toMatchObject({ assetUrl: 'new.png', x: 25 });
        expect(clock.callbacks.size).toBe(0);
        expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        h.handler.destroy();
    });

    it('captures the last frame of a completed finite animation and restores it without replay', async () => {
        const clock = frames(); const h = fixture();
        await h.handler.execute({ action: 'show', assetUrl: 'guide.png', id: 'guide', type: 'sprite' });
        await h.handler.execute({ action: 'animate', animation: 'wave', id: 'guide', type: 'sprite' });
        expect(h.handler.hasPendingFiniteEffects()).toBe(true);
        const now = performance.now(); clock.tick(now + 20); clock.tick(now + 40);
        expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        expect(h.state.system.sprites.guide).toMatchObject({ animation: 'wave', animationFrame: 1 });
        const saved = structuredClone(h.state.system);
        h.handler.reset(); h.state.system = saved;
        h.events.emit('state:loaded', { index: 0, meta: { savedAt: 0, sceneName: 'intro', slot: 1 }, sceneName: 'intro', state: {}, system: saved } satisfies SaveState);
        await vi.waitFor(() => {
            expect(h.state.system.sprites.guide.animationFrame).toBe(1);
            expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        });
        expect(clock.callbacks.size).toBe(0);
        expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        h.handler.destroy();
    });

    it('settles a waited animation immediately when its frames are cancelled', async () => {
        frames(); const h = fixture();
        await h.handler.execute({ action: 'show', assetUrl: 'guide.png', id: 'guide', type: 'sprite' });
        const pending = h.handler.execute({ action: 'animate', animation: 'wave', id: 'guide', type: 'sprite', wait: true });
        await vi.waitFor(() => expect(h.handler.hasPendingFiniteEffects()).toBe(true));
        h.handler.reset();
        await pending;
        expect(h.handler.hasPendingFiniteEffects()).toBe(false);
        h.handler.destroy();
    });
});
