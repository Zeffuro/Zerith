import { Sprite, Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DialogueHandler } from '../../handlers/DialogueHandler';
import { SpriteHandler } from '../../handlers/SpriteHandler';
import { HistoryManager } from '../../managers/HistoryManager';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createEventBusMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { createFlowManagerHarness } from '../../test-utils/flowManagerHarness';
import { createDefaultSystemState } from '../../types';
import { capturePresentationRestorers, registerPresentationRestorer } from '../presentationRestore';

async function flush() { for (let index = 0; index < 60; index++) await Promise.resolve(); }

function spriteFixture() {
    const assets = createAssetManagerMock(), display = createDisplayManagerMock(), events = createEventBusMock(), state = createStateManagerMock();
    const handler = new SpriteHandler(assets, display, events, createLoggerMock(), {} as never, state, () => ({}));
    const system = { ...createDefaultSystemState(), sprites: { actor: { assetUrl: 'saved.png', x: 1, y: 2 } } };
    return { assets, display, handler, state, system };
}

describe('deep asynchronous native presentation ownership', () => {
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it.each(['dependency', 'method'])('rejects a sprite serializer %s replacement during a pending load before drawing or writing', async change => {
        const h = spriteFixture(); let finish!: (texture: Texture) => void;
        vi.spyOn(h.assets, 'load').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
        const pending = capturePresentationRestorers([h.handler]).restore(h.system, () => true);
        await flush(); const serializer = Reflect.get(h.handler, 'serializer') as object;
        const replacement = vi.fn(); const nextState = createStateManagerMock();
        Reflect.set(serializer, change === 'method' ? 'saveShownSprite' : 'state', change === 'method' ? replacement : nextState);
        finish(Texture.WHITE); await expect(pending).rejects.toThrow(/cancelled/);
        expect(h.state.system.sprites).toEqual({}); expect(nextState.system.sprites).toEqual({});
        expect(h.display.layers.sprites.children).toHaveLength(0); expect(replacement).not.toHaveBeenCalled(); h.handler.destroy();
    });

    it('rejects a replaced portrait renderer method before that method can run after the texture await', async () => {
        let finish!: (texture: Texture) => void;
        const assets = createAssetManagerMock({ load: <T>() => new Promise<T>(resolve => { finish = resolve as (texture: Texture) => void; }) });
        const { flow } = createFlowManagerHarness([]), display = createDisplayManagerMock(), state = createStateManagerMock();
        const handler = new DialogueHandler(assets, {} as never, createAudioManagerMock(), display, createEventBusMock(), flow, new HistoryManager(), createLoggerMock(), state, {});
        const system = { ...createDefaultSystemState(), dialogue: { portraitUrl: 'saved.png', speaker: 'Saved', text: 'Saved' } };
        const pending = capturePresentationRestorers([handler]).restore(system, () => true);
        await flush(); const renderer = Reflect.get(handler, 'renderer') as object; const replacement = vi.fn();
        Reflect.set(renderer, 'setMessageText', replacement);
        const portrait = display.layers.sprites.children[0] as Sprite, before = portrait.texture;
        finish(Texture.WHITE); await expect(pending).rejects.toThrow(/cancelled/);
        expect(portrait.texture).toBe(before); expect(replacement).not.toHaveBeenCalled(); handler.destroy(); flow.destroy();
    });

    it('retires every captured ongoing guard if a later restorer fails', async () => {
        const first = {}, later = {}; let current!: () => boolean;
        registerPresentationRestorer(first, { restore: (_system, owns) => { current = owns; } });
        registerPresentationRestorer(later, { restore: () => { throw new Error('Later redraw failed.'); } });
        await expect(capturePresentationRestorers([first, later]).restore(createDefaultSystemState(), () => true)).rejects.toThrow('Later redraw failed');
        expect(current()).toBe(false);
    });

    it('keeps earlier restored activity guarded until all later restorers have settled', async () => {
        const first = {}, later = {}; let current!: () => boolean, finish!: () => void, owns = true;
        registerPresentationRestorer(first, { restore: (_system, owner) => { current = owner; } });
        registerPresentationRestorer(later, { restore: () => new Promise<void>(resolve => { finish = resolve; }) });
        const pending = capturePresentationRestorers([first, later]).restore(createDefaultSystemState(), () => owns);
        await flush(); expect(current()).toBe(true); owns = false; expect(current()).toBe(false);
        finish(); await expect(pending).rejects.toThrow(/cancelled/); owns = true; expect(current()).toBe(false);
    });

    it('hands successful restored idle sprite loops back to native operation lifetime when Flow later advances', async () => {
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const h = spriteFixture(); const load = vi.spyOn(h.assets, 'load').mockResolvedValue(Texture.EMPTY);
        const manifest = { characters: { actor: { animations: { idle: { frames: ['first.png', 'second.png'], loop: true, speed: 1 } }, displayName: 'Actor', name: 'Actor' } } };
        const handler = new SpriteHandler(h.assets, h.display, createEventBusMock(), createLoggerMock(), {} as never, h.state, () => manifest);
        load.mockImplementation(url => Promise.resolve(url === 'second.png' ? Texture.WHITE : Texture.EMPTY));
        let owns = true;
        await capturePresentationRestorers([handler]).restore({ ...h.system, sprites: { actor: { ...h.system.sprites.actor, animation: 'idle' } } }, () => owns);
        owns = false;
        const actor = h.display.layers.sprites.children[0] as Sprite;
        frames.shift()!(performance.now() + 100);
        expect(actor.texture).toBe(Texture.WHITE); expect(frames).toHaveLength(1); handler.destroy(); h.handler.destroy();
    });
});
