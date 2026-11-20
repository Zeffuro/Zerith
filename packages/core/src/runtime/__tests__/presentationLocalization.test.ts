import { describe, expect, it } from 'vitest';

import type { ExecutionContext, LocaleBundle, Script } from '../../types';

import { sourceFingerprint } from '../../managers/flowContinuation';
import { LocalizationConfigSchema } from '../../schemas/localizationSchemas';
import { authoredProvenance, generatedProvenance, unknownProvenance } from '../commandProvenance';
import { createRuntimeLocalization, parseLocaleSelection } from '../presentationLocalization';

const line = (text = 'Hello {name}') => ({ lineId: 'shared', speaker: '', text, type: 'dialogue' });
function context(kind: 'macro' | 'scene', name: string, path: (number | string)[] = [0]): ExecutionContext {
    return Object.freeze({ executionScene: 'B', generation: 4, occurrence: 12, provenance: authoredProvenance(kind, name, path) });
}
function fixture() {
    const scenes: Record<string, Script> = { A: [line()], B: [line()] };
    const macros = { one: [{ commands: [line()], type: 'block' }], two: [{ options: [{ commands: [line()], label: 'Pick', labelId: 'shared' }, { label: 'Other', labelId: 'shared' }], type: 'choice' }] };
    const fr: LocaleBundle = { locale: 'fr', namespaces: { alternate: { shared: 'Second {name}' }, custom: { shared: 'Scene {name}' }, 'macro.one': { shared: 'First {name}' } } };
    const localizer = createRuntimeLocalization({ defaultLocale: 'fr', locales: { fr }, macroNamespaces: { two: 'alternate' }, macros, sceneNamespaces: { A: 'custom' }, scenes });
    return { fr, localizer, macros, scenes };
}

describe('presentation-time runtime localization', () => {
    it('uses the exact authored scene or macro namespace across nested branches and execution-scene changes', () => {
        const { localizer } = fixture();
        const text = { kind: 'dialogue' as const, lineId: 'shared', source: 'Hello {name}' };
        expect(localizer.resolve(text, context('scene', 'A'))).toBe('Scene {name}');
        expect(localizer.resolve(text, context('macro', 'one', [0, 'commands', 0]))).toBe('First {name}');
        expect(localizer.resolve(text, context('macro', 'two', [0, 'options', 0, 'commands', 0]))).toBe('Second {name}');
        expect(localizer.resolve(text, context('scene', 'B'))).toBe(text.source);
    });

    it('resolves choice labels by their owning command address and option index without touching branches', () => {
        const { localizer } = fixture();
        expect(localizer.resolve({ kind: 'choice-option', lineId: 'shared', optionIndex: 0, source: 'Pick' }, context('macro', 'two'))).toBe('Second {name}');
        expect(localizer.resolve({ kind: 'choice-option', lineId: 'shared', optionIndex: 1, source: 'Other' }, context('macro', 'two'))).toBe('Second {name}');
        expect(localizer.resolve({ kind: 'choice-option', lineId: 'shared', optionIndex: 1, source: 'Pick' }, context('macro', 'two'))).toBe('Pick');
        expect(localizer.resolve({ kind: 'choice-option', lineId: 'shared', optionIndex: 9, source: 'Pick' }, context('macro', 'two'))).toBe('Pick');
    });

    it('never guesses a caller namespace or first matching ID for unknown, plugin, generated or unverified restored ancestry', () => {
        const { localizer } = fixture();
        const text = { kind: 'dialogue' as const, lineId: 'shared', source: 'Hello {name}' };
        for (const provenance of [unknownProvenance('direct-command'), unknownProvenance('continuation-restore'), generatedProvenance(context('scene', 'A'), 'plugin-effect')]) {
            expect(localizer.resolve(text, { ...context('scene', 'A'), provenance })).toBe(text.source);
        }
        expect(localizer.resolve(text)).toBe(text.source);
        expect(localizer.resolve(text, context('macro', 'absent'))).toBe(text.source);
        expect(localizer.resolve(text, context('macro', 'one', [0, 'commands', 8]))).toBe(text.source);
    });

    it('keeps authored command objects and source fingerprints identical across language choices', () => {
        const { fr, localizer, macros, scenes } = fixture();
        const before = JSON.stringify({ macros, scenes });
        const fingerprint = sourceFingerprint(scenes.A, Object.entries(macros));
        for (const selection of [{ kind: 'source' as const }, { kind: 'locale' as const, locale: 'fr' }]) {
            localizer.setSelection(selection);
            localizer.resolve({ kind: 'dialogue', lineId: 'shared', source: 'Hello {name}' }, context('scene', 'A'));
        }
        expect(JSON.stringify({ macros, scenes })).toBe(before);
        expect(sourceFingerprint(scenes.A, Object.entries(macros))).toBe(fingerprint);
        fr.namespaces.custom.shared = 'Retargeted catalog';
        expect(localizer.resolve({ kind: 'dialogue', lineId: 'shared', source: 'Hello {name}' }, context('scene', 'A'))).toBe('Scene {name}');
    });

    it('indexes only known grammar and refuses stale or mismatched source display fields', () => {
        const hidden = line();
        const script: Script = [{ commands: [hidden], type: 'plugin.data' }, { body: [{ onFalse: [hidden], type: 'if' }], type: 'while' }];
        const localizer = createRuntimeLocalization({ defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: { 'scene.A': { shared: 'Translated' } } } }, scenes: { A: script } });
        const text = { kind: 'dialogue' as const, lineId: 'shared', source: hidden.text };
        expect(localizer.resolve(text, context('scene', 'A', [0, 'commands', 0]))).toBe(text.source);
        expect(localizer.resolve(text, context('scene', 'A', [1, 'body', 0, 'onFalse', 0]))).toBe('Translated');
        hidden.text = 'Changed source';
        expect(localizer.resolve({ ...text, source: hidden.text }, context('scene', 'A', [1, 'body', 0, 'onFalse', 0]))).toBe(hidden.text);
    });

    it('distinguishes explicit source from every valid locale ID and ignores inherited catalog values', () => {
        const locales = Object.fromEntries(['__source__', '__proto__', 'constructor'].map(locale => [locale, { locale, namespaces: { 'scene.A': { shared: locale } } }]));
        const localizer = createRuntimeLocalization({ defaultLocale: '__source__', locales, scenes: { A: [line()] } }, { kind: 'locale', locale: '__proto__' });
        const text = { kind: 'dialogue' as const, lineId: 'shared', source: 'Hello {name}' };
        expect(localizer.resolve(text, context('scene', 'A'))).toBe('__proto__');
        localizer.setSelection({ kind: 'source' });
        expect(localizer.resolve(text, context('scene', 'A'))).toBe(text.source);
        localizer.setSelection({ kind: 'locale', locale: 'toString' });
        expect(localizer.resolve(text, context('scene', 'A'))).toBe('__source__');
        expect(createRuntimeLocalization({ defaultLocale: 'constructor', locales: {} }).getSelection()).toEqual({ kind: 'source' });
    });

    it('keeps a deliberately empty translation while falling back for missing IDs', () => {
        const localizer = createRuntimeLocalization({ defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: { 'scene.A': { shared: '' } } } }, scenes: { A: [line()] } });
        expect(localizer.resolve({ kind: 'dialogue', lineId: 'shared', source: 'Hello {name}' }, context('scene', 'A'))).toBe('');
        expect(localizer.resolve({ kind: 'dialogue', lineId: 'other', source: 'Hello {name}' }, context('scene', 'A'))).toBe('Hello {name}');
    });

    it('validates additive macro namespace metadata with own special keys and normalization collision guards', () => {
        const macroNamespaces = Object.fromEntries([['__proto__', ' custom '], ['constructor', 'other']]);
        expect(LocalizationConfigSchema.parse({ macroNamespaces }).macroNamespaces).toEqual(Object.fromEntries([['__proto__', 'custom'], ['constructor', 'other']]));
        expect(LocalizationConfigSchema.safeParse({ macroNamespaces: { one: 'a', ' one ': 'b' } }).success).toBe(false);
        expect(parseLocaleSelection({ kind: 'source', locale: '__source__' })).toBeUndefined();
        expect(parseLocaleSelection(Object.create({ kind: 'locale', locale: 'fr' }) as unknown)).toBeUndefined();
    });
});

it('defaults special scene and macro names using own namespace metadata only', () => {
    const script = [line()];
    const scenes = Object.fromEntries([['constructor', script]]);
    const macros = Object.fromEntries([['__proto__', script]]);
    const localizer = createRuntimeLocalization({ defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: { 'macro.__proto__': { shared: 'Macro own' }, 'scene.constructor': { shared: 'Scene own' } } } }, macroNamespaces: {}, macros, sceneNamespaces: {}, scenes });
    const text = { kind: 'dialogue' as const, lineId: 'shared', source: 'Hello {name}' };
    expect(localizer.resolve(text, context('scene', 'constructor'))).toBe('Scene own');
    expect(localizer.resolve(text, context('macro', '__proto__'))).toBe('Macro own');
});

it('normalizes configured default and macro namespace keys consistently before resolving presentation', () => {
    const localizer = createRuntimeLocalization({ defaultLocale: ' fr ', locales: { fr: { locale: 'fr', namespaces: { custom: { shared: 'Translated' } } } }, macroNamespaces: { ' one ': ' custom ' }, macros: { one: [line()] } });
    expect(localizer.resolve({ kind: 'dialogue', lineId: 'shared', source: 'Hello {name}' }, context('macro', 'one'))).toBe('Translated');
});
