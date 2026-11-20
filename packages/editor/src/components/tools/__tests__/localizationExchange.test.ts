import { describe, expect, it } from 'vitest';

import type { LocalizationExchangeEntry } from '../localizationExchange';

import { decodeLocalizationExchangeId, encodeLocalizationExchangeId } from '../localizationExchange';
import { createLocalizationXliff } from '../localizationXliff';

describe('translator exchange identity', () => {
    it('round-trips tuples without conflating colons or inherited keys', () => {
        const identities = [
            { kind: 'dialogue', lineId: '庭', namespace: 'a:b' },
            { kind: 'dialogue', lineId: 'b:庭', namespace: 'a' },
            { kind: 'choice-option', lineId: 'constructor', namespace: '__proto__' },
        ] as const;
        const ids = identities.map(identity => encodeLocalizationExchangeId(identity));
        expect(new Set(ids).size).toBe(3);
        expect(ids.map(id => decodeLocalizationExchangeId(id))).toEqual(identities);
    });

    it('rejects noncanonical and unowned IDs', () => {
        expect(() => decodeLocalizationExchangeId('unit-1')).toThrow(/valid Zerith ID/u);
        expect(() => decodeLocalizationExchangeId('z-ff')).toThrow(/valid Zerith ID/u);
        expect(() => encodeLocalizationExchangeId({ kind: 'dialogue', lineId: ' padded ', namespace: 'scene' })).toThrow(/no surrounding spaces/u);
    });
});

describe('XLIFF 2.0 export', () => {
    const entry = { kind: 'dialogue', lineId: 'greeting', namespace: 'scene', sourceText: ' <a>&\r\n庭 ', speaker: 'A & B' } satisfies LocalizationExchangeEntry;

    it('preserves plain text and makes deliberate empty and untranslated targets distinct', () => {
        const missing = createLocalizationXliff({ entries: [entry], locale: 'pt-BR' });
        expect(missing).toContain('version="2.0" srcLang="und" trgLang="pt-BR" xml:space="preserve"');
        expect(missing).toContain('<source> &lt;a&gt;&amp;&#13;\n庭 </source>');
        expect(missing).toContain('<note category="speaker">A &amp; B</note>');
        expect(missing).not.toContain('<target');
        const intentional = createLocalizationXliff({ entries: [{ ...entry, value: '' }], locale: 'pt-BR' });
        expect(intentional).toContain('<segment state="translated">');
        expect(intentional).toContain('<target></target>');
    });

    it('rejects unsafe language attributes and text XML cannot represent', () => {
        expect(() => createLocalizationXliff({ entries: [entry], locale: 'fr"' })).toThrow(/valid language tag/u);
        expect(() => createLocalizationXliff({ entries: [{ ...entry, value: '\0' }], locale: 'fr' })).toThrow(/XML cannot represent/u);
    });

    it('accepts a private-use language tag', () => {
        expect(createLocalizationXliff({ entries: [entry], locale: 'x-klingon' })).toContain('trgLang="x-klingon"');
    });
});
