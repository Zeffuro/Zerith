import type { LocaleBundle } from '@zeffuro/zerith-core/types';

import { describe, expect, it, vi } from 'vitest';

import { buildLocalizationPanelRows } from '../localizationPanelModel';
import { createPseudoLocaleBundle, pseudoLocaleLimits, pseudoLocaleSourceSignature, pseudoLocalizeText } from '../pseudoLocalization';
import { pseudoTextLimits, tokenizePseudoText } from '../pseudoLocalizationTokens';

const row = (text: string, id = 'line') => ({ hasTranslation: false, issueSeverity: 'error' as const, kind: 'dialogue' as const, lineId: id, locations: [], namespace: 'scene.intro', sourceText: text, status: 'missing' as const, value: '' });
const protectedParts = (text: string) => tokenizePseudoText(text).filter(token => token.kind === 'protected').map(token => token.text);

describe('visible-only pseudo-localization', () => {
    it('preserves variable/control/Zerith formatting tokens exactly while changing only their visible content', () => {
        const source = `{name} Hello {wait:250}{speed:12}{p} {color:red}Red{/color} {color='blue'}Blue{/color} {u color="green"}Under{/u} {u}Line{/u} {size:32}Big{/size} {future:opaque text}`;
        const output = pseudoLocalizeText(source);
        expect(protectedParts(output)).toEqual(protectedParts(source));
        expect(output).not.toContain('Hello');
        expect(output).toContain('{future:opaque text}');
        expect(output).toContain('~');
    });

    it('retains quoted HTML attrs, entities, comments, and raw script/style content byte-for-byte', () => {
        const source = `<span title="A > B &amp; {name}" data-test='Hello'>Visible &amp; &#123; &#x1F600; &nbsp</span><!-- invisible > text {x} --><script>İ const value = "<tag>"; {x}</script><STYLE>.x { color: red; }</STYLE>End`;
        const output = pseudoLocalizeText(source);
        expect(protectedParts(output)).toEqual(protectedParts(source));
        expect(output).toContain('<script>İ const value = "<tag>"; {x}</script>');
        expect(output).not.toContain('Visible'); expect(output).not.toContain('End');
        expect(output).toContain('title="A > B &amp; {name}"');
    });

    it('preserves Unicode grapheme clusters, emoji families, flags, skin tones, combining marks and CRLF', () => {
        const immutable = 'é e\u0301 👩‍👩‍👦 🇳🇱 👍🏽 🏳️‍🌈 İ 中文 123 \uD800 \uDC00';
        expect(pseudoLocalizeText(immutable)).toBe(immutable);
        const output = pseudoLocalizeText(`Hello\r\n${immutable}\r\nWorld`);
        expect(output).toContain(`\r\n${immutable}\r\n`);
        expect([...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(output)].some(part => part.segment === '👩‍👩‍👦')).toBe(true);
    });

    it('keeps escaped/nested/future placeholders and malformed ambiguous tails intact', () => {
        const source = String.raw`Hi {future:{nested:"A } B"},path:"a\b"} Text <span title="unterminated > text`;
        const output = pseudoLocalizeText(source);
        expect(protectedParts(output)).toEqual(protectedParts(source));
        expect(output).toContain('<span title="unterminated > text');
        expect(pseudoLocalizeText('Hello {unclosed text')).toContain('{unclosed text');
        expect(pseudoLocalizeText('Hello <!-- no end')).toContain('<!-- no end');
        expect(pseudoLocalizeText('Hello <script>no close')).toContain('<script>no close');
    });

    it('adds the explicit percentage to visible ASCII-letter graphemes only, capped per entry, and keeps empty/control-only text unchanged', () => {
        expect(pseudoLocalizeText('abcdefghij', 0)).toHaveLength(10);
        expect(pseudoLocalizeText('abcdefghij', 30)).toHaveLength(13);
        expect(pseudoLocalizeText('a'.repeat(1024), 100).match(/~/gu)).toHaveLength(pseudoLocaleLimits.maxAddedGraphemes);
        expect(pseudoLocalizeText('{variable}{wait:200}<b></b>&amp;', 100)).toBe('{variable}{wait:200}<b></b>&amp;');
        expect(pseudoLocalizeText('')).toBe('');
    });

    it.each([-1, 101, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses invalid expansion %s', value => {
        expect(() => pseudoLocalizeText('Text', value)).toThrow(/integer from 0 to 100/);
    });

    it('refuses absent grapheme support, excessive input/output, dense tokens and nesting without returning truncated text', () => {
        vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
        try { expect(() => pseudoLocalizeText('Hello')).toThrow(/grapheme segmentation/); }
        finally { vi.unstubAllGlobals(); }
        expect(() => pseudoLocalizeText('x'.repeat(pseudoTextLimits.maxInputUnits + 1))).toThrow(/UTF-16 units/);
        expect(() => pseudoLocalizeText('x'.repeat(pseudoTextLimits.maxInputUnits))).toThrow(/output exceeds/);
        expect(() => pseudoLocalizeText('{p}'.repeat(pseudoTextLimits.maxTokens + 1))).toThrow(/token work/);
        expect(() => pseudoLocalizeText('{'.repeat(33) + 'x' + '}'.repeat(33))).toThrow(/nesting/);
    });
});

describe('new pseudo locale catalogs', () => {
    it('uses known scene+macro grammar, preserves IDs/AST/review hashes, and creates no implicit human-review metadata', () => {
        const input = { macroNamespaces: { greet: 'shared' },
            macros: { greet: [{ lineId: 'line', text: 'Macro', type: 'dialogue' }] }, sceneNamespaces: { intro: 'custom' }, scenePaths: {}, scenes: { intro: [{ lineId: 'line', speaker: 'Ari', tags: ['warm'], text: 'Hello {name}', type: 'dialogue' }, { options: [{ commands: [{ onTrue: [{ lineId: 'nested', text: '', type: 'dialogue' }], type: 'if' }], label: 'Go', labelId: 'go' }], type: 'choice' }, { commands: [{ lineId: 'opaque', text: 'Opaque', type: 'dialogue' }], type: 'plugin' }] } };
        const existing: LocaleBundle = { locale: 'fr', namespaces: { custom: { line: 'Bonjour', unused: 'Keep' } }, sourceHashes: { custom: { line: 'future:keep' } } };
        const baseline = JSON.stringify({ existing, input });
        const rows = buildLocalizationPanelRows(input, existing);
        const result = createPseudoLocaleBundle('qps-ploc', rows);
        expect(result.locale).toBe('qps-ploc');
        expect(Object.keys(result.namespaces.custom)).toEqual(['go', 'line', 'nested']);
        expect(result.namespaces.custom.nested).toBe('');
        expect(result.namespaces.shared.line).not.toBe('Macro');
        expect(result.namespaces.custom.line).toContain('{name}');
        expect(Object.hasOwn(result, 'sourceHashes')).toBe(false);
        expect(JSON.stringify({ existing, input })).toBe(baseline);
    });

    it('refuses source collisions but shares identical kind/text across speakers and preserves own special-key namespaces/IDs', () => {
        const conflict = buildLocalizationPanelRows({ sceneNamespaces: {}, scenePaths: {}, scenes: { intro: [{ lineId: 'same', text: 'A', type: 'dialogue' }, { lineId: 'same', text: 'B', type: 'dialogue' }] } });
        expect(() => createPseudoLocaleBundle('qps', conflict)).toThrow(/Conflicting/);
        expect(() => createPseudoLocaleBundle('qps', [row('A'), row('B')])).toThrow(/Conflicting/);
        const shared = buildLocalizationPanelRows({ sceneNamespaces: { intro: '__proto__' }, scenePaths: {}, scenes: { intro: [{ lineId: 'constructor', speaker: 'Ari', text: 'Same', type: 'dialogue' }, { lineId: 'constructor', speaker: 'Bea', text: 'Same', type: 'dialogue' }] } });
        const result = createPseudoLocaleBundle('__source__', shared);
        expect(Object.hasOwn(result.namespaces, '__proto__')).toBe(true);
        expect(Object.hasOwn(result.namespaces.__proto__, 'constructor')).toBe(true);
        expect(Object.getPrototypeOf(result.namespaces)).toBe(Object.prototype);
    });

    it('bounds catalog work/size and makes exact source snapshots independent of row order and translator target edits', () => {
        expect(() => createPseudoLocaleBundle('qps', Array.from({ length: pseudoLocaleLimits.maxCatalogEntries + 1 }, (_, index) => row('Text', String(index))))).toThrow(/10,000/);
        expect(() => createPseudoLocaleBundle('qps', [row('x'.repeat(pseudoLocaleLimits.maxCatalogUnits + 1))])).toThrow(/source exceeds/);
        const rows = [row('One', 'first'), row('Two', 'second')];
        expect(pseudoLocaleSourceSignature(rows)).toBe(pseudoLocaleSourceSignature(rows.toReversed().map(item => ({ ...item, reviewHash: 'future:keep', value: 'Translation' }))));
        expect(pseudoLocaleSourceSignature(rows)).not.toBe(pseudoLocaleSourceSignature([row('Changed', 'first'), rows[1]]));
        expect(() => createPseudoLocaleBundle(' qps ', rows)).toThrow(/locale ID/);
        const longText = 'x'.repeat(59_450);
        expect(() => createPseudoLocaleBundle('qps', Array.from({ length: 35 }, (_, index) => row(longText, String(index))))).toThrow(/catalog exceeds 2 Mi/);
    });
});
