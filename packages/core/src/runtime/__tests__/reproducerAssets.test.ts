import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Engine } from '../../Engine';
import type { GameManifest, SystemState } from '../../types';

import { SpriteHandler } from '../../handlers/SpriteHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SpritesheetManager } from '../../managers/SpritesheetManager';
import { StateManager } from '../../managers/StateManager';
import { createAssetManagerMock, createDisplayManagerMock, createLoggerMock } from '../../test-utils/audioHarness';
import { createDefaultSystemState } from '../../types';
import { captureReproducerImageAssets } from '../reproducerAssets';

const atlasUrl = '/assets/actor/atlas.json';

class TestImage extends EventTarget {
    public crossOrigin = '';
    public height = 64;
    public width = 64;

    public set src(value: string) {
        if (value) queueMicrotask(() => this.dispatchEvent(new Event('load')));
    }
}

function fixture(manifest: GameManifest) {
    const assets = createAssetManagerMock(), display = createDisplayManagerMock(), events = new EventBus(), logger = createLoggerMock(), spritesheets = new SpritesheetManager();
    const scenes = new SceneManager({ assets, events, logger });
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const handler = new SpriteHandler(assets, display, events, logger, spritesheets, new StateManager(events), () => manifest);
    flow.registerHandlers([handler]);
    const engine = { assets, flow, manifest: { characters: {} }, spritesheets } as unknown as Engine;
    cleanups.push(() => { flow.destroyHandlers(); spritesheets.destroy(); });
    return { display, engine, handler, spritesheets };
}

function savedSprite(sprite: SystemState['sprites'][string]): SystemState {
    return { ...createDefaultSystemState(), sprites: { ada: sprite } };
}

function stubSheets() {
    const frame = { h: 16, w: 16, x: 0, y: 0 };
    const fetch = vi.fn().mockResolvedValue({ json: () => Promise.resolve({ frames: { idle: frame, smile: frame }, meta: { image: 'actor.png', scale: '1' } }), ok: true });
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('Image', TestImage);
    return fetch;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('native reproducer image preflight', () => {
    it('uses the native case-insensitive character lookup for non-atlas pose and animation URLs', () => {
        const frames = ['/assets/smile.png', '/assets/talk.png'];
        const { engine } = fixture({ characters: { Ada: { animations: { talk: { frames } }, displayName: 'Ada', name: 'Ada', poses: { smile: frames[0] } } } });
        const system = savedSprite({ animation: 'talk', animationFrame: 1, assetUrl: '/assets/fallback.png', pose: 'smile' });
        system.dialogue = { portraitUrl: '/assets/portrait.png', speaker: 'Ada', text: 'Hello' };
        const resources = captureReproducerImageAssets(engine, system, [{ description: 'Closed', id: 'note', imageUrl: '/assets/note.png', name: 'Note', type: 'evidence' }]);
        expect(resources.paths).toEqual(['/assets/portrait.png', '/assets/note.png', '/assets/fallback.png', '/assets/smile.png', '/assets/talk.png']);
        expect(resources.current()).toBe(true);
        frames[1] = '/assets/changed.png';
        expect(resources.current()).toBe(false);
    });

    it('rejects missing poses, animations and out-of-range still frames', () => {
        const { engine } = fixture({ characters: { Ada: { animations: { talk: { frames: ['talk.png'] } }, displayName: 'Ada', name: 'Ada', poses: { smile: 'smile.png' } } } });
        expect(() => captureReproducerImageAssets(engine, savedSprite({ assetUrl: '/assets/fallback.png', pose: 'missing' }), [])).toThrow(/pose is missing/);
        expect(() => captureReproducerImageAssets(engine, savedSprite({ animation: 'missing', pose: 'smile' }), [])).toThrow(/animation or frame is missing/);
        expect(() => captureReproducerImageAssets(engine, savedSprite({ animation: 'talk', animationFrame: 1, pose: 'smile' }), [])).toThrow(/animation or frame is missing/);
    });

    it('rejects nonlocal authored frames and atlas descriptors before attempting any loads', () => {
        const fetch = stubSheets();
        const character = { displayName: 'Ada', name: 'Ada', poses: { smile: 'https://remote.invalid/image.png' } };
        const { engine } = fixture({ characters: { Ada: character } });
        expect(() => captureReproducerImageAssets(engine, savedSprite({ pose: 'smile' }), [])).toThrow(/project-local/);
        const atlas = fixture({ characters: { Ada: { ...character, spritesheet: { atlasUrl: 'https://remote.invalid/atlas.json' } } } });
        expect(() => captureReproducerImageAssets(atlas.engine, savedSprite({ pose: 'smile' }), [])).toThrow(/project-local/);
        expect(fetch).not.toHaveBeenCalled();
    });

    it('requires an active cached descriptor with matching frame identities', async () => {
        const fetch = stubSheets();
        const { display, engine, handler, spritesheets } = fixture({
            characters: { Ada: { animations: { idle: { frames: ['idle'] } }, displayName: 'Ada', name: 'Ada', poses: { smile: 'smile' }, spritesheet: { atlasUrl } } },
        });
        const system = savedSprite({ animation: 'idle', animationFrame: 0, pose: 'smile' });
        expect(() => captureReproducerImageAssets(engine, system, [])).toThrow(/missing from the active cache/);
        expect(fetch).not.toHaveBeenCalled();
        await spritesheets.load({ atlasUrl });
        const resources = captureReproducerImageAssets(engine, system, []);
        expect(resources.paths).toEqual([]);
        expect(resources.current()).toBe(true);
        await handler.restoreSystem(system, resources.current);
        expect(display.layers.sprites.children).toHaveLength(1);
        expect(fetch).toHaveBeenCalledTimes(1);
        handler.reset();
        spritesheets.clear();
        expect(resources.current()).toBe(false);
        await handler.restoreSystem(system, resources.current);
        expect(display.layers.sprites.children).toHaveLength(0);
        expect(fetch).toHaveBeenCalledTimes(1);
        await spritesheets.load({ atlasUrl });
        expect(resources.current()).toBe(false);
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it.each(['absent', 'toString'])('rejects atlas frame %s when the loaded descriptor does not own it', async frame => {
        const fetch = stubSheets();
        const { engine, spritesheets } = fixture({
            characters: { Ada: { displayName: 'Ada', name: 'Ada', poses: { smile: frame }, spritesheet: { atlasUrl } } },
        });
        await spritesheets.load({ atlasUrl });
        expect(() => captureReproducerImageAssets(engine, savedSprite({ pose: 'smile' }), [])).toThrow(/frame is missing/);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});
