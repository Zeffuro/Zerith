import type { Engine, EngineBootstrapOptions, LocaleBundle } from '@zeffuro/zerith-core';

import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    bootstrap: vi.fn<(options: EngineBootstrapOptions) => Promise<Engine>>(),
    engine: { destroy: vi.fn(), events: { off: vi.fn(), on: vi.fn() }, start: vi.fn(), startScreen: { show: vi.fn(async () => {}) } },
}));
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
vi.mock('@zeffuro/zerith-core/utils/Localization', () => import('../../../../core/src/utils/Localization'));

import { bindAuthoredVoiceOwner } from '../../../../core/src/runtime/authoredVoiceOwner';
import { authoredProvenance } from '../../../../core/src/runtime/commandProvenance';
import { bootstrapPlayer } from '../bootstrapPlayer';

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('player authored locale metadata bootstrap', () => {
    it.each(['inline', 'file'] as const)('retains JSON/writer scene namespaces and macro namespace metadata with %s locales', async mode => {
        const source = { lineId: 'shared', speaker: '', text: 'Scene source', type: 'dialogue' };
        const macro = { lineId: 'shared', speaker: '', text: 'Macro source', type: 'dialogue' };
        const locale: LocaleBundle = { locale: '__proto__', namespaces: { customMacro: { shared: 'Macro translated' }, customScene: { shared: 'Scene translated' }, customWriter: { shared: 'Writer translated' } } };
        const locales = Object.fromEntries<LocaleBundle | string>([['__proto__', mode === 'inline' ? locale : '/locales/lang.json']]);
        const manifest = { localization: { defaultLocale: ' __proto__ ', locales, macroNamespaces: Object.fromEntries([[' __proto__ ', ' customMacro ']]), profiles: Object.fromEntries([['__proto__', { images: { 'assets/source.png': 'assets/lang.png' }, voices: { customMacro: { shared: 'assets/lang.ogg' } } }]]) }, macros: 'macros.json', scenes: Object.fromEntries<unknown>([['__proto__', { commands: [source], localeNamespace: 'customScene' }], ['writer', 'writer.zerith']]), startScene: '__proto__' };
        const files = new Map([
            ['https://host/sub/game/game.json', JSON.stringify(manifest)],
            ['https://host/sub/game/locales/lang.json', JSON.stringify(locale)],
            ['https://host/sub/game/macros.json', JSON.stringify(Object.fromEntries([['__proto__', [macro]]]))],
            ['https://host/sub/game/writer.zerith', 'namespace customWriter\n: "Writer source" [lineId="shared"]'],
        ]);
        vi.stubGlobal('fetch', vi.fn((url: string) => Promise.resolve(new Response(files.get(url) ?? '', { status: files.has(url) ? 200 : 404 }))));
        mocks.bootstrap.mockResolvedValue(mocks.engine as unknown as Engine);
        await bootstrapPlayer({ baseUrl: 'https://host/sub/game/', canvas: {} as HTMLCanvasElement, compiledContentUrl: false, configUrl: false, preloadAssets: false, shell: false });
        const options = mocks.bootstrap.mock.calls[0][0];
        expect(Object.hasOwn(options.scenes ?? {}, '__proto__')).toBe(true);
        expect(Object.hasOwn(options.macros ?? {}, '__proto__')).toBe(true);
        const localize = options.localization!;
        const execution = { executionScene: 'different', generation: 0, occurrence: 0, provenance: authoredProvenance('scene', '__proto__', [0]) };
        expect(localize({ kind: 'dialogue', lineId: 'shared', source: 'Scene source' }, execution)).toBe('Scene translated');
        expect(localize({ kind: 'dialogue', lineId: 'shared', source: 'Macro source' }, { ...execution, provenance: authoredProvenance('macro', '__proto__', [0]) })).toBe('Macro translated');
        expect(options.presentationResources?.image('assets/source.png')).toBe('assets/lang.png');
        expect(await options.assetResolver?.(options.presentationResources!.image('assets/source.png'))).toBe('https://host/sub/game/assets/lang.png');
        expect(options.presentationResources?.voice({ lineId: 'shared', source: 'Macro source', voice: 'authored.ogg' }, { ...execution, provenance: authoredProvenance('macro', '__proto__', [0]) })).toEqual({ assetUrl: 'assets/lang.ogg' });
        expect(localize({ kind: 'dialogue', lineId: 'shared', source: 'Writer source' }, { ...execution, provenance: authoredProvenance('scene', 'writer', [0]) })).toBe('Writer translated');
        expect(Object.getOwnPropertyDescriptor(options.scenes, '__proto__')?.value).toEqual([source]);
        expect(Object.getOwnPropertyDescriptor(options.macros, '__proto__')?.value).toEqual([macro]);
        expect(mocks.engine.startScreen.show).toHaveBeenCalledWith('__proto__');
    });

    it.each(['matching', 'absent', 'disabled', 'wrong config', 'stale source', 'collision', 'unsafe path', 'asset list only'] as const)(
        'checks %s voice admission against current authored source at a subpath with cache disabled', async testCase => {
            const baseUrl = 'https://host/sub/game/';
            const voiceMatching = { directory: 'audio/voices', extension: 'wav' };
            const scenePath = 'audio/voices/story.café/shared.wav';
            const macroPath = 'audio/voices/macro.entrance/shared.wav';
            const source = { lineId: 'shared', speaker: '', text: 'Macro line', type: 'dialogue' };
            const manifest = { macros: 'macros.json', scenes: { opening: 'opening.zerith' }, startScene: 'opening',
                ...(testCase === 'disabled' ? {} : { voiceMatching }) };
            const admission = { ...voiceMatching, paths: [scenePath, macroPath] };
            if (testCase === 'wrong config') admission.extension = 'ogg';
            if (testCase === 'unsafe path') admission.paths.push('../voice.wav');
            const compiled = { $schema: 'zerith/compiled-content', assets: { all: { audio: admission.paths } }, compilerVersion: 1,
                ...(testCase === 'asset list only' ? {} : { voiceMatching: admission }) };
            const writer = `namespace story.café\n: "Scene line" [lineId="${testCase === 'stale source' ? 'changed' : 'shared'}"]`;
            const files = new Map([
                ['game.json', JSON.stringify(manifest)],
                ['macros.json', JSON.stringify({ entrance: testCase === 'collision' ? [source, source] : [source] })],
                ['opening.zerith', writer],
            ]);
            if (testCase !== 'absent') files.set('zerith.content.json', JSON.stringify(compiled));
            const fetch = vi.fn((url: string) => {
                const resource = files.get(url.slice(baseUrl.length));
                return Promise.resolve(new Response(resource ?? '', { status: resource === undefined ? 404 : 200 }));
            });
            vi.stubGlobal('fetch', fetch);
            mocks.bootstrap.mockResolvedValue(mocks.engine as unknown as Engine);
            await bootstrapPlayer({ baseUrl, canvas: {} as HTMLCanvasElement, configUrl: false, prefetchCompiledAssets: false, preloadAssets: false, shell: false });
            const options = mocks.bootstrap.mock.calls[0][0];
            const context = { executionScene: 'different', generation: 0, occurrence: 0, provenance: authoredProvenance('scene', 'opening', [0]) };
            const sceneOwner = { current: () => true };
            if (context.provenance.origin.kind !== 'authored') throw new Error('Expected authored scene provenance.');
            bindAuthoredVoiceOwner(sceneOwner, context, context.provenance.origin.address, options.scenes!.opening[0]);
            const macroContext = { ...context, provenance: authoredProvenance('macro', 'entrance', [0]) };
            const macroOwner = { current: () => true };
            if (macroContext.provenance.origin.kind !== 'authored') throw new Error('Expected authored macro provenance.');
            bindAuthoredVoiceOwner(macroOwner, macroContext, macroContext.provenance.origin.address, options.macros!.entrance[0]);
            const clip = options.presentationResources?.voice({ lineId: 'shared', source: 'Scene line' }, context, sceneOwner);
            const macro = options.presentationResources?.voice({ lineId: 'shared', source: 'Macro line' }, macroContext, macroOwner);
            if (testCase === 'matching') {
                expect(clip).toEqual({ assetUrl: scenePath });
                expect(macro).toEqual({ assetUrl: macroPath });
                expect(await options.assetResolver?.(scenePath)).toBe(`${baseUrl}audio/voices/story.caf%C3%A9/shared.wav`);
            } else {
                expect(clip).toBeUndefined();
                expect(macro).toBeUndefined();
            }
            expect(fetch.mock.calls.map(([url]) => url).toSorted()).toEqual(
                ['game.json', 'macros.json', 'opening.zerith', 'zerith.content.json'].map(resource => `${baseUrl}${resource}`),
            );
        },
    );
});
