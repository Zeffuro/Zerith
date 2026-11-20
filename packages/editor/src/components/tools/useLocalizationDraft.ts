import { useEffect, useMemo, useRef, useState } from 'react';

import type { LocalizationExchangeFormat } from './localizationExchangeFormats';
import type { LocalizationImportReview } from './localizationImportReview';
import type { LocalizationPanelRow } from './localizationPanelModel';

import { fsJoin, fsPickBinaryFiles, fsPickDirectory, fsWriteTextFile } from '../../services/fs';
import {
    createLocalizationLocale,
    editLocalizationDraft,
    getLocalizationDraftBundle,
    getLocalizationDraftTab,
    getLocalizationSavedBundle,
    prepareLocalizationDraft,
    saveLocalizationDraft,
} from '../../services/localizationDrafts';
import { ownLocalizationText, setOwnLocalizationValue } from '../../services/localizationRecords';
import { localizationSourceProblem, prepareLocalizationSources } from '../../services/localizationSourceBoundary';
import { isTauriRuntime } from '../../services/runtime/runtimeEnvironment';
import { useProjectStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import {
    downloadLocalizationExchange,
    exportLocalizationExchange,
    importLocalizationExchange,
    localizationExchangeFormats,
} from './localizationExchangeFormats';
import { applyLocalizationImportReview, reviewLocalizationJson } from './localizationImportReview';
import {
    buildLocalizationPanelRows,
    createLocaleBundleFromRows,
    createLocalizationRoundTripDocument,
    createMissingLocaleEntryDrafts,
    getLocalizationRoundTripFileName,
    pruneUnusedLocaleBundleEntries,
    toLocalizationEntryKey,
    updateLocaleBundleEntries,
} from './localizationPanelModel';
import { canReviewLocalizationRow, localizationStoredSourceHash, markLocalizationRowsReviewed, sourceHash } from './localizationReview';
import { createPseudoLocaleBundle, pseudoLocaleSourceSignature } from './pseudoLocalization';

export function useLocalizationDraft(locale: string) {
    const projectPath = useProjectStore(state => state.projectPath);
    const generation = useProjectStore(state => state.projectGeneration);
    useProjectStore(state => state.locales);
    useProjectStore(state => state.sceneDocuments);
    useProjectStore(state => state.dirtyFiles);
    useProjectStore(state => state.scenes);
    useProjectStore(state => state.macros);
    useProjectStore(state => state.manifest);
    useWorkbenchStore(state => state.tabs);
    const [prepared, setPrepared] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState<{ kind: 'error' | 'ok'; text: string }>();
    const [exchangeReview, setExchangeReview] = useState<{
        fileName: string;
        format: LocalizationExchangeFormat;
        owner: object;
        review: LocalizationImportReview;
        skipped: number;
        tab: ReturnType<typeof getLocalizationDraftTab>;
    }>();
    const [jsonReview, setJsonReview] = useState<{ fileName: string; owner: object; review: LocalizationImportReview; tab: ReturnType<typeof getLocalizationDraftTab>; }>();
    const identity = `${generation}:${projectPath}:${locale}`;
    const token = useMemo(() => ({ identity }), [identity]);
    const owner = useRef(token);
    owner.current = token;
    const locked = useRef(false);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    useEffect(() => {
        let live = true;
        locked.current = false;
        setStatus(undefined);
        setExchangeReview(undefined);
        setJsonReview(undefined);
        setBusy(false);
        if (projectPath && locale) {
            void prepareLocalizationDraft(locale).then(() => {
                if (live) setPrepared(identity);
            }).catch((error: unknown) => {
                if (live) setStatus({ kind: 'error', text: formatError(error) });
            });
        }
        return () => { live = false; };
    }, [identity, locale, projectPath, token]);

    const current = () => owner.current === token && mounted.current
        && useProjectStore.getState().projectPath === projectPath
        && useProjectStore.getState().projectGeneration === generation;
    const { dirty, parseError, savedBundle, selectedBundle } = (() => {
        if (!locale || !projectPath) return {};
        try {
            return {
                dirty: getLocalizationDraftTab(locale)?.dirty === true,
                savedBundle: getLocalizationSavedBundle(locale),
                selectedBundle: getLocalizationDraftBundle(locale),
            };
        } catch (error) { return { parseError: formatError(error) }; }
    })();
    const draftValues: Record<string, string> = {};
    for (const [namespace, entries] of Object.entries(selectedBundle?.namespaces ?? {})) {
        for (const [lineId, value] of Object.entries(entries)) {
            if (value !== ownLocalizationText(savedBundle, namespace, lineId) || localizationStoredSourceHash(selectedBundle, namespace, lineId) !== localizationStoredSourceHash(savedBundle, namespace, lineId)) setOwnLocalizationValue(draftValues, toLocalizationEntryKey(namespace, lineId), value);
        }
    }
    for (const [namespace, entries] of Object.entries(savedBundle?.namespaces ?? {})) {
        for (const lineId of Object.keys(entries)) {
            if (selectedBundle && ownLocalizationText(selectedBundle, namespace, lineId) === undefined) setOwnLocalizationValue(draftValues, toLocalizationEntryKey(namespace, lineId), '');
        }
    }
    const dirtyEntryCount = dirty ? Math.max(1, Object.keys(draftValues).length) : 0;
    const ready = prepared === identity && !parseError;
    const run = async (action: () => Promise<string> | string) => {
        if (locked.current || !current()) return;
        locked.current = true;
        setBusy(true);
        try {
            const text = await action();
            if (current()) setStatus({ kind: 'ok', text });
        } catch (error) {
            if (current()) setStatus({ kind: 'error', text: formatError(error) });
        } finally {
            if (current()) { locked.current = false; setBusy(false); }
        }
    };
    const edit = (updates: Record<string, string>) => {
        if (!ready || !current()) return;
        try {
            const conflicts = new Set(currentRows().filter(row => row.reviewStatus === 'conflict').map(row => toLocalizationEntryKey(row.namespace, row.lineId)));
            if (Object.keys(updates).some(key => conflicts.has(key))) throw new Error('Resolve conflicting source IDs before editing this translation.');
            editLocalizationDraft(locale, bundle => updateLocaleBundleEntries(bundle, updates));
        }
        catch (error) { setStatus({ kind: 'error', text: formatError(error) }); }
    };
    const prepareSources = () => {
        const tab = locale ? getLocalizationDraftTab(locale) : undefined;
        prepareLocalizationSources();
        if (locale && getLocalizationDraftTab(locale) !== tab) throw new Error('Locale editor changed while preparing source. Review the current draft.');
        if (!current()) throw new Error('Project or locale changed while preparing source.');
    };
    const currentRows = () => {
        const project = useProjectStore.getState();
        return buildLocalizationPanelRows({ ...project, macroNamespaces: project.manifest?.localization?.macroNamespaces }, locale ? getLocalizationDraftBundle(locale) : undefined);
    };

    return {
        busy,
        cancelExchangeImport: () => setExchangeReview(undefined),
        cancelJsonImport: () => setJsonReview(undefined),
        confirmExchangeImport: () => run(() => {
            if (!exchangeReview || exchangeReview.owner !== token) return 'Import cancelled.';
            try {
                prepareSources();
                if (getLocalizationDraftTab(locale) !== exchangeReview.tab) throw new Error('Locale editor changed while reviewing this file. Import it again.');
                editLocalizationDraft(locale, bundle => applyLocalizationImportReview(bundle, exchangeReview.review, currentRows(), true));
            } finally { setExchangeReview(undefined); }
            return `Imported ${exchangeReview.review.entries.length} ${localizationExchangeFormats[exchangeReview.format].label} entries into unsaved locale drafts. Save Locale to write them.`;
        }),
        confirmJsonImport: () => run(() => {
            if (!jsonReview || jsonReview.owner !== token) return 'Import cancelled.';
            try {
                prepareSources();
                if (getLocalizationDraftTab(locale) !== jsonReview.tab) throw new Error('Locale editor changed while reviewing this file. Import it again.');
                editLocalizationDraft(locale, bundle => applyLocalizationImportReview(bundle, jsonReview.review, currentRows()));
            } finally { setJsonReview(undefined); }
            return `Imported ${jsonReview.review.entries.length} JSON entries into unsaved locale drafts. Save Locale to write them.`;
        }),
        dirtyEntryCount,
        draftValues,
        exchangeReview: exchangeReview?.owner === token ? exchangeReview : undefined,
        handleAddLocale: async (nextLocale: string, rows: LocalizationPanelRow[], onCreated: () => void) => {
            await run(async () => {
                prepareSources();
                const fresh = freshRows(rows, currentRows(), false);
                await createLocalizationLocale(nextLocale, createLocaleBundleFromRows(nextLocale, fresh));
                if (current()) onCreated();
                return `Created ${nextLocale}.`;
            });
        },
        handleCreatePseudoLocale: (nextLocale: string, expansionPercent: number, onCreated: () => void) => run(async () => {
            prepareSources();
            const rows = currentLocalizationSourceRows();
            const signature = pseudoLocaleSourceSignature(rows);
            const bundle = createPseudoLocaleBundle(nextLocale, rows, expansionPercent);
            const isSourceCurrent = () => {
                if (!current() || localizationSourceProblem()) return false;
                try { return pseudoLocaleSourceSignature(currentLocalizationSourceRows()) === signature; }
                catch { return false; }
            };
            await createLocalizationLocale(nextLocale, bundle, { isCurrent: isSourceCurrent, preserveDefault: true });
            if (current()) onCreated();
            return `Created testing locale ${nextLocale} with ${expansionPercent}% visible letter expansion (up to 512 added graphemes per entry). Review markers remain untracked.`;
        }),
        handleDraftChange: (key: string, value: string) => edit({ [key]: value }),
        handleExport: async (rows: LocalizationPanelRow[]) => {
            await run(async () => {
                prepareSources();
                const document = createLocalizationRoundTripDocument(locale, freshRows(rows, currentRows()));
                const directory = await fsPickDirectory('Export translator JSON to folder...');
                if (!directory || !current()) return 'Export cancelled.';
                prepareSources();
                freshRows(rows, currentRows());
                const target = await fsJoin(directory, getLocalizationRoundTripFileName(locale));
                prepareSources();
                freshRows(rows, currentRows());
                await fsWriteTextFile(target, `${JSON.stringify(document, undefined, 4)}\n`, { createOnly: true }, current);
                return `Exported ${document.entries.length} visible localization entries to ${target}.`;
            });
        },
        handleExportExchange: async (format: LocalizationExchangeFormat, rows: LocalizationPanelRow[]) => {
            await run(async () => {
                prepareSources();
                const { extension, label, mime } = localizationExchangeFormats[format];
                const { count, text } = exportLocalizationExchange(format, locale, freshRows(rows, currentRows()));
                const fileName = getLocalizationRoundTripFileName(locale).replace(/\.json$/u, `.${extension}`);
                if (!isTauriRuntime()) {
                    downloadLocalizationExchange(text, fileName, mime);
                    return `Downloaded ${count} visible localization entries as ${fileName}.`;
                }
                const directory = await fsPickDirectory(`Export translator ${label} to folder...`);
                if (!directory || !current()) return 'Export cancelled.';
                prepareSources();
                freshRows(rows, currentRows());
                const target = await fsJoin(directory, fileName);
                prepareSources();
                freshRows(rows, currentRows());
                await fsWriteTextFile(target, text, { createOnly: true }, current);
                return `Exported ${count} visible localization entries to ${target}.`;
            });
        },
        handleFillMissing: (rows: LocalizationPanelRow[]) => run(() => {
            prepareSources();
            const updates = createMissingLocaleEntryDrafts(freshRows(rows, currentRows()));
            editLocalizationDraft(locale, bundle => updateLocaleBundleEntries(bundle, updates));
            const count = Object.keys(updates).length;
            return `Prepared ${count} missing locale entr${count === 1 ? 'y' : 'ies'} from source text.`;
        }),
        handleImport: () => run(async () => {
            setJsonReview(undefined);
            const [file] = await fsPickBinaryFiles({ filters: [{ extensions: ['json'], name: 'Translator JSON' }], multiple: false, title: 'Import translator JSON' });
            if (!file || !current()) return 'Import cancelled.';
            prepareSources();
            const review = reviewLocalizationJson(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes)) as unknown, locale, currentRows());
            setJsonReview({ fileName: file.name, owner: token, review, tab: getLocalizationDraftTab(locale) });
            return `Reviewed ${review.entries.length} JSON entries. Confirm import to update unsaved locale drafts.`;
        }),
        handleImportExchange: (format: LocalizationExchangeFormat) => run(async () => {
            setExchangeReview(undefined);
            const { extensions, label } = localizationExchangeFormats[format];
            const [file] = await fsPickBinaryFiles({ filters: [{ extensions: [...extensions], name: `Translator ${label}` }], multiple: false, title: `Import translator ${label}` });
            if (!file || !current()) return 'Import cancelled.';
            prepareSources();
            const { review, skipped } = importLocalizationExchange(format, file.bytes, locale, currentRows());
            if (review.entries.length === 0) return `No translated targets to import from ${file.name}.`;
            setExchangeReview({ fileName: file.name, format, owner: token, review, skipped, tab: getLocalizationDraftTab(locale) });
            return `Reviewed ${review.entries.length} ${label} entries. Confirm import to update unsaved locale drafts.`;
        }),
        handleMarkReviewed: (rows: LocalizationPanelRow[]) => run(() => {
            prepareSources();
            const eligible = rows.filter(canReviewLocalizationRow);
            editLocalizationDraft(locale, bundle => markLocalizationRowsReviewed(bundle, eligible, currentRows()));
            return `Marked ${eligible.length} source entr${eligible.length === 1 ? 'y' : 'ies'} reviewed. Save Locale to write the review markers.`;
        }),
        handlePrune: (rows: LocalizationPanelRow[]) => run(async () => {
            prepareSources();
            const fresh = currentRows();
            const requested = rows.filter(row => row.status === 'unused');
            const selected = freshRows(requested, fresh);
            if (selected.some(row => row.status !== 'unused')) throw new Error('Source changed. Review unused entries again before pruning.');
            editLocalizationDraft(locale, bundle => pruneUnusedLocaleBundleEntries(bundle, selected));
            const removed = new Set(selected.map(row => toLocalizationEntryKey(row.namespace, row.lineId)));
            await saveLocalizationDraft(locale, () => {
                if (!current() || localizationSourceProblem()) return false;
                const project = useProjectStore.getState();
                return !buildLocalizationPanelRows({ ...project, macroNamespaces: project.manifest?.localization?.macroNamespaces })
                    .some(row => removed.has(toLocalizationEntryKey(row.namespace, row.lineId)));
            });
            return `Pruned unused locale entries from ${locale}.`;
        }),
        handleSave: () => run(async () => {
            await saveLocalizationDraft(locale);
            return `Saved ${locale}.`;
        }),
        jsonReview: jsonReview?.owner === token ? jsonReview : undefined,
        ready,
        selectedBundle,
        sourceProblem: localizationSourceProblem(),
        status: parseError ? { kind: 'error' as const, text: parseError } : status,
    };
}

function currentLocalizationSourceRows(): LocalizationPanelRow[] {
    const project = useProjectStore.getState();
    return buildLocalizationPanelRows({ ...project, macroNamespaces: project.manifest?.localization?.macroNamespaces });
}

function formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function freshRows(requested: readonly LocalizationPanelRow[], current: readonly LocalizationPanelRow[], targets = true): LocalizationPanelRow[] {
    const rows = new Map(current.map(row => [toLocalizationEntryKey(row.namespace, row.lineId), row]));
    return requested.map(row => {
        const fresh = rows.get(toLocalizationEntryKey(row.namespace, row.lineId));
        if (!fresh || sourceHash(row) !== sourceHash(fresh) || targets && (row.value !== fresh.value || row.hasTranslation !== fresh.hasTranslation || row.reviewHash !== fresh.reviewHash)
            || row.reviewStatus === 'conflict' || fresh.reviewStatus === 'conflict') throw new Error('Source or translation changed. Review the current entries before continuing.');
        return fresh;
    });
}
