import { describe, expect, it } from 'vitest';

import type { LocalizationExchangeDocument, LocalizationExchangeEntry } from '../localizationExchange';

import { encodeLocalizationExchangeId } from '../localizationExchange';
import { createLocalizationPo, parseLocalizationPo } from '../localizationPo';

const greeting: LocalizationExchangeEntry = {
    kind: 'dialogue', lineId: '挨拶:reply', namespace: 'story.intro', sourceText: 'Hello',
};
const context = `msgctxt "${encodeLocalizationExchangeId(greeting)}"`;
const header = createLocalizationPo({ entries: [], locale: 'fr' });

describe('Zerith PO exchange', () => {
    it('exports UTF-8 with contextual dialogue and choices, preserving literals and line endings', () => {
        const document: LocalizationExchangeDocument = {
            entries: [
                { ...greeting, sourceText: `'Hello, "world"!\r\nNext\tline \\ café 👩🏽‍🚀\u2028after\n`, speaker: 'Ari\n"Rin"',
                    value: '=Bonjour\r🇫🇷\n' },
                { ...greeting, kind: 'choice-option', lineId: 'café', sourceText: 'Hello', value: '' },
                { ...greeting, lineId: 'other', sourceText: 'Hello' },
                { ...greeting, lineId: 'empty-source', sourceText: '', value: 'Texte' },
            ],
            locale: 'fr-CA',
        };
        const po = createLocalizationPo(document);
        expect(po).toContain(String.raw`"Language: fr-CA\n"`);
        expect(po).toContain(String.raw`"Content-Type: text/plain; charset=UTF-8\n"`);
        expect(po).toContain(`${context}\nmsgid ""\n"'Hello, \\"world\\"!\\r\\n"`);
        expect(po).toContain('#. Zerith-Empty-Target');
        expect(parseLocalizationPo(`\uFEFF${po.replaceAll('\n', '\r\n')}`)).toEqual(document);
    });

    it('reads gettext comments and continued fields while skipping obsolete and fuzzy targets', () => {
        const choice = { ...greeting, kind: 'choice-option', lineId: 'continue' } as const;
        const id = encodeLocalizationExchangeId(choice);
        const file = [
            header, '#. extracted comment', '#: scenes/intro.json:1', '# A translator comment', '#| msgid "before"',
            '#, no-c-format, fuzzy', '#. Zerith-Empty-Target', context, 'msgid "Hello"', 'msgstr "Maybe"',
            '#~ msgctxt "foreign-id"', '#~ msgid "Deleted text"', '#~ msgid_plural "Deleted texts"',
            '#~ msgstr[0] "Supprimé"', '#~ msgstr[1] "Supprimés"',
            'msgctxt ""', `"${id.slice(0, 10)}"`, `"${id.slice(10)}"`,
            String.raw`msgid "Caf\303"`, String.raw`"\251?"`, 'msgstr ""', '"Noir "', String.raw`"\x26 blanc"`,
        ].join('\n');
        expect(parseLocalizationPo(file)).toEqual({
            entries: [greeting, { ...choice, sourceText: 'Café?', value: 'Noir & blanc' }],
            locale: 'fr',
        });
    });

    it('requires a marker for an intentional empty target and accepts later edits to a marked target', () => {
        const message = `${context}\nmsgid "Hello"\nmsgstr ""`;
        expect(parseLocalizationPo(`${header}\n${message}`).entries).toEqual([greeting]);
        expect(parseLocalizationPo(`${header}\n#. Zerith-Empty-Target\n${message}`).entries)
            .toEqual([{ ...greeting, value: '' }]);
        expect(parseLocalizationPo(`${header}\n#. Zerith-Empty-Target\n${message.replace('msgstr ""', 'msgstr "Salut"')}`).entries)
            .toEqual([{ ...greeting, value: 'Salut' }]);
    });

    it('keeps repeated sources separate by namespace and line ID', () => {
        const document = {
            entries: [{ ...greeting, value: 'Bonjour' }, { ...greeting, namespace: 'story.outro', value: 'Salut' }],
            locale: 'fr',
        };
        expect(parseLocalizationPo(createLocalizationPo(document))).toEqual(document);
    });

    it.each([
        ['', 'UTF-8 Language header'],
        [header.replace('charset=UTF-8', 'charset=Windows-1252'), 'UTF-8 Content-Type'],
        [header.replace('Language: fr', 'Language: '), 'Language header'],
        [header.replace('Language: fr', String.raw`Language: fr\nLanguage: de`), 'Language header'],
        [header.replace('charset=UTF-8', 'charset=UTF-8; charset=Windows-1252'), 'UTF-8 Content-Type'],
        [`${header}\nmsgid "Hello"\nmsgstr "Bonjour"`, 'Zerith msgctxt'],
        [`${header}\nmsgctxt "external"\nmsgid "Hello"\nmsgstr "Bonjour"`, 'valid Zerith ID'],
        [`${header}\n${context}\nmsgid "Hello"`, 'needs both msgid and msgstr'],
        [`${header}\n${context}\nmsgid "Hello"\nmsgid_plural "Hellos"\nmsgstr[0] "Bonjour"`, 'unsupported field'],
        [`${header}\n${context}\nmsgid "Hello"\nmsgstr[0] "Bonjour"`, 'unsupported field'],
        [`${header}\n${context}\nmsgid "Hello"\nmsgstr "A"\nmsgstr "B"`, 'expected one msgstr'],
        [`${header}\n${context}\nmsgid "Hello"\nmsgstr "Unclosed`, 'expected a quoted string'],
        [`${header}\n${context}\nmsgid "Hello"\nmsgstr "Unknown\\u1234"`, 'invalid escape'],
        [`${header}\n${context}\nmsgid "Hello"\nmsgstr "Byte \\303"`, 'not UTF-8'],
        [`${header}\n${context}\nmsgid "Hello"\nmsgstr "NUL \\000"`, 'NUL'],
        [`${header}\n${context}\nmsgid "Hello"\nmsgstr "Bonjour"\n#, fuzzy\n${context}\nmsgid "Different source"\nmsgstr "Salut"`,
            'duplicate Zerith ID'],
    ])('rejects malformed or unsupported PO %#', (input, reason) => {
        expect(() => parseLocalizationPo(input)).toThrow(reason);
    });

    it('surfaces an export error for NUL before gettext can truncate the source', () => {
        expect(() => createLocalizationPo({ entries: [{ ...greeting, sourceText: 'a\0b' }], locale: 'fr' })).toThrow('NUL');
    });
});
