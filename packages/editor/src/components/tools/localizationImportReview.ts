import type { LocaleBundle } from '@zeffuro/zerith-core';

import type { LocalizationPanelRow } from './localizationPanelModel';

import { localizationEntryKey, ownLocalizationText } from '../../services/localizationRecords';
import { updateLocaleBundleEntries } from './localizationPanelModel';
import { localizationStoredSourceHash, sourceHash } from './localizationReview';

export type LocalizationImportEntry = { kind?: 'choice-option' | 'dialogue' | 'unused'; lineId: string; namespace: string; sourceText?: string; value: string };
export type LocalizationImportReview = {
    changes: { lineId: string; namespace: string; previousValue: string; value: string }[];
    entries: LocalizationImportEntry[];
    fingerprint: string;
    locale: string;
    untracked: number;
};

export function applyLocalizationImportReview(bundle: LocaleBundle, review: LocalizationImportReview, rows: readonly LocalizationPanelRow[], strictSource = false): LocaleBundle {
    if (bundle.locale !== review.locale) throw new Error(`Translator file is for ${review.locale}. Select that locale before importing.`);
    const selected = new Set(review.entries.map(entry => localizationEntryKey(entry.namespace, entry.lineId)));
    const stale = rows.some(row => selected.has(localizationEntryKey(row.namespace, row.lineId)) && !matchesBundle(row, bundle));
    if (stale) throw new Error('Translations changed while reviewing this file. Import it again.');
    const current = reviewLocalizationImport(review.entries, bundle.locale, rows, strictSource);
    if (current.fingerprint !== review.fingerprint) throw new Error('Translations changed, or source/review markers changed while reviewing this file. Import it again.');
    return updateLocaleBundleEntries(bundle, Object.fromEntries(review.entries.map(entry => [localizationEntryKey(entry.namespace, entry.lineId), entry.value])));
}

export function reviewLocalizationImport(entries: LocalizationImportEntry[], locale: string, rows: readonly LocalizationPanelRow[], strictSource: boolean): LocalizationImportReview {
    const current = new Map(rows.map(row => [localizationEntryKey(row.namespace, row.lineId), row]));
    const seen = new Set<string>();
    const baseline: unknown[] = [];
    const changes: LocalizationImportReview['changes'] = [];
    let untracked = 0;
    for (const entry of entries) {
        const key = localizationEntryKey(entry.namespace, entry.lineId);
        if (!entry.namespace.trim() || !entry.lineId.trim() || entry.namespace !== entry.namespace.trim() || entry.lineId !== entry.lineId.trim()) throw new Error('Translator entry IDs must be nonempty and have no surrounding spaces.');
        if (seen.has(key)) throw new Error(`Duplicate translator entry ${entry.namespace}:${entry.lineId}.`);
        seen.add(key);
        const row = current.get(key);
        if (row?.reviewStatus === 'conflict') throw new Error(`Conflicting source ID ${entry.namespace}:${entry.lineId}. Resolve the source conflict before importing.`);
        if ((entry.kind === undefined) !== (entry.sourceText === undefined)) throw new TypeError('Translator source context needs both kind and sourceText, or neither for an untracked legacy entry.');
        const hasSource = entry.kind !== undefined && entry.sourceText !== undefined;
        if (strictSource && !row) throw new Error(`Translator entry ${entry.namespace}:${entry.lineId} no longer exists. Export a fresh file before importing.`);
        if (hasSource && (!row || row.sourceText !== entry.sourceText || row.kind !== entry.kind)) throw new Error(`Source changed for ${entry.namespace}:${entry.lineId}. Export a fresh file before importing.`);
        if (!hasSource) untracked++;
        baseline.push([key, row ? sourceHash(row) : undefined, row?.reviewHash, row?.value, row?.hasTranslation]);
        if (row?.value !== entry.value || row.hasTranslation === false) changes.push({ lineId: entry.lineId, namespace: entry.namespace, previousValue: row?.value ?? '', value: entry.value });
    }
    return { changes, entries, fingerprint: JSON.stringify(baseline), locale, untracked };
}

export function reviewLocalizationJson(value: unknown, locale: string, rows: readonly LocalizationPanelRow[]): LocalizationImportReview {
    if (!isRecord(value) || !Array.isArray(value.entries)) throw new TypeError('Translator file must contain an entries array.');
    if (typeof value.locale === 'string' && value.locale && value.locale !== locale) throw new Error(`Translator file is for ${value.locale}. Select that locale before importing.`);
    const entries = value.entries.map((entry): LocalizationImportEntry => {
        if (!isRecord(entry) || typeof entry.namespace !== 'string' || typeof entry.lineId !== 'string' || typeof entry.value !== 'string') throw new TypeError('Translator entry needs namespace, lineId and a string value.');
        const hasKind = Object.hasOwn(entry, 'kind');
        const hasText = Object.hasOwn(entry, 'sourceText');
        if (hasKind && !['choice-option', 'dialogue', 'unused'].includes(String(entry.kind)) || hasText && typeof entry.sourceText !== 'string') throw new TypeError('Translator entry has invalid source context.');
        return { kind: hasKind ? entry.kind as LocalizationImportEntry['kind'] : undefined, lineId: entry.lineId, namespace: entry.namespace,
            sourceText: hasText ? entry.sourceText as string : undefined, value: entry.value };
    });
    return reviewLocalizationImport(entries, locale, rows, false);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchesBundle(row: LocalizationPanelRow, bundle: LocaleBundle): boolean {
    const target = ownLocalizationText(bundle, row.namespace, row.lineId);
    return row.value === (target ?? '') && row.reviewHash === localizationStoredSourceHash(bundle, row.namespace, row.lineId)
        && (row.hasTranslation === undefined || row.hasTranslation === (target !== undefined));
}
