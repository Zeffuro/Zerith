import { describe, expect, it } from 'vitest';

import type { BaseCommand, LocaleBundle } from '../types';

import { LocaleBundleSchema, parseLocaleBundle } from '../schemas';
import {
    collectDialogueLocalizationReferences,
    collectTextLocalizationReferences,
    resolveLocalizedText,
    validateLocalizationCoverage,
} from '../utils/Localization';

describe('localization', () => {
    it('parses locale bundles and reports useful errors', () => {
        const parsed = LocaleBundleSchema.parse({
            $schema: 'zerith/locale',
            locale: 'en',
            namespaces: {
                'scene.intro': {
                    'intro.line.001': 'Hello.',
                },
            },
            schemaVersion: 2,
        });

        expect(parsed.locale).toBe('en');
        expect(parsed.namespaces['scene.intro']?.['intro.line.001']).toBe('Hello.');

        const invalid = parseLocaleBundle({
            locale: '',
            namespaces: {},
        });

        expect(invalid).toMatchObject({
            success: false,
        });
        if (!invalid.success) {
            expect(invalid.error).toContain('locale');
        }
    });

    it('collects dialogue line IDs from nested command scripts', () => {
        const script: BaseCommand[] = [
            {
                lineId: 'intro.line.001',
                speaker: 'narrator',
                text: 'Opening.',
                type: 'dialogue',
            },
            {
                options: [
                    {
                        commands: [
                            {
                                lineId: 'intro.branch.001',
                                speaker: 'narrator',
                                text: 'Branch.',
                                type: 'dialogue',
                            },
                        ],
                        label: 'Branch',
                    },
                ],
                type: 'choice',
            },
            {
                onTrue: [
                    {
                        commands: [
                            {
                                lineId: 'intro.block.001',
                                speaker: 'narrator',
                                text: 'Block.',
                                type: 'dialogue',
                            },
                        ],
                        type: 'block',
                    },
                ],
                type: 'if',
            },
        ];

        const references = collectDialogueLocalizationReferences(script, { namespace: 'scene.intro' });

        expect(references.map((reference) => reference.lineId)).toEqual([
            'intro.line.001',
            'intro.branch.001',
            'intro.block.001',
        ]);
        expect(references.map((reference) => reference.namespace)).toEqual([
            'scene.intro',
            'scene.intro',
            'scene.intro',
        ]);
        expect(references.map(reference => reference.path)).toEqual([[0], [1, 'options', 0, 'commands', 0], [2, 'onTrue', 0, 'commands', 0]]);
    });

    it('keeps command-like plugin payloads opaque and reports actual known child paths', () => {
        const line = { lineId: 'line', speaker: '', text: 'Text', type: 'dialogue' };
        const plugin = { body: [line], commands: [line], onFalse: [line], onTrue: [line], options: [{ commands: [line], label: 'Metadata', labelId: 'metadata' }], type: 'plugin.data' };
        const script = [plugin, { body: [{ body: [line], type: 'while' }], type: 'for' }];
        expect(collectTextLocalizationReferences(script)).toEqual([{ kind: 'dialogue', lineId: 'line', namespace: undefined, path: [1, 'body', 0, 'body', 0], text: 'Text' }]);
    });

    it('does not resolve inherited namespace or translation properties', () => {
        const bundle: LocaleBundle = { locale: 'en', namespaces: { story: { line: 'Present' } } };
        expect(resolveLocalizedText(bundle, 'toString', { fallback: 'Source', namespace: 'story' })).toBe('Source');
        expect(resolveLocalizedText(bundle, 'line', { fallback: 'Source', namespace: 'constructor' })).toBe('Source');
        expect(resolveLocalizedText(bundle, 'constructor')).toBeUndefined();
        const own = JSON.parse('{"locale":"en","namespaces":{"__proto__":{"constructor":"Own"}}}') as LocaleBundle;
        expect(resolveLocalizedText(own, 'constructor', { namespace: '__proto__' })).toBe('Own');
    });

    it('collects choice option label IDs as localizable text references', () => {
        const script: BaseCommand[] = [
            {
                id: 'intro.choice.ready',
                options: [
                    {
                        id: 'intro.choice.ready.yes',
                        label: 'Ready',
                        labelId: 'intro.choice.ready.yes.label',
                    },
                    {
                        label: 'No localized ID',
                    },
                ],
                type: 'choice',
            },
        ];

        const references = collectTextLocalizationReferences(script, { namespace: 'scene.intro' });

        expect(references).toEqual([
            {
                choiceId: 'intro.choice.ready',
                kind: 'choice-option',
                lineId: 'intro.choice.ready.yes.label',
                namespace: 'scene.intro',
                optionId: 'intro.choice.ready.yes',
                path: [0],
                text: 'Ready',
            },
        ]);
        expect(collectDialogueLocalizationReferences(script, { namespace: 'scene.intro' })).toEqual([]);
    });

    it('validates localization coverage and resolves fallback text', () => {
        const bundle: LocaleBundle = {
            locale: 'en',
            namespaces: {
                'scene.intro': {
                    'intro.line.001': 'Localized opening.',
                    'intro.unused.001': 'Unused.',
                },
            },
            schemaVersion: 2,
        };
        const references = [
            {
                lineId: 'intro.line.001',
                namespace: 'scene.intro',
                path: [0],
                text: 'Opening.',
            },
            {
                lineId: 'intro.missing.001',
                namespace: 'scene.intro',
                path: [1],
                text: 'Missing.',
            },
        ];

        expect(resolveLocalizedText(bundle, 'intro.line.001', { namespace: 'scene.intro' }))
            .toBe('Localized opening.');
        expect(resolveLocalizedText(bundle, 'intro.missing.001', {
            fallback: 'Missing.',
            namespace: 'scene.intro',
        })).toBe('Missing.');

        const coverage = validateLocalizationCoverage(bundle, references);

        expect(coverage.missing).toEqual([references[1]]);
        expect(coverage.unused).toEqual([
            {
                lineId: 'intro.unused.001',
                namespace: 'scene.intro',
            },
        ]);
    });
});


describe('localization coverage identities', () => {
    it('does not confuse colon-containing namespace and line ID pairs', () => {
        const bundle: LocaleBundle = { locale: 'en', namespaces: { a: { 'b:c': 'Second' }, 'a:b': { c: 'First' } } };
        const references = [{ lineId: 'c', namespace: 'a:b', path: [0], text: 'First' }];
        expect(validateLocalizationCoverage(bundle, references).unused).toEqual([{ lineId: 'b:c', namespace: 'a' }]);
    });

    it('marks only the first actual fallback namespace as used and keeps a literal wildcard namespace independent', () => {
        const bundle: LocaleBundle = { locale: 'en', namespaces: { '*': { other: 'Other' }, first: { id: 'First' }, second: { id: 'Second' } } };
        const references = [{ lineId: 'id', path: [0], text: 'Fallback' }];
        expect(resolveLocalizedText(bundle, 'id')).toBe('First');
        expect(validateLocalizationCoverage(bundle, references).unused).toEqual([{ lineId: 'other', namespace: '*' }, { lineId: 'id', namespace: 'second' }]);
        expect(validateLocalizationCoverage(bundle, [{ lineId: 'absent', path: [0], text: 'Source' }]).missing).toHaveLength(1);
    });
});
