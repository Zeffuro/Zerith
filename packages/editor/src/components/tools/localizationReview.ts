import type { LocaleBundle } from '@zeffuro/zerith-core';

import type { LocalizationPanelRow, LocalizationReviewStatus } from './localizationPanelModel';

import { localizationEntryKey, ownLocalizationText, ownLocalizationValue, setOwnLocalizationValue } from '../../services/localizationRecords';
import { localizationSourceHash, recognizedLocalizationSourceHash } from './localizationSourceHash';

export function canReviewLocalizationRow(row: LocalizationPanelRow): boolean {
    return row.status !== 'unused' && (row.hasTranslation ?? row.status !== 'missing') && row.reviewStatus !== 'conflict' && (row.sources?.length ?? 1) === 1;
}

export function clearLocalizationSourceHashes(bundle: LocaleBundle, keys: Iterable<string>): LocaleBundle {
    if (!bundle.sourceHashes) return bundle;
    const sourceHashes = Object.fromEntries(Object.entries(bundle.sourceHashes).map(([namespace, entries]) => [namespace, { ...entries }]));
    const remove = new Set(keys);
    for (const [namespace, entries] of Object.entries(sourceHashes)) {
        for (const lineId of Object.keys(entries)) if (remove.has(localizationEntryKey(namespace, lineId))) delete entries[lineId];
    }
    return { ...bundle, sourceHashes };
}

export function localizationReviewStatus(bundle: LocaleBundle | undefined, namespace: string, lineId: string, hash?: string, conflict = false): LocalizationReviewStatus {
    if (conflict) return 'conflict';
    if (!hash) return 'unused';
    const saved = localizationStoredSourceHash(bundle, namespace, lineId);
    return recognizedLocalizationSourceHash(saved) ? (saved === hash ? 'reviewed' : 'needs-review') : 'untracked';
}

export function localizationStoredSourceHash(bundle: LocaleBundle | undefined, namespace: string, lineId: string): string | undefined {
    return ownLocalizationValue(ownLocalizationValue(bundle?.sourceHashes, namespace), lineId);
}

export function markLocalizationRowsReviewed(bundle: LocaleBundle, requested: readonly LocalizationPanelRow[], current: readonly LocalizationPanelRow[]): LocaleBundle {
    const rows = new Map(current.map(row => [localizationEntryKey(row.namespace, row.lineId), row]));
    for (const row of requested) {
        const fresh = rows.get(localizationEntryKey(row.namespace, row.lineId));
        if (!fresh || !canReviewLocalizationRow(row) || !canReviewLocalizationRow(fresh) || sourceHash(row) !== sourceHash(fresh)
            || row.value !== ownLocalizationText(bundle, row.namespace, row.lineId)) throw new Error('Source or translation changed. Review the current row before marking it reviewed.');
    }
    const sourceHashes = Object.fromEntries(Object.entries(bundle.sourceHashes ?? {}).map(([namespace, entries]) => [namespace, { ...entries }]));
    for (const row of requested) {
        const entries = ownLocalizationValue(sourceHashes, row.namespace) ?? {};
        setOwnLocalizationValue(entries, row.lineId, sourceHash(row)!);
        setOwnLocalizationValue(sourceHashes, row.namespace, entries);
    }
    return { ...bundle, sourceHashes };
}

export function sourceHash(row: LocalizationPanelRow): string | undefined {
    return row.kind === 'unused' ? undefined : row.sourceHash ?? localizationSourceHash(row.kind, row.sourceText);
}
