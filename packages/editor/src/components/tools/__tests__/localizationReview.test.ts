import type { LocaleBundle, Script } from '@zeffuro/zerith-core';

import { parseSceneSource } from '@zeffuro/zerith-core/source';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { localizationEntryKey } from '../../../services/localizationRecords';
import { applyLocalizationCsvReview, createLocalizationCsv, parseLocalizationCsv, reviewLocalizationCsv } from '../localizationCsv';
import { LocalizationEntryRow } from '../LocalizationEntryRow';
import { applyLocalizationImportReview, reviewLocalizationJson } from '../localizationImportReview';
import { buildLocalizationPanelRows, createLocaleBundleFromRows, createLocalizationPanelSummary, createLocalizationRoundTripDocument, createMissingLocaleEntryDrafts, filterLocalizationPanelRows, pruneUnusedLocaleBundleEntries, updateLocaleBundleEntries } from '../localizationPanelModel';
import { markLocalizationRowsReviewed } from '../localizationReview';
import { localizationSourceHash, localizationTextLength, recognizedLocalizationSourceHash } from '../localizationSourceHash';

const dialogue = (text: string, speaker = 'Ari', lineId = 'line') => ({ lineId, speaker, text, type: 'dialogue' });
const input = (commands: Script = [dialogue('Hello')]) => ({ sceneNamespaces: { intro: 'shared' }, scenePaths: { intro: '/Game/intro.json' }, scenes: { intro: commands } });
const bundle = (): LocaleBundle => ({ locale: 'fr', namespaces: { shared: { line: 'Bonjour' } } });

function reviewed() {
    const value = bundle();
    const rows = buildLocalizationPanelRows(input(), value);
    return markLocalizationRowsReviewed(value, rows, rows);
}

describe('versioned exact source hashes', () => {
    it.each(['', 'abc', 'a'.repeat(43), 'a'.repeat(44), 'a'.repeat(1000), 'é', 'e\u0301', '😀👩‍👩‍👦', '\uD800', '\uDC00', 'x\r\n"\\$'])('matches WebCrypto SHA256 over canonical JSON bytes: %j', async text => {
        for (const kind of ['dialogue', 'choice-option'] as const) {
            const bytes = new TextEncoder().encode(JSON.stringify([kind, text]));
            const digest = await crypto.subtle.digest('SHA-256', bytes);
            const expected = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
            expect(localizationSourceHash(kind, text)).toBe(`sha256-v1:${expected}`);
        }
    });


    it('hashes decoded writer and JSON source equally and ignores comments, positions, IDs and speaker changes', () => {
        const writer = parseSceneSource('scene intro\r\n# Comment\r\nari: "Hello" [lineId="line"]\r\n', { path: 'intro.zerith' });
        expect(writer.success).toBe(true);
        if (!writer.success) throw new Error('Expected writer source');
        const json = parseSceneSource(JSON.stringify([{ id: 'different', lineId: 'line', speaker: 'Bea', text: 'Hello', type: 'dialogue' }]), { path: 'intro.json' });
        expect(json.success).toBe(true);
        if (!json.success) throw new Error('Expected JSON source');
        const sourceRows = buildLocalizationPanelRows(input(writer.scene.commands));
        expect(sourceRows[0].sourceHash).toBe(buildLocalizationPanelRows(input(json.scene.commands))[0].sourceHash);
    });

    it('does not normalize Unicode, kind or line endings and recognizes only the supported marker', () => {
        expect(localizationSourceHash('dialogue', 'é')).not.toBe(localizationSourceHash('dialogue', 'e\u0301'));
        expect(localizationSourceHash('dialogue', 'x')).not.toBe(localizationSourceHash('choice-option', 'x'));
        expect(localizationSourceHash('dialogue', 'x\r\n')).not.toBe(localizationSourceHash('dialogue', 'x\n'));
        expect(recognizedLocalizationSourceHash(localizationSourceHash('dialogue', 'x'))).toBe(true);
        expect(recognizedLocalizationSourceHash('sha256-v2:' + 'a'.repeat(64))).toBe(false);
    });

    it('counts grapheme clusters and explicitly names the code-point fallback', () => {
        expect(localizationTextLength('e\u0301👩‍👩‍👦\r\n')).toEqual({ count: 3, unit: 'graphemes' });
        vi.stubGlobal('Intl', { ...Intl, Segmenter: undefined });
        try { expect(localizationTextLength('e\u0301😀')).toEqual({ count: 3, unit: 'code points' }); }
        finally { vi.unstubAllGlobals(); }
    });
});

describe('source catalog and review state', () => {
    it('shares identical kind/text across speakers and scenes/macros, aggregating tags, context and paths', () => {
        const source = input([dialogue('Before', '', 'before'), { ...dialogue('Hello'), tags: ['warm'] }, { ...dialogue('Hello', 'Bea'), tags: ['quiet'] }, dialogue('After', '', 'after')]);
        const snapshots = structuredClone(source);
        const rows = buildLocalizationPanelRows({ ...source, macroNamespaces: { greet: 'shared' }, macros: { greet: [dialogue('Hello', 'Cy')] } }, bundle());
        const row = rows.find(row => row.lineId === 'line')!;
        expect(row.reviewStatus).toBe('untracked');
        expect(row.sources).toHaveLength(1);
        expect(row.speakers).toEqual(['Ari', 'Bea', 'Cy']);
        expect(row.tags).toEqual(['quiet', 'warm']);
        expect(row.units).toEqual(['macro greet', 'scene intro']);
        expect(row.sources?.[0].occurrences).toHaveLength(3);
        expect(row.sources?.[0].occurrences.find(occurrence => occurrence.path[0] === 1)).toMatchObject({ after: 'Hello', before: 'Before', sourcePath: '/Game/intro.json' });
        expect(source).toEqual(snapshots);
        expect(filterLocalizationPanelRows(rows, { query: 'Cy' }).map(row => row.lineId)).toEqual(['line']);
    });

    it('groups different text/kind deterministically and refuses conflict actions without losing variants', () => {
        const commands: Script = [dialogue('Zulu'), dialogue('Alpha'), { options: [{ label: 'Alpha', labelId: 'line' }], type: 'choice' }];
        const rows = buildLocalizationPanelRows(input(commands), bundle());
        const reversed = buildLocalizationPanelRows(input(commands.toReversed()), bundle());
        expect(rows[0].sources?.map(source => [source.kind, source.text])).toEqual(reversed[0].sources?.map(source => [source.kind, source.text]));
        expect(rows[0].reviewStatus).toBe('conflict');
        expect(rows[0].sources).toHaveLength(3);
        expect(createLocalizationPanelSummary(rows)).toMatchObject({ conflicts: 1, filled: 0, reviewed: 0, sourceEntries: 1 });
        expect(createMissingLocaleEntryDrafts(rows)).toEqual({});
        expect(() => createLocaleBundleFromRows('fr', rows)).toThrow(/Conflicting/);
        expect(() => createLocalizationRoundTripDocument('fr', rows)).toThrow(/Conflicting/);
        expect(() => markLocalizationRowsReviewed(bundle(), rows, rows)).toThrow(/changed/);
        expect(() => reviewLocalizationJson({ entries: [{ lineId: 'line', namespace: 'shared', value: 'x' }] }, 'fr', rows)).toThrow(/Conflicting/);
    });

    it('walks only known grammar, retaining option indices, branches, macro defaults and own special names', () => {
        const commands: Script = [{ commands: [dialogue('Opaque', '', 'opaque')], type: 'plugin' }, { onFalse: [{ body: [dialogue('Loop', '', 'loop')], type: 'while' }], onTrue: [dialogue('Yes', '', 'yes')], type: 'if' }, { options: [{ commands: [{ commands: [dialogue('Body', '', 'body')], type: 'block' }], label: 'Go', labelId: 'go' }], type: 'choice' }];
        const rows = buildLocalizationPanelRows({ macros: Object.fromEntries([['__proto__', [dialogue('Macro')]]]), sceneNamespaces: {}, scenePaths: {}, scenes: Object.fromEntries([['constructor', commands]]) });
        expect(rows.map(row => row.lineId)).not.toContain('opaque');
        expect(rows.find(row => row.lineId === 'loop')?.locations[0].path).toEqual([1, 'onFalse', 0, 'body', 0]);
        expect(rows.find(row => row.lineId === 'go')?.sources?.[0].occurrences[0]).toMatchObject({ optionIndex: 0, path: [2] });
        expect(rows.find(row => row.lineId === 'line')?.namespace).toBe('macro.__proto__');
        expect(rows.find(row => row.lineId === 'body')?.namespace).toBe('scene.constructor');
    });

    it('treats old and unknown markers as untracked without migration, and tracks source staleness separately from translation status', () => {
        const original = bundle();
        const before = structuredClone(original);
        expect(buildLocalizationPanelRows(input(), original)[0].reviewStatus).toBe('untracked');
        expect(original).toEqual(before);
        const marked = reviewed();
        expect(buildLocalizationPanelRows(input(), marked)[0]).toMatchObject({ reviewStatus: 'reviewed', status: 'translated' });
        const stale = buildLocalizationPanelRows(input([dialogue('New text')]), marked);
        expect(stale[0]).toMatchObject({ reviewStatus: 'needs-review', status: 'translated' });
        expect(createLocalizationPanelSummary(stale)).toMatchObject({ completionPercent: 100, filled: 1, needsReview: 1, reviewed: 0 });
        marked.sourceHashes!.shared.line = 'future:keep';
        expect(buildLocalizationPanelRows(input(), marked)[0].reviewStatus).toBe('untracked');
        expect(marked.sourceHashes!.shared.line).toBe('future:keep');
    });

    it('clears only changed target markers; explicit source review rejects stale targets, source and missing translations', () => {
        const marked = reviewed();
        marked.sourceHashes!.shared.other = 'future:keep';
        expect(updateLocaleBundleEntries(marked, { [localizationEntryKey('shared', 'line')]: 'Bonjour' }).sourceHashes).toEqual(marked.sourceHashes);
        expect(updateLocaleBundleEntries(marked, { [localizationEntryKey('shared', 'other')]: 'new' }).sourceHashes?.shared.line).toBe(marked.sourceHashes!.shared.line);
        expect(updateLocaleBundleEntries(marked, { [localizationEntryKey('shared', 'line')]: 'Salut' }).sourceHashes).toEqual({ shared: { other: 'future:keep' } });
        const rows = buildLocalizationPanelRows(input(), marked);
        expect(() => markLocalizationRowsReviewed(marked, rows, buildLocalizationPanelRows(input([dialogue('New')]), marked))).toThrow(/changed/);
        expect(() => markLocalizationRowsReviewed({ ...marked, namespaces: { shared: { line: 'New' } } }, rows, rows)).toThrow(/changed/);
        const missing = buildLocalizationPanelRows(input(), { locale: 'fr', namespaces: {} });
        expect(() => markLocalizationRowsReviewed({ locale: 'fr', namespaces: {} }, missing, missing)).toThrow(/changed/);
        const unused = buildLocalizationPanelRows({ ...input(), scenes: {} }, marked);
        expect(pruneUnusedLocaleBundleEntries(marked, unused).sourceHashes).toEqual({ shared: { other: 'future:keep' } });
    });
});

describe('staged translator imports and workspace display', () => {
    it.each(['JSON', 'CSV'] as const)('preserves metadata and requires fresh source, target and marker snapshots for %s confirmation', format => {
        const marked = { ...reviewed(), notes: { opaque: 'keep' } };
        const rows = buildLocalizationPanelRows(input(), marked);
        const document = createLocalizationRoundTripDocument('fr', rows);
        document.entries[0].value = 'Salut';
        const review = format === 'CSV' ? reviewLocalizationCsv(parseLocalizationCsv(createLocalizationCsv(document)), 'fr', rows) : reviewLocalizationJson(document, 'fr', rows);
        const apply = (value: LocaleBundle, current = buildLocalizationPanelRows(input(), value)) => format === 'CSV'
            ? applyLocalizationCsvReview(value, review as ReturnType<typeof reviewLocalizationCsv>, current)
            : applyLocalizationImportReview(value, review as ReturnType<typeof reviewLocalizationJson>, current);
        expect(apply(marked)).toMatchObject({ namespaces: { shared: { line: 'Salut' } }, notes: { opaque: 'keep' }, sourceHashes: { shared: {} } });
        expect(() => apply(marked, buildLocalizationPanelRows(input([dialogue('New')]), marked))).toThrow(/Source changed/);
        expect(() => apply({ ...marked, namespaces: { shared: { line: 'Manual' } } })).toThrow(/changed while reviewing/);
        expect(() => apply({ ...marked, sourceHashes: { shared: { line: 'future:new' } } })).toThrow(/changed while reviewing/);
        expect(marked.sourceHashes!.shared.line).toBe(rows[0].sourceHash);
    });

    it('keeps legacy context-free JSON imports explicit and untracked with independent special-key tuples', () => {
        const document = { entries: [{ lineId: 'constructor', namespace: '__proto__', value: 'One' }, { lineId: 'c', namespace: 'a:b', value: 'Two' }, { lineId: 'b:c', namespace: 'a', value: 'Three' }] };
        const review = reviewLocalizationJson(document, 'fr', []);
        expect(review.untracked).toBe(3);
        const next = applyLocalizationImportReview({ locale: 'fr', namespaces: {} }, review, []);
        expect(Object.hasOwn(next.namespaces, '__proto__')).toBe(true);
        expect(next.namespaces.__proto__.constructor).toBe('One');
        expect(next.namespaces['a:b'].c).toBe('Two');
        expect(next.namespaces.a['b:c']).toBe('Three');
        expect(next.sourceHashes).toBeUndefined();
        expect(() => reviewLocalizationJson({ entries: [...document.entries, document.entries[0]] }, 'fr', [])).toThrow(/Duplicate/);
    });

    it('renders every conflict source plus metadata and disables target edits and review', () => {
        const rows = buildLocalizationPanelRows(input([{ ...dialogue('First'), tags: ['warm'] }, dialogue('Second', 'Bea')]), bundle());
        const element = LocalizationEntryRow({ busy: false, dirty: false, draftValue: 'Bonjour', locale: 'fr', onChange: vi.fn(), onOpen: vi.fn(), onReview: vi.fn(), ready: true, row: rows[0], sourceReady: true, uiScale: 1 });
        const html = renderToStaticMarkup(element);
        expect(html).toContain('First'); expect(html).toContain('Second');
        expect(html).toContain('Speakers: Ari, Bea'); expect(html).toContain('Tags: warm');
        expect(html).toContain('Conflicting source texts'); expect(html).toContain('graphemes');
        expect(html).toMatch(/<textarea[^>]*disabled/);
        expect(html).toMatch(/<button[^>]*disabled[^>]*>Mark Reviewed/);
        const shared = buildLocalizationPanelRows(input([dialogue('Hello'), dialogue('Hello', 'Bea')]), bundle());
        expect(renderToStaticMarkup(createElement(LocalizationEntryRow, { busy: false, dirty: false, draftValue: 'Bonjour', locale: 'fr', onChange: vi.fn(), onOpen: vi.fn(), onReview: vi.fn(), ready: true, row: shared[0], sourceReady: true, uiScale: 1 }))).not.toContain('Conflicting source texts');
    });
});


it('preserves intentional own empty targets through review, fill, JSON and CSV instead of falling back or overwriting', () => {
    const empty: LocaleBundle = { locale: 'fr', namespaces: { shared: { line: '' } } };
    const rows = buildLocalizationPanelRows(input(), empty);
    expect(rows[0]).toMatchObject({ hasTranslation: true, issueSeverity: 'none', status: 'missing', value: '' });
    expect(filterLocalizationPanelRows(rows, { status: 'missing' })).toEqual([]);
    expect(createMissingLocaleEntryDrafts(rows)).toEqual({});
    expect(createLocalizationPanelSummary(rows)).toMatchObject({ completionPercent: 100, empty: 1, filled: 1, missing: 0 });
    const marked = markLocalizationRowsReviewed(empty, rows, rows);
    const current = buildLocalizationPanelRows(input(), marked);
    expect(current[0].reviewStatus).toBe('reviewed');
    expect(createLocalizationPanelSummary(current).reviewed).toBe(1);
    const document = createLocalizationRoundTripDocument('fr', current);
    expect(document.entries[0]).toMatchObject({ status: 'missing', value: '' });
    expect(applyLocalizationImportReview(marked, reviewLocalizationJson(document, 'fr', current), current)).toEqual(marked);
    const csv = reviewLocalizationCsv(parseLocalizationCsv(createLocalizationCsv(document)), 'fr', current);
    expect(applyLocalizationCsvReview(marked, csv, current)).toEqual(marked);
    const imported = { ...document, entries: [{ ...document.entries[0], value: '' }] };
    const before = bundle();
    const beforeRows = buildLocalizationPanelRows(input(), before);
    const value = applyLocalizationImportReview(before, reviewLocalizationJson(imported, 'fr', beforeRows), beforeRows);
    expect(Object.hasOwn(value.namespaces.shared, 'line')).toBe(true);
    expect(value.namespaces.shared.line).toBe('');
    const html = renderToStaticMarkup(LocalizationEntryRow({ busy: false, dirty: false, draftValue: '', locale: 'fr', onChange: vi.fn(), onOpen: vi.fn(), onReview: vi.fn(), ready: true, row: current[0], sourceReady: true, uiScale: 1 }));
    expect(html).toContain('Empty translation');
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Mark Reviewed/);
});


it('retains unused review metadata on unchanged import and detects absent-to-empty target changes during review', () => {
    const value: LocaleBundle = { locale: 'fr', namespaces: { shared: { unused: '' } }, sourceHashes: { shared: { unused: 'future:keep' } } };
    const rows = buildLocalizationPanelRows(input(), value);
    const unused = rows.filter(row => row.status === 'unused');
    const document = createLocalizationRoundTripDocument('fr', unused);
    const review = reviewLocalizationJson(document, 'fr', rows);
    expect(applyLocalizationImportReview(value, review, rows)).toEqual(value);
    const missing = rows.filter(row => row.lineId === 'line');
    const staged = reviewLocalizationJson({ entries: [{ lineId: 'line', namespace: 'shared', value: 'New' }] }, 'fr', missing);
    const changed = updateLocaleBundleEntries(value, { [localizationEntryKey('shared', 'line')]: '' });
    expect(() => applyLocalizationImportReview(changed, staged, buildLocalizationPanelRows(input(), changed))).toThrow(/changed while reviewing/);
});


it.each([{ kind: 'dialogue' }, { sourceText: 'Old source' }])('refuses partial JSON source context instead of silently discarding it: %j', partial => {
    expect(() => reviewLocalizationJson({ entries: [{ lineId: 'line', namespace: 'shared', value: 'New', ...partial }] }, 'fr', buildLocalizationPanelRows(input(), bundle()))).toThrow(/both kind and sourceText/);
});
