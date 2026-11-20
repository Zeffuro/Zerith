import type { Engine, EngineBootstrapOptions } from '@zeffuro/zerith-core';

import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ bootstrap: vi.fn<(options: EngineBootstrapOptions) => Promise<Engine>>(), engine: { destroy: vi.fn(), events: { off: vi.fn(), on: vi.fn() }, start: vi.fn(), startScreen: { show: vi.fn(async () => {}) } } }));
vi.mock('@zeffuro/zerith-core', async () => {
    const schemas = await import('@zeffuro/zerith-core/schemas');
    const resolver = await import('../../../../core/src/utils/ManifestResolver');
    const { registerEngineDisposal } = await import('../../../../core/src/runtime/engineDisposal');
    return {
        bootstrapEngine: mocks.bootstrap,
        createDesktopAnnouncementQueue: () => Promise.resolve(undefined),
        EngineConfigSchema: schemas.EngineConfigSchema,
        parseSceneFile: schemas.parseSceneFile,
        registerEngineDisposal,
        resolveManifestValue: resolver.resolveManifestValue,
        resolveScenes: resolver.resolveScenes,
    };
});
import { bootstrapPlayer, loadEngineConfig } from '../bootstrapPlayer';

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('exported player JSON source metadata', () => {
    it('keeps valid player settings and button art when another artwork value is malformed', async () => {
        vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({
            player: { buttonArt: { back: 123, settings: 'assets/gear.svg', unknown: 'assets/icon.svg' }, title: 'Authored title' },
        }))));
        expect(await loadEngineConfig('https://host/engine.config.json')).toEqual({
            player: { buttonArt: { settings: 'assets/gear.svg' }, title: 'Authored title' },
        });
    });

    it.each(['inline', 'external'] as const)('retains %s scene/child/option opaque metadata before engine bootstrap', async mode => {
        const source = JSON.parse('{"commands":[{"type":"dialogue","speaker":"","text":"Edited","lineId":"line","__proto__":{"data":true},"opaque":{"type":"for","step":0}},{"type":"choice","options":[{"label":"Go","labelId":"go","__proto__":{"option":true},"commands":[{"type":"wait","duration":1,"opaque":{"child":true}}]}]}],"__proto__":{"scene":true},"localeNamespace":"story"}') as { commands: unknown[] };
        const manifest = { scenes: { intro: mode === 'inline' ? source : '/scenes/intro.json' }, startScene: 'intro' };
        const files = new Map([['https://host/sub/game/game.json', JSON.stringify(manifest)], ['https://host/sub/game/scenes/intro.json', JSON.stringify(source)]]);
        vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(new Response(files.get(url) ?? '', { status: files.has(url) ? 200 : 404 }))));
        mocks.bootstrap.mockResolvedValue(mocks.engine as unknown as Engine);
        await bootstrapPlayer({ baseUrl: 'https://host/sub/game/', canvas: {} as HTMLCanvasElement, compiledContentUrl: false, configUrl: false, preloadAssets: false, shell: false });
        expect(mocks.bootstrap.mock.calls[0][0].scenes?.intro).toEqual(source.commands);
        expect(Object.hasOwn(mocks.bootstrap.mock.calls[0][0].scenes!.intro[0], '__proto__')).toBe(true);
    });

    it.each(['inline', 'external'] as const)('ignores reserved keys in %s macro documents before command admission', async mode => {
        const shot = [
            { duration: 250, type: 'camera', xRatio: 0.75, zoom: 2 },
            { style: 'title', text: 'East wing', type: 'screen_text' },
        ];
        const macros = { $notes: [{ ignored: true }], $schema: 'zerith/macros', shot };
        const manifest = { macros: mode === 'inline' ? macros : '/macros.json', scenes: { intro: [{ name: 'shot', type: 'call' }] } };
        const files = new Map([['https://host/sub/game/game.json', JSON.stringify(manifest)], ['https://host/sub/game/macros.json', JSON.stringify(macros)]]);
        vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(new Response(files.get(url) ?? '', { status: files.has(url) ? 200 : 404 }))));
        mocks.bootstrap.mockResolvedValue(mocks.engine as unknown as Engine);
        await bootstrapPlayer({ baseUrl: 'https://host/sub/game/', canvas: {} as HTMLCanvasElement, compiledContentUrl: false, configUrl: false, preloadAssets: false, shell: false });
        expect(mocks.bootstrap.mock.calls[0][0].macros).toEqual({ shot });
    });
});
