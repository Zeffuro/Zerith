import type { LocaleBundle } from '@zeffuro/zerith-core';

import { describe, expect, it } from 'vitest';

import type { LocalizationPanelRow, LocalizationRoundTripDocument } from '../localizationPanelModel';

import { applyLocalizationCsvReview, createLocalizationCsv, parseLocalizationCsv, reviewLocalizationCsv } from '../localizationCsv';
import { buildLocalizationPanelRows, createLocalizationRoundTripDocument, toLocalizationEntryKey } from '../localizationPanelModel';

const columns = ['locale', 'namespace', 'lineId', 'kind', 'sourceText', 'value', 'status', 'literalEncoding'];
const bundle: LocaleBundle = { locale: 'fr', namespaces: { intro: { greeting: 'Bonjour', untouched: 'Keep' } } };

function document(value = 'Salut'): LocalizationRoundTripDocument {
    return createLocalizationRoundTripDocument('fr', rows(value));
}

function rawCsv(records: string[][], headers = columns): string {
    return [headers, ...records].map(record => record.map(value => `"${value.replaceAll('"', '""')}"`).join(',')).join('\r\n');
}

function record(value = 'Salut'): string[] {
    return ['fr', 'intro', 'greeting', 'dialogue', 'Hello', value, 'translated', 'plain'];
}

function rows(value = 'Bonjour', sourceText = 'Hello'): LocalizationPanelRow[] {
    return [{ issueSeverity: 'none', kind: 'dialogue', lineId: 'greeting', locations: [], namespace: 'intro', sourceText, status: 'translated', value }];
}

describe('translator CSV', () => {
    it('roundtrips visible nested dialogue, choices, unused entries and unsaved Unicode translations exactly', () => {
        const source = buildLocalizationPanelRows({
            sceneNamespaces: { intro: 'story.intro' },
            scenePaths: { intro: '/game/scenes/intro.json' },
            scenes: { intro: [{
                options: [{ commands: [{ lineId: 'reply', speaker: 'Ari', text: 'Hello, "world"!\r\nNext line 👩🏽‍🚀', type: 'dialogue' }], label: 'Café?', labelId: 'cafe' }],
                type: 'choice',
            }] },
        }, { locale: 'fr', namespaces: { 'story.intro': { cafe: 'Café!', old: 'Unused', reply: 'Saved' } } });
        const original = createLocalizationRoundTripDocument('fr', source, { [toLocalizationEntryKey('story.intro', 'reply')]: '更新\n"Bonjour", café 👩🏽‍🚀' });
        const text = createLocalizationCsv(original);

        expect(text.endsWith('\r\n')).toBe(true);
        expect(parseLocalizationCsv(text)).toEqual(original);
        expect(parseLocalizationCsv(`\uFEFF${text}`)).toEqual(original);
        expect(original.entries.find(entry => entry.lineId === 'reply')?.value).toBe('更新\n"Bonjour", café 👩🏽‍🚀');
        expect(original.entries.find(entry => entry.lineId === 'old')?.kind).toBe('unused');
    });

    it.each(['=1+2', '+SUM(A1)', '-42', '@SUM(A1)', '\t=1+2', '\r=1+2', '\n=1+2', ' =1+2', "'literal", "'=literal", '普通の文章'])('roundtrips spreadsheet literals without evaluating or dropping prefixes: %j', value => {
        const original = document(value);
        const text = createLocalizationCsv(original);
        expect(parseLocalizationCsv(text)).toEqual(original);
        if (/^[\s=+\-@']/u.test(value)) expect(text).toContain(`"'${value.replaceAll('"', '""')}"`);
    });

    it('imports plain external CSV, reordered headers, LF separators and empty translations', () => {
        const values = record('');
        values[4] = "'=source literal";
        const text = rawCsv([values.toReversed()], columns.toReversed()).replaceAll('\r\n', '\n');
        expect(parseLocalizationCsv(text).entries[0]).toMatchObject({ sourceText: "'=source literal", value: '' });
        expect(parseLocalizationCsv(rawCsv([record('=SUM(A1)')])).entries[0].value).toBe('=SUM(A1)');
    });

    it.each([
        ['', 'headers'],
        ['locale,namespace', 'headers'],
        [rawCsv([], columns), 'no entries'],
        [rawCsv([record()], [...columns.slice(0, -1), 'locale']), 'headers'],
        [rawCsv([record()], [...columns.slice(0, -1), 'unexpected']), 'headers'],
        [rawCsv([record().slice(0, -1)]), 'columns'],
        [rawCsv([[...record(), 'extra']]), 'columns'],
        [rawCsv([record()]) + '\r\n\r\n', 'columns'],
        [rawCsv([]) + '\r\n"unterminated', 'unterminated'],
        [rawCsv([]) + '\r\n"fr"x,intro,greeting,dialogue,Hello,Salut,translated,plain', 'quoting'],
        [rawCsv([]) + '\r\nf"r,intro,greeting,dialogue,Hello,Salut,translated,plain', 'quoting'],
    ])('rejects malformed CSV before returning any draft: %j', (text, message) => {
        expect(() => parseLocalizationCsv(text)).toThrow(message);
    });

    it.each([
        [0, '', 'needs a locale'],
        [1, ' ', 'needs a locale'],
        [2, '', 'needs a locale'],
        [3, 'unknown', 'invalid kind'],
        [6, 'unknown', 'invalid status'],
        [7, 'unknown', 'literalEncoding'],
    ])('rejects invalid field %i without a partial import', (column, value, message) => {
        const invalid = record();
        invalid[2] = 'second';
        invalid[column] = value;
        expect(() => parseLocalizationCsv(rawCsv([record(), invalid]))).toThrow(message);
    });

    it('rejects duplicate identities and mixed locales but distinguishes namespace/ID separators', () => {
        expect(() => parseLocalizationCsv(rawCsv([record(), record('second')]))).toThrow('duplicates');
        const otherLocale = record();
        otherLocale[0] = 'de';
        expect(() => parseLocalizationCsv(rawCsv([record(), otherLocale]))).toThrow('different locale');
        const first = record();
        first[1] = 'intro:branch'; first[2] = 'greeting';
        const second = record();
        second[1] = 'intro'; second[2] = 'branch:greeting';
        expect(parseLocalizationCsv(rawCsv([first, second])).entries).toHaveLength(2);
    });

    it('reviews and applies all valid changes atomically while preserving unrelated translations', () => {
        const input = parseLocalizationCsv(createLocalizationCsv(document()));
        const review = reviewLocalizationCsv(input, 'fr', rows());
        expect(review.changes).toEqual([{ lineId: 'greeting', namespace: 'intro', previousValue: 'Bonjour', value: 'Salut' }]);
        const next = applyLocalizationCsvReview(bundle, review, rows());
        expect(next.namespaces.intro).toEqual({ greeting: 'Salut', untouched: 'Keep' });
        expect(bundle.namespaces.intro).toEqual({ greeting: 'Bonjour', untouched: 'Keep' });
        expect(reviewLocalizationCsv(document('Bonjour'), 'fr', rows()).changes).toEqual([]);
    });

    it('rejects wrong locales, missing identities and changed source/kind before proposing changes', () => {
        expect(() => reviewLocalizationCsv(document(), 'de', rows())).toThrow('Select that locale');
        expect(() => reviewLocalizationCsv(document(), 'fr', [])).toThrow('no longer exists');
        expect(() => reviewLocalizationCsv(document(), 'fr', rows('Bonjour', 'New source'))).toThrow('Source changed');
        expect(() => reviewLocalizationCsv(document(), 'fr', [{ ...rows()[0], kind: 'choice-option' }])).toThrow('Source changed');
        expect(bundle.namespaces.intro.greeting).toBe('Bonjour');
    });

    it('revalidates source and translations on confirmation instead of overwriting changes made during review', () => {
        const review = reviewLocalizationCsv(document(), 'fr', rows());
        expect(() => applyLocalizationCsvReview(bundle, review, rows('Manual draft'))).toThrow('Translations changed');
        expect(() => applyLocalizationCsvReview(bundle, review, rows('Bonjour', 'Edited source'))).toThrow('Source changed');
        expect(() => applyLocalizationCsvReview(bundle, review, [])).toThrow('no longer exists');
        expect(() => applyLocalizationCsvReview({ ...bundle, locale: 'de' }, review, rows())).toThrow('Select that locale');
        expect(bundle.namespaces.intro.greeting).toBe('Bonjour');
    });

    it('preserves literal namespace and line IDs including object property names without modifying prototypes', () => {
        const special = [{ ...rows()[0], lineId: '__proto__', namespace: '__proto__', value: '' }, { ...rows()[0], lineId: 'b:c', namespace: 'a:b', value: '' }];
        const input = createLocalizationRoundTripDocument('fr', special.map(row => ({ ...row, value: 'Literal' })));
        const review = reviewLocalizationCsv(parseLocalizationCsv(createLocalizationCsv(input)), 'fr', special);
        const next = applyLocalizationCsvReview(bundle, review, special);
        expect(Object.hasOwn(next.namespaces, '__proto__')).toBe(true);
        expect(next.namespaces.__proto__.__proto__).toBe('Literal');
        expect(next.namespaces['a:b']['b:c']).toBe('Literal');
        expect(Object.getPrototypeOf(next.namespaces)).toBe(Object.prototype);
        expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    });
});
