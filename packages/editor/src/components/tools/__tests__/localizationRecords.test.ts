import type { LocaleBundle } from '@zeffuro/zerith-core';

import { describe, expect, it } from 'vitest';

import { localizationEntryKey, ownLocalizationText, ownLocalizationValue, parseLocalizationEntryKey, setOwnLocalizationValue } from '../../../services/localizationRecords';
import { applyLocalizationCsvReview, createLocalizationCsv, parseLocalizationCsv, reviewLocalizationCsv } from '../localizationCsv';
import {
    buildLocalizationPanelRows,
    createLocaleBundleFromRows,
    createLocalizationRoundTripDocument,
    createMissingLocaleEntryDrafts,
    createTranslatorImportDrafts,
    pruneUnusedLocaleBundleEntries,
    updateLocaleBundleEntries,
} from '../localizationPanelModel';

function rows(namespace: string, lineId: string) {
    return buildLocalizationPanelRows({ sceneNamespaces: { intro: namespace }, scenePaths: {}, scenes: { intro: [{ lineId, text: 'Source', type: 'dialogue' }] } });
}

describe('localization own dictionary edits', () => {
    it.each(['__proto__', 'constructor'])('creates, fills, updates and prunes own special keys (%s)', namespace => {
        const keys = ['__proto__', 'constructor', 'toString'];
        const sourceRows = keys.flatMap(lineId => rows(namespace, lineId));
        const beforePrototype = Object.getOwnPropertyDescriptors(Object.prototype);
        const beforeConstructor = Object.getOwnPropertyDescriptors(Object);
        const created = createLocaleBundleFromRows('en', sourceRows);
        expect(Object.keys(created.namespaces)).toEqual([namespace]);
        for (const key of keys) expect(ownLocalizationText(created, namespace, key)).toBe('Source');
        const updates = createMissingLocaleEntryDrafts(sourceRows);
        const filled = updateLocaleBundleEntries({ locale: 'en', namespaces: {} }, updates);
        expect(filled.namespaces).toEqual(created.namespaces);
        const edited = updateLocaleBundleEntries(filled, { [localizationEntryKey(namespace, '__proto__')]: 'Changed' });
        expect(ownLocalizationText(edited, namespace, '__proto__')).toBe('Changed');
        expect(ownLocalizationText(filled, namespace, '__proto__')).toBe('Source');
        const unused = sourceRows.map(row => ({ ...row, status: 'unused' as const }));
        const pruned = pruneUnusedLocaleBundleEntries(edited, unused.filter(row => row.lineId === 'constructor'));
        expect(Object.keys(ownLocalizationValue(pruned.namespaces, namespace)!)).toEqual(['__proto__', 'toString']);
        expect(Object.getOwnPropertyDescriptors(Object.prototype)).toEqual(beforePrototype);
        expect(Object.getOwnPropertyDescriptors(Object)).toEqual(beforeConstructor);
        expect(serialized(pruned)).toEqual(pruned);
    });

    it('keeps special namespace entries through translator JSON and draft export', () => {
        const sourceRows = rows('__proto__', '__proto__');
        const original = createLocalizationRoundTripDocument('en', sourceRows, { [localizationEntryKey('__proto__', '__proto__')]: 'Translation' });
        const imported = createTranslatorImportDrafts(serialized(original));
        const bundle = updateLocaleBundleEntries({ locale: 'en', namespaces: {} }, imported.updates);
        expect(ownLocalizationText(bundle, '__proto__', '__proto__')).toBe('Translation');
    });

    it('ignores inherited and accessor dictionary values but preserves own special data values', () => {
        const inherited = Object.create({ key: 'Inherited' }) as Record<string, string>;
        expect(ownLocalizationValue(inherited, 'key')).toBeUndefined();
        Object.defineProperty(inherited, 'getter', { get: () => { throw new Error('No getter'); } });
        expect(ownLocalizationValue(inherited, 'getter')).toBeUndefined();
        setOwnLocalizationValue(inherited, '__proto__', 'Own');
        expect(ownLocalizationValue(inherited, '__proto__')).toBe('Own');
        expect(Object.getPrototypeOf(inherited)).toEqual({ key: 'Inherited' });
        const bundle: LocaleBundle = { locale: 'en', namespaces: {} };
        expect(ownLocalizationText(bundle, 'constructor', 'name')).toBeUndefined();
        expect(ownLocalizationText(bundle, '__proto__', 'toString')).toBeUndefined();
    });

    it('uses default namespaces and no source path when a special scene key has no own mapping', () => {
        const input = { sceneNamespaces: {}, scenePaths: {}, scenes: Object.fromEntries([['constructor', [{ lineId: 'line', text: 'Source', type: 'dialogue' }]]]) };
        expect(buildLocalizationPanelRows(input)[0]).toMatchObject({ locations: [{ sourcePath: undefined }], namespace: 'scene.constructor' });
    });
});


describe('collision-free localization entry identities', () => {
    it('keeps colliding colon pairs independent through row grouping, fill, edit, translator export/import, CSV and prune', () => {
        const first = localizationEntryKey('a:b', 'c');
        const second = localizationEntryKey('a', 'b:c');
        expect(first).not.toBe(second);
        expect(parseLocalizationEntryKey(first)).toEqual(['a:b', 'c']);
        const sourceRows = [...rows('a:b', 'c'), ...rows('a', 'b:c')];
        const input = { sceneNamespaces: { first: 'a:b', second: 'a' }, scenePaths: {}, scenes: { first: [{ lineId: 'c', text: 'Source', type: 'dialogue' }], second: [{ lineId: 'b:c', text: 'Source', type: 'dialogue' }] } };
        const filled = updateLocaleBundleEntries({ locale: 'en', namespaces: {} }, createMissingLocaleEntryDrafts(sourceRows));
        const edited = updateLocaleBundleEntries(filled, { [first]: 'One', [second]: 'Two' });
        const grouped = buildLocalizationPanelRows(input, edited);
        expect(grouped).toHaveLength(2);
        const document = createLocalizationRoundTripDocument('en', grouped, { [first]: 'Draft one', [second]: 'Draft two' });
        const imported = createTranslatorImportDrafts(serialized(document));
        const restored = updateLocaleBundleEntries(edited, imported.updates);
        expect(ownLocalizationText(restored, 'a:b', 'c')).toBe('Draft one');
        expect(ownLocalizationText(restored, 'a', 'b:c')).toBe('Draft two');
        const parsedCsv = parseLocalizationCsv(createLocalizationCsv(document));
        const review = reviewLocalizationCsv(parsedCsv, 'en', grouped);
        expect(applyLocalizationCsvReview(edited, review, grouped)).toEqual(restored);
        const pruned = pruneUnusedLocaleBundleEntries(edited, [{ ...sourceRows[0], status: 'unused' }]);
        expect(ownLocalizationText(pruned, 'a:b', 'c')).toBeUndefined();
        expect(ownLocalizationText(pruned, 'a', 'b:c')).toBe('Two');
    });

    it.each(['a:b:c', '["a","b:c","extra"]', '["a",4]', '{"namespace":"a","lineId":"b"}', '[ "a", "b" ]'])('refuses unrecognized update identities without changing the original (%s)', key => {
        const original: LocaleBundle = { locale: 'en', namespaces: { a: { b: 'Saved' } } };
        expect(() => updateLocaleBundleEntries(original, { [key]: 'Changed' })).toThrow('Invalid localization entry identity');
        expect(original.namespaces).toEqual({ a: { b: 'Saved' } });
    });
});

function serialized(value: unknown): unknown {
    const text = JSON.stringify(value);
    return JSON.parse(text) as unknown;
}
