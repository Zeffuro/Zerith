import type { LocaleBundle, Script } from '@zeffuro/zerith-core';

import type { ScriptPath } from '../../utils/scriptPathUtilities';

import { localizationEntryKey, ownLocalizationText, ownLocalizationValue, parseLocalizationEntryKey, setOwnLocalizationValue } from '../../services/localizationRecords';
import { clearLocalizationSourceHashes, localizationReviewStatus, localizationStoredSourceHash } from './localizationReview';
import { buildLocalizationSourceCatalog, type LocalizationSourceEntry } from './localizationSourceCatalog';
import { localizationTextLength } from './localizationSourceHash';

export type LocalizationPanelRow = {
    hasTranslation?: boolean;
    issueSeverity: LocalizationPanelRowIssueSeverity;
    kind: 'choice-option' | 'dialogue' | 'unused';
    lengthUnit?: 'code points' | 'graphemes';
    lineId: string;
    locations: LocalizationPanelRowLocation[];
    namespace: string;
    reviewHash?: string;
    reviewStatus?: LocalizationReviewStatus;
    sourceHash?: string;
    sourceLength?: number;
    sources?: LocalizationSourceVariant[];
    sourceText: string;
    speakers?: string[];
    status: LocalizationPanelRowStatus;
    tags?: string[];
    targetLength?: number;
    units?: string[];
    value: string;
};

export type LocalizationPanelRowFilter = {
    issueSeverity?: 'all' | LocalizationPanelRowIssueSeverity;
    namespace?: string;
    query?: string;
    reviewStatus?: 'all' | LocalizationReviewStatus;
    status?: 'all' | LocalizationPanelRowStatus;
};
export type LocalizationPanelRowIssueSeverity = 'error' | 'none' | 'warning';
export type LocalizationPanelRowLocation = {
    path: ScriptPath;
    sceneName: string;
    sourcePath?: string;
};

export type LocalizationPanelRowStatus = 'missing' | 'same' | 'translated' | 'unused';

export type LocalizationPanelSummary = {
    completionPercent: number;
    conflicts: number;
    empty: number;
    filled: number;
    missing: number;
    namespaces: string[];
    needsReview: number;
    reviewed: number;
    same: number;
    sourceEntries: number;
    total: number;
    translated: number;
    untracked: number;
    unused: number;
};

export type LocalizationReviewStatus = 'conflict' | 'needs-review' | 'reviewed' | 'untracked' | 'unused';

export type LocalizationRoundTripDocument = {
    entries: LocalizationRoundTripEntry[];
    locale: string;
    schemaVersion: 1;
    type: 'zerith.localizationRoundTrip';
};

export type LocalizationRoundTripEntry = {
    kind: LocalizationPanelRow['kind'];
    lineId: string;
    namespace: string;
    sourceText: string;
    status: LocalizationPanelRowStatus;
    value: string;
};

export type LocalizationSceneInputs = {
    macroNamespaces?: Record<string, string | undefined>;
    macros?: Record<string, Script>;
    sceneNamespaces: Record<string, string | undefined>;
    scenePaths: Record<string, string | undefined>;
    scenes: Record<string, Script>;
};

export type LocalizationSourceOccurrence = {
    after?: string;
    before?: string;
    optionIndex?: number;
    path: ScriptPath;
    sourcePath?: string;
    unitKind: 'macro' | 'scene';
    unitName: string;
};

export type LocalizationSourceVariant = {
    hash: string;
    kind: 'choice-option' | 'dialogue';
    occurrences: LocalizationSourceOccurrence[];
    speakers: string[];
    tags: string[];
    text: string;
};

export function buildLocalizationPanelRows(
    input: LocalizationSceneInputs,
    bundle?: LocaleBundle,
    catalog: readonly LocalizationSourceEntry[] = buildLocalizationSourceCatalog(input),
): LocalizationPanelRow[] {
    const grouped = new Map<string, LocalizationPanelRow>();
    for (const entry of catalog) {
        const source = entry.variants[0];
        const translation = ownLocalizationText(bundle, entry.namespace, entry.lineId);
        const value = translation ?? '';
        const status = toRowStatus(value, source.text);
        const sourceLength = localizationTextLength(source.text);
        const reviewStatus = localizationReviewStatus(bundle, entry.namespace, entry.lineId, source.hash, entry.variants.length > 1);
        const occurrences = entry.variants.flatMap(variant => variant.occurrences);
        grouped.set(localizationEntryKey(entry.namespace, entry.lineId), {
            hasTranslation: translation !== undefined,
            issueSeverity: reviewStatus === 'conflict' ? 'error' : (reviewStatus === 'needs-review' ? 'warning' : toRowIssueSeverity(status === 'missing' && translation !== undefined ? 'translated' : status)),
            kind: source.kind, lengthUnit: sourceLength.unit, lineId: entry.lineId,
            locations: occurrences.filter(occurrence => occurrence.unitKind === 'scene').map(occurrence => ({ path: occurrence.path, sceneName: occurrence.unitName, sourcePath: occurrence.sourcePath })),
            namespace: entry.namespace, reviewHash: localizationStoredSourceHash(bundle, entry.namespace, entry.lineId), reviewStatus, sourceHash: source.hash, sourceLength: sourceLength.count, sources: entry.variants,
            sourceText: source.text, speakers: [...new Set(entry.variants.flatMap(variant => variant.speakers))].toSorted(), status,
            tags: [...new Set(entry.variants.flatMap(variant => variant.tags))].toSorted(), targetLength: localizationTextLength(value).count,
            units: [...new Set(occurrences.map(occurrence => `${occurrence.unitKind} ${occurrence.unitName}`))].toSorted(), value,
        });
    }
    for (const [namespace, entries] of Object.entries(bundle?.namespaces ?? {})) {
        for (const [lineId, value] of Object.entries(entries)) {
            const key = localizationEntryKey(namespace, lineId);
            if (!grouped.has(key)) grouped.set(key, { hasTranslation: true, issueSeverity: 'warning', kind: 'unused', lineId, locations: [], namespace,
                reviewHash: localizationStoredSourceHash(bundle, namespace, lineId), reviewStatus: 'unused', sourceText: '', status: 'unused', value });
        }
    }
    return [...grouped.values()].toSorted((left, right) => left.namespace.localeCompare(right.namespace) || left.lineId.localeCompare(right.lineId));
}

export function createLocaleBundleFromRows(locale: string, rows: LocalizationPanelRow[]): LocaleBundle {
    const bundle: LocaleBundle = {
        $schema: 'zerith/locale',
        locale,
        namespaces: {},
        schemaVersion: 2,
    };

    for (const row of rows) {
        if (row.status === 'unused') continue;
        if (row.reviewStatus === 'conflict') throw new Error(`Conflicting source ID ${row.namespace}:${row.lineId}. Resolve it before creating a locale.`);
        const namespace = ownLocalizationValue(bundle.namespaces, row.namespace) ?? {};
        setOwnLocalizationValue(namespace, row.lineId, row.sourceText);
        setOwnLocalizationValue(bundle.namespaces, row.namespace, namespace);
    }

    return sortLocaleBundle(bundle);
}

export function createLocalizationPanelSummary(rows: readonly LocalizationPanelRow[]): LocalizationPanelSummary {
    const namespaces = new Set<string>();
    const summary: LocalizationPanelSummary = {
        completionPercent: 0, conflicts: 0, empty: 0, filled: 0, missing: 0, namespaces: [], needsReview: 0, reviewed: 0,
        same: 0,
        sourceEntries: 0,
        total: rows.length,
        translated: 0,
        untracked: 0,
        unused: 0,
    };

    for (const row of rows) {
        namespaces.add(row.namespace);
        if (row.status === 'missing' && row.hasTranslation) summary.empty++;
        else summary[row.status] += 1;
        if (row.status !== 'unused') {
            summary.sourceEntries++;
            const review = row.reviewStatus ?? 'untracked';
            if (review === 'conflict') summary.conflicts++;
            if (review === 'needs-review') summary.needsReview++;
            if (review === 'untracked') summary.untracked++;
            if ((row.hasTranslation ?? row.status !== 'missing') && review !== 'conflict') summary.filled++;
            if ((row.hasTranslation ?? row.status !== 'missing') && review === 'reviewed') summary.reviewed++;
        }
    }

    return {
        ...summary,
        completionPercent: summary.sourceEntries === 0 ? 0 : Math.round(100 * summary.filled / summary.sourceEntries),
        namespaces: [...namespaces].toSorted((left, right) => left.localeCompare(right)),
    };
}

export function createLocalizationRoundTripDocument(
    locale: string,
    rows: readonly LocalizationPanelRow[],
    draftValues: Record<string, string> = {},
): LocalizationRoundTripDocument {
    return {
        entries: rows
            .map((row) => {
                if (row.reviewStatus === 'conflict') throw new Error(`Conflicting source ID ${row.namespace}:${row.lineId}. Resolve it before exporting.`);
                const key = localizationEntryKey(row.namespace, row.lineId);
                return {
                    kind: row.kind,
                    lineId: row.lineId,
                    namespace: row.namespace,
                    sourceText: row.sourceText,
                    status: row.status,
                    value: ownLocalizationValue(draftValues, key) ?? row.value,
                };
            })
            .toSorted((left, right) => (
                left.namespace.localeCompare(right.namespace)
                || left.lineId.localeCompare(right.lineId)
            )),
        locale,
        schemaVersion: 1,
        type: 'zerith.localizationRoundTrip',
    };
}

export function createMissingLocaleEntryDrafts(rows: readonly LocalizationPanelRow[]): Record<string, string> {
    const updates: Record<string, string> = {};
    for (const row of rows) {
        if (row.status !== 'missing' || row.hasTranslation || row.reviewStatus === 'conflict') continue;
        setOwnLocalizationValue(updates, localizationEntryKey(row.namespace, row.lineId), row.sourceText);
    }
    return updates;
}

export function createTranslatorImportDrafts(
    value: unknown,
): { locale?: string; updates: Record<string, string> } {
    const document = parseLocalizationRoundTripDocument(value);
    const updates: Record<string, string> = {};
    for (const entry of document.entries) {
        setOwnLocalizationValue(updates, localizationEntryKey(entry.namespace, entry.lineId), entry.value);
    }

    return {
        locale: document.locale,
        updates,
    };
}

export function filterLocalizationPanelRows(
    rows: readonly LocalizationPanelRow[],
    filter: LocalizationPanelRowFilter,
): LocalizationPanelRow[] {
    const normalizedQuery = filter.query?.trim().toLocaleLowerCase() ?? '';
    const namespace = filter.namespace?.trim();

    return rows.filter((row) => {
        if (filter.reviewStatus && filter.reviewStatus !== 'all' && (row.reviewStatus ?? 'untracked') !== filter.reviewStatus) return false;
        if (filter.status && filter.status !== 'all' && (row.status !== filter.status || filter.status === 'missing' && row.hasTranslation)) return false;
        if (filter.issueSeverity && filter.issueSeverity !== 'all' && row.issueSeverity !== filter.issueSeverity) return false;
        if (namespace && row.namespace !== namespace) return false;
        if (!normalizedQuery) return true;

        return [
            row.lineId,
            `${row.namespace}:${row.lineId}`,
            row.namespace,
            row.sourceText,
            row.value,
            row.status,
            row.kind,
            ...(row.speakers ?? []), ...(row.tags ?? []), ...(row.units ?? []),
            ...row.sources?.flatMap(source => source.occurrences.flatMap(occurrence => [occurrence.before ?? '', occurrence.after ?? ''])) ?? [],
        ].some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
    });
}

export function getLocaleManifestPath(locale: string): string {
    return `/locales/${sanitizeLocaleFileName(locale)}.json`;
}

export function getLocalizationRoundTripFileName(locale: string): string {
    return `${sanitizeLocaleFileName(locale)}.translator.json`;
}

export function pruneUnusedLocaleBundleEntries(
    bundle: LocaleBundle,
    rows: readonly LocalizationPanelRow[],
): LocaleBundle {
    const unusedKeys = new Set(
        rows
            .filter((row) => row.status === 'unused')
            .map((row) => localizationEntryKey(row.namespace, row.lineId)),
    );
    if (unusedKeys.size === 0) return sortLocaleBundle(bundle);

    const next: LocaleBundle = {
        ...bundle,
        namespaces: {},
    };

    for (const [namespace, entries] of Object.entries(bundle.namespaces)) {
        const nextEntries = Object.fromEntries(
            Object.entries(entries).filter(([lineId]) => !unusedKeys.has(localizationEntryKey(namespace, lineId))),
        );
        if (Object.keys(nextEntries).length > 0) {
            setOwnLocalizationValue(next.namespaces, namespace, nextEntries);
        }
    }

    return sortLocaleBundle(clearLocalizationSourceHashes(next, unusedKeys));
}

export function toLocalizationEntryKey(namespace: string, lineId: string): string {
    return localizationEntryKey(namespace, lineId);
}

export function updateLocaleBundleEntries(
    bundle: LocaleBundle,
    updates: Record<string, string>,
): LocaleBundle {
    const next: LocaleBundle = {
        ...bundle,
        namespaces: Object.fromEntries(
            Object.entries(bundle.namespaces).map(([namespace, entries]) => [
                namespace,
                { ...entries },
            ]),
        ),
    };

    const changed: string[] = [];
    for (const [key, value] of Object.entries(updates)) {
        const [namespace, lineId] = parseLocalizationEntryKey(key);
        if (!namespace || !lineId) continue;
        const namespaceEntries = ownLocalizationValue(next.namespaces, namespace) ?? {};
        if (ownLocalizationValue(namespaceEntries, lineId) !== value) changed.push(key);
        setOwnLocalizationValue(namespaceEntries, lineId, value);
        setOwnLocalizationValue(next.namespaces, namespace, namespaceEntries);
    }

    return sortLocaleBundle(clearLocalizationSourceHashes(next, changed));
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseLocalizationRoundTripDocument(value: unknown): LocalizationRoundTripDocument {
    if (!isRecord(value)) {
        throw new TypeError('Translator file must be a JSON object.');
    }

    const entries = Array.isArray(value.entries) ? value.entries : undefined;
    if (!entries) {
        throw new TypeError('Translator file is missing an entries array.');
    }

    return {
        entries: entries.map((entry) => parseLocalizationRoundTripEntry(entry)),
        locale: typeof value.locale === 'string' ? value.locale : '',
        schemaVersion: 1,
        type: 'zerith.localizationRoundTrip',
    };
}

function parseLocalizationRoundTripEntry(value: unknown): LocalizationRoundTripEntry {
    if (!isRecord(value)) {
        throw new TypeError('Translator entry must be a JSON object.');
    }

    if (typeof value.namespace !== 'string' || typeof value.lineId !== 'string') {
        throw new TypeError('Translator entry is missing namespace or lineId.');
    }

    if (typeof value.value !== 'string') {
        throw new TypeError(`Translator entry ${value.namespace}:${value.lineId} is missing a string value.`);
    }

    return {
        kind: parseLocalizationRoundTripEntryKind(value.kind),
        lineId: value.lineId,
        namespace: value.namespace,
        sourceText: typeof value.sourceText === 'string' ? value.sourceText : '',
        status: parseLocalizationRoundTripEntryStatus(value.status),
        value: value.value,
    };
}

function parseLocalizationRoundTripEntryKind(value: unknown): LocalizationRoundTripEntry['kind'] {
    switch (value) {
        case 'choice-option':
        case 'dialogue':
        case 'unused': {
            return value;
        }
        default: {
            return 'dialogue';
        }
    }
}

function parseLocalizationRoundTripEntryStatus(value: unknown): LocalizationPanelRowStatus {
    switch (value) {
        case 'missing':
        case 'same':
        case 'translated':
        case 'unused': {
            return value;
        }
        default: {
            return 'translated';
        }
    }
}

function sanitizeLocaleFileName(locale: string): string {
    const normalized = locale.trim().toLowerCase().replaceAll(/[^a-z0-9._-]+/gu, '-');
    return normalized || 'locale';
}

function sortLocaleBundle(bundle: LocaleBundle): LocaleBundle {
    return {
        ...bundle,
        namespaces: Object.fromEntries(
            Object.entries(bundle.namespaces)
                .toSorted(([left], [right]) => left.localeCompare(right))
                .map(([namespace, entries]) => [
                    namespace,
                    Object.fromEntries(
                        Object.entries(entries).toSorted(([left], [right]) => left.localeCompare(right)),
                    ),
                ]),
        ),
    };
}

function toRowIssueSeverity(status: LocalizationPanelRowStatus): LocalizationPanelRowIssueSeverity {
    switch (status) {
        case 'missing': {
            return 'error';
        }
        case 'same':
        case 'unused': {
            return 'warning';
        }
        case 'translated': {
            return 'none';
        }
    }
}

function toRowStatus(value: string, sourceText: string): LocalizationPanelRow['status'] {
    if (value.length === 0) return 'missing';
    return value === sourceText ? 'same' : 'translated';
}
