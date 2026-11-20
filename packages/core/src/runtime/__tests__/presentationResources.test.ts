import { describe, expect, it, vi } from 'vitest';

import type { ExecutionContext, Script } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { EventBus } from '../../managers/EventBus';
import { sourceFingerprint } from '../../managers/flowContinuation';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { LocaleResourceProfilesSchema, LocalizationConfigSchema } from '../../schemas/localizationSchemas';
import { authoredProvenance, unknownProvenance } from '../commandProvenance';
import { createRuntimeLocalization } from '../presentationLocalization';

const line = (text: string) => ({ lineId: 'shared', speaker: '', text, type: 'dialogue', voice: 'audio/source.ogg' });
const profiles = { fr: { font: { assetUrl: 'fonts/fr.woff2', family: 'French' }, images: { 'img/a.png': 'img/b.png', 'img/b.png': 'img/c.png' },
    voices: { custom: { shared: { assetUrl: 'audio/fr.json', cue: 'opening', onAdvance: 'stop' as const, volume: 0.6 } }, 'scene.A': { shared: 'audio/scene-fr.ogg' } } } };
const context = (kind: 'macro' | 'scene', name: string, path: (number | string)[] = [0]): ExecutionContext => ({ executionScene: 'other', generation: 1, occurrence: 1, provenance: authoredProvenance(kind, name, path) });
function fixture() {
    const macros = { inner: [line('Macro source')] }, scenes = { A: [line('Scene source')] };
    return createRuntimeLocalization({ defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: {} } }, macroNamespaces: { inner: 'custom' }, macros, profiles, scenes });
}

describe('locale presentation resource profiles', () => {
    it('uses exact authored voice address, text and ID, with scene/macro separation and authored fallback', () => {
        const localization = fixture();
        const text = { lineId: 'shared', source: 'Macro source', voice: 'audio/source.ogg' };
        expect(localization.resources.voice(text, context('macro', 'inner'))).toEqual(profiles.fr.voices.custom.shared);
        expect(localization.resources.voice({ ...text, source: 'Scene source' }, context('scene', 'A'))).toEqual({ assetUrl: 'audio/scene-fr.ogg' });
        for (const candidate of [undefined, context('macro', 'absent'), context('macro', 'inner', [8]), { ...context('macro', 'inner'), provenance: unknownProvenance('continuation-restore') }]) {
            expect(localization.resources.voice(text, candidate)).toEqual({ assetUrl: text.voice });
        }
        expect(localization.resources.voice({ ...text, source: 'Changed' }, context('macro', 'inner'))).toEqual({ assetUrl: text.voice });
        expect(localization.resources.voice({ ...text, lineId: 'other' }, context('macro', 'inner'))).toEqual({ assetUrl: text.voice });
    });

    it('maps images once by exact authored key and shares source/default/staged selection with text', () => {
        const localization = fixture();
        expect(localization.resources.image('img/a.png')).toBe('img/b.png');
        expect(localization.resources.image('/img/a.png')).toBe('/img/a.png');
        expect(localization.resources.font()).toEqual(profiles.fr.font);
        const font = localization.resources.font()!;
        (font as { family: string }).family = 'Changed';
        expect(localization.resources.font()?.family).toBe('French');
        localization.setSelection({ kind: 'source' });
        expect(localization.resources.image('img/a.png')).toBe('img/a.png');
        expect(localization.resources.font()).toBeUndefined();
        expect(localization.resources.voice({ lineId: 'shared', source: 'Macro source', voice: 'authored.ogg' }, context('macro', 'inner'))).toEqual({ assetUrl: 'authored.ogg' });
        localization.setSelection({ kind: 'locale', locale: 'missing' });
        expect(localization.resources.image('img/a.png')).toBe('img/b.png');
    });

    it('snapshots safe special own keys without inherited profile/voice values or caller aliases', () => {
        const special = Object.fromEntries([['__proto__', { voices: Object.fromEntries([['constructor', Object.fromEntries([['__proto__', 'audio/own.ogg']])]]) }]]);
        const source = { lineId: '__proto__', speaker: '', text: 'Own', type: 'dialogue' };
        const localization = createRuntimeLocalization({ defaultLocale: '__proto__', locales: Object.fromEntries([['__proto__', { locale: '__proto__', namespaces: {} }]]), profiles: special, sceneNamespaces: { A: 'constructor' }, scenes: { A: [source] } });
        expect(localization.resources.voice({ lineId: '__proto__', source: 'Own' }, context('scene', 'A'))).toEqual({ assetUrl: 'audio/own.ogg' });
        Object.defineProperty(special.__proto__.voices, 'constructor', { value: Object.fromEntries([['__proto__', 'changed.ogg']]) });
        expect(localization.resources.voice({ lineId: '__proto__', source: 'Own' }, context('scene', 'A'))).toEqual({ assetUrl: 'audio/own.ogg' });
        expect(localization.resources.image('toString')).toBe('toString');
    });

    it('validates profile limits, portable URLs, collisions and accessors without executing getters', () => {
        expect(LocalizationConfigSchema.parse({ profiles }).profiles).toEqual(profiles);
        for (const url of [' javascript:bad', 'javascript:bad', 'https://', 'http:relative', '//bad host', 'file:///local', 'data:image/png,x', String.raw`a\b.png`, 'a\n.png']) {
            expect(LocaleResourceProfilesSchema.safeParse({ fr: { images: { 'image.png': url } } }).success).toBe(false);
        }
        expect(LocaleResourceProfilesSchema.safeParse(Object.fromEntries(Array.from({ length: 65 }, (_, index) => [String(index), {}]))).success).toBe(false);
        expect(LocaleResourceProfilesSchema.safeParse({ fr: {}, ' fr ': {} }).success).toBe(false);
        const getter = vi.fn(() => 'a.png');
        expect(LocaleResourceProfilesSchema.safeParse({ fr: { images: Object.defineProperty({}, 'a.png', { enumerable: true, get: getter }) } }).success).toBe(false);
        expect(getter).not.toHaveBeenCalled();
    });

    it('resolves a real nested macro Flow occurrence without changing authored source/fingerprints', async () => {
        const scenes: Record<string, Script> = { A: [{ name: 'outer', type: 'call' }, line('Scene source')] };
        const macros: Record<string, Script> = { inner: [line('Macro source')], outer: [{ name: 'inner', type: 'call' }] };
        const before = JSON.stringify({ macros, scenes });
        const fingerprint = sourceFingerprint(scenes.A, Object.entries(macros));
        const localization = createRuntimeLocalization({ defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: {} } }, macroNamespaces: { inner: 'custom' }, macros, profiles, scenes });
        const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const manager = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        manager.loadScenes(scenes);
        for (const [name, script] of Object.entries(macros)) manager.registerTemplate(name, script);
        await manager.jumpToScene('A');
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes: manager });
        const observed: unknown[] = [];
        flow.registerHandlers([new CallHandler(logger as never, manager, flow), { autoNext: true, execute: (command, execution) => {
            observed.push(localization.resources.voice({ lineId: String(command.lineId), source: String(command.text), voice: String(command.voice) }, execution));
        }, type: 'dialogue' }]);
        flow.start(); for (let index = 0; index < 60; index++) await Promise.resolve();
        expect(observed).toEqual([profiles.fr.voices.custom.shared, { assetUrl: 'audio/scene-fr.ogg' }]);
        expect(JSON.stringify({ macros, scenes })).toBe(before);
        expect(sourceFingerprint(scenes.A, Object.entries(macros))).toBe(fingerprint);
        flow.destroy();
    });
    it('ignores inherited profile catalogs and font aliases', () => {
        const input = Object.assign(Object.create({ fontFamilies: { fr: 'inherited-family' }, profiles }) as { defaultLocale: string; locales: { fr: { locale: string; namespaces: Record<string, never> } } }, { defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: {} } } });
        const localization = createRuntimeLocalization(input);
        expect(localization.resources.image('img/a.png')).toBe('img/a.png');
        expect(localization.resources.font()).toBeUndefined();
    });

});
