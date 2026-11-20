import { AlertTriangle, CheckCircle2, Download, Languages, ListFilter, Plus, Save, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import type { LocalizationExchangeFormat } from './localizationExchangeFormats';
import type {
    LocalizationPanelRowIssueSeverity,
    LocalizationPanelRowLocation,
    LocalizationPanelRowStatus,
    LocalizationReviewStatus,
} from './localizationPanelModel';

import { ownLocalizationValue } from '../../services/localizationRecords';
import { openProjectEntry } from '../../services/openProjectEntry';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { editorTheme as t } from '../../theme/editorTheme';
import { ConfirmDialog } from '../ConfirmDialog';
import { DOCK_PANELS } from '../layout/dock/dockPanelIds';
import { LocalizationEntryRow } from './LocalizationEntryRow';
import { localizationExchangeFormats } from './localizationExchangeFormats';
import { LocalizationNamespaceFilter } from './LocalizationNamespaceFilter';
import {
    buildLocalizationPanelRows,
    createLocalizationPanelSummary,
    filterLocalizationPanelRows,
    toLocalizationEntryKey,
} from './localizationPanelModel';
import {
    actionButtonStyle,
    basename,
    EmptyPanelMessage,
    filterLabelStyle,
    filterRowStyle,
    headerStyle,
    iconButtonStyle,
    inputStyle,
    panelStyle,
    saveRowStyle,
    statusStyle,
    SummaryChip,
    summaryGridStyle,
    toolbarGridStyle,
} from './LocalizationPanelPresentation';
import { LocalizationPseudoControls } from './LocalizationPseudoControls';
import { LocalizationResources, type VoiceEditRequest } from './LocalizationResources';
import { canReviewLocalizationRow } from './localizationReview';
import { buildLocalizationSourceCatalog } from './localizationSourceCatalog';
import { useLocalizationDraft } from './useLocalizationDraft';

export function LocalizationPanel({
    initialLocale,
    initialNamespace,
    initialQuery,
    initialStatus,
}: {
    initialLocale?: string;
    initialNamespace?: string;
    initialQuery?: string;
    initialStatus?: string;
} = {}) {
    const locales = useProjectStore((state) => state.locales);
    const manifest = useProjectStore((state) => state.manifest);
    const projectPath = useProjectStore((state) => state.projectPath);
    const generation = useProjectStore(state => state.projectGeneration);
    const sceneNamespaces = useProjectStore((state) => state.sceneNamespaces);
    const scenePaths = useProjectStore((state) => state.scenePaths);
    const macros = useProjectStore(state => state.macros);
    const scenes = useProjectStore((state) => state.scenes);
    const previewLocale = useEditorStore((state) => state.previewLocale);
    const setPreviewLocale = useEditorStore((state) => state.setPreviewLocale);
    const uiScale = useEditorStore((state) => state.uiScale);

    const localeIds = useMemo(
        () => Object.keys(locales).toSorted((left, right) => left.localeCompare(right)),
        [locales],
    );
    const [issueSeverityFilter, setIssueSeverityFilter] = useState<'all' | LocalizationPanelRowIssueSeverity>('all');
    const [namespaceFilter, setNamespaceFilter] = useState('');
    const [newLocale, setNewLocale] = useState('');
    const [query, setQuery] = useState(initialQuery ?? '');
    const [reviewStatusFilter, setReviewStatusFilter] = useState<'all' | LocalizationReviewStatus>('all');
    const [rowStatusFilter, setRowStatusFilter] = useState<'all' | LocalizationPanelRowStatus>('all');
    const [selectedLocale, setSelectedLocale] = useState<string>('');
    const [showPruneUnusedDialog, setShowPruneUnusedDialog] = useState(false);
    const [translatorFormat, setTranslatorFormat] = useState<LocalizationExchangeFormat>('csv');
    const [voiceRequest, setVoiceRequest] = useState<{ owner: string } & VoiceEditRequest>();
    const resourceOwner = JSON.stringify([projectPath, generation]);
    const draft = useLocalizationDraft(selectedLocale);
    const { busy, dirtyEntryCount, draftValues, handleDraftChange, handleSave, ready, selectedBundle, status } = draft;
    const { exchangeReview } = draft;
    const formatLabel = localizationExchangeFormats[translatorFormat].label;
    const reviewLabel = exchangeReview && localizationExchangeFormats[exchangeReview.format].label;

    useEffect(() => {
        if (initialLocale) setSelectedLocale(initialLocale);
    }, [initialLocale, projectPath]);

    useEffect(() => {
        if (selectedLocale && localeIds.includes(selectedLocale)) return;
        if (initialLocale && localeIds.includes(initialLocale)) {
            setSelectedLocale(initialLocale);
            return;
        }
        if (previewLocale && localeIds.includes(previewLocale)) {
            setSelectedLocale(previewLocale);
            return;
        }
        const defaultLocale = manifest?.localization?.defaultLocale;
        if (defaultLocale && localeIds.includes(defaultLocale)) {
            setSelectedLocale(defaultLocale);
            return;
        }
        setSelectedLocale(localeIds[0] ?? '');
    }, [initialLocale, localeIds, manifest?.localization?.defaultLocale, previewLocale, selectedLocale]);

    useEffect(() => {
        setShowPruneUnusedDialog(false);
    }, [projectPath, selectedLocale]);

    useEffect(() => {
        if (initialQuery === undefined) return;
        setQuery(initialQuery);
    }, [initialQuery]);

    useEffect(() => {
        if (!initialNamespace) return;
        setNamespaceFilter(initialNamespace);
    }, [initialNamespace]);

    useEffect(() => {
        const status = parseInitialLocalizationStatus(initialStatus);
        if (!status) return;
        setRowStatusFilter(status);
    }, [initialStatus]);

    const catalog = useMemo(() => buildLocalizationSourceCatalog({ macroNamespaces: manifest?.localization?.macroNamespaces, macros, sceneNamespaces, scenePaths, scenes }),
        [manifest?.localization?.macroNamespaces, macros, sceneNamespaces, scenePaths, scenes]);
    const rows = useMemo(
        () => buildLocalizationPanelRows({ macroNamespaces: manifest?.localization?.macroNamespaces, macros, sceneNamespaces, scenePaths, scenes }, selectedBundle, catalog),
        [catalog, manifest?.localization?.macroNamespaces, macros, sceneNamespaces, scenePaths, scenes, selectedBundle],
    );
    const summary = useMemo(() => createLocalizationPanelSummary(rows), [rows]);
    const filteredRows = useMemo(
        () => filterLocalizationPanelRows(rows, {
            issueSeverity: issueSeverityFilter,
            namespace: namespaceFilter,
            query,
            reviewStatus: reviewStatusFilter,
            status: rowStatusFilter,
        }),
        [issueSeverityFilter, namespaceFilter, query, reviewStatusFilter, rowStatusFilter, rows],
    );
    const visibleMissingCount = filteredRows.filter((row) => row.status === 'missing' && !row.hasTranslation && row.reviewStatus !== 'conflict').length;
    const visibleReviewCount = filteredRows.filter(canReviewLocalizationRow).length;
    const sourceReady = !draft.sourceProblem;
    const visibleUnusedCount = filteredRows.filter((row) => row.status === 'unused').length;
    const canExportExchange = filteredRows.some(row => translatorFormat === 'csv' || row.kind !== 'unused');

    useEffect(() => {
        if (namespaceFilter === '' || summary.namespaces.includes(namespaceFilter)) return;
        setNamespaceFilter('');
    }, [namespaceFilter, summary.namespaces]);

    const handleAddLocale = async () => {
        const locale = newLocale.trim();
        if (!locale) return;
        if (ownLocalizationValue(locales, locale)) {
            setSelectedLocale(locale);
            setNewLocale('');
            return;
        }
        const sourceRows = buildLocalizationPanelRows({ macroNamespaces: manifest?.localization?.macroNamespaces, macros, sceneNamespaces, scenePaths, scenes });
        await draft.handleAddLocale(locale, sourceRows, () => {
            setNewLocale('');
            setPreviewLocale(locale);
            setSelectedLocale(locale);
        });
    };

    if (!projectPath) {
        return <EmptyPanelMessage message="Open a project to edit locale strings." uiScale={uiScale} />;
    }

    return (
        <div className="zerith-scrollbar" style={panelStyle(uiScale)}>
            <div style={headerStyle(uiScale)}>
                <strong>Localization</strong>
                <button
                    className="toolbar-btn"
                    disabled={!selectedLocale}
                    onClick={() => selectedLocale && setPreviewLocale(selectedLocale)}
                    style={actionButtonStyle(uiScale, !selectedLocale)}
                    title="Use selected locale in preview"
                    type="button"
                >
                    <Languages size={14 * uiScale} />
                    <span>{previewLocale === selectedLocale ? 'Previewing' : 'Use in Preview'}</span>
                </button>
            </div>

            <div style={toolbarGridStyle(uiScale)}>
                <select
                    aria-label="Localization locale"
                    disabled={localeIds.length === 0}
                    onChange={(event) => setSelectedLocale(event.currentTarget.value)}
                    style={inputStyle(uiScale)}
                    value={selectedLocale}
                >
                    {localeIds.length === 0 ? <option value="">No locales</option> : undefined}
                    {localeIds.map((locale) => (
                        <option key={locale} value={locale}>{locale}</option>
                    ))}
                </select>
                <input
                    onChange={(event) => setNewLocale(event.currentTarget.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') void handleAddLocale();
                    }}
                    placeholder="New locale"
                    style={inputStyle(uiScale)}
                    value={newLocale}
                />
                <button className="toolbar-btn" disabled={busy} onClick={() => void handleAddLocale()} style={iconButtonStyle(uiScale)} title="Add locale" type="button">
                    <Plus size={14 * uiScale} />
                </button>
            </div>

            <LocalizationPseudoControls busy={busy} onCreate={(locale, expansion) => draft.handleCreatePseudoLocale(locale, expansion, () => {
                setSelectedLocale(locale); setPreviewLocale(locale);
            })} sourceReady={sourceReady} uiScale={uiScale} />
            {localeIds.includes(selectedLocale) && <LocalizationResources catalog={catalog} key={JSON.stringify([resourceOwner, selectedLocale])}
                locale={selectedLocale} profile={ownLocalizationValue(manifest?.localization?.profiles, selectedLocale)}
                request={voiceRequest?.owner === resourceOwner ? voiceRequest : undefined} sourceReady={sourceReady} uiScale={uiScale} />}
            <div style={summaryGridStyle(uiScale)}>
                <SummaryChip label="Filled" uiScale={uiScale} value={`${summary.filled}/${summary.sourceEntries} (${summary.completionPercent}%)`} />
                <SummaryChip label="Reviewed" uiScale={uiScale} value={`${summary.reviewed}/${summary.sourceEntries}`} />
                <SummaryChip label="Needs review" tone="warn" uiScale={uiScale} value={summary.needsReview} />
                <SummaryChip label="Untracked" uiScale={uiScale} value={summary.untracked} />
                <SummaryChip label="Conflicts" tone={summary.conflicts ? 'bad' : undefined} uiScale={uiScale} value={summary.conflicts} />
                <SummaryChip label="Empty targets" uiScale={uiScale} value={summary.empty} />
                <SummaryChip label="Missing" tone={summary.missing > 0 ? 'bad' : 'good'} uiScale={uiScale} value={summary.missing} />
                <SummaryChip label="Unused" tone={summary.unused > 0 ? 'warn' : undefined} uiScale={uiScale} value={summary.unused} />
                <SummaryChip label="Same" tone={summary.same > 0 ? 'warn' : undefined} uiScale={uiScale} value={summary.same} />
                <SummaryChip label="Translated" uiScale={uiScale} value={summary.translated} />
                <SummaryChip label="Unsaved" tone={dirtyEntryCount > 0 ? 'warn' : undefined} uiScale={uiScale} value={dirtyEntryCount} />
            </div>

            {status ? (
                <div style={statusStyle(status.kind, uiScale)}>
                    {status.kind === 'ok' ? <CheckCircle2 size={14 * uiScale} /> : <AlertTriangle size={14 * uiScale} />}
                    <span>{status.text}</span>
                </div>
            ) : undefined}

            {draft.sourceProblem ? <div role="status" style={{ color: t.accent.yellow }}>{draft.sourceProblem}</div> : undefined}
            <div style={filterRowStyle(uiScale)}>
                <span style={filterLabelStyle(uiScale)}>
                    <ListFilter size={13 * uiScale} />
                    <span>Filters</span>
                </span>
                <select
                    aria-label="Localization row status filter"
                    onChange={(event) => setRowStatusFilter(event.currentTarget.value as 'all' | LocalizationPanelRowStatus)}
                    style={inputStyle(uiScale)}
                    value={rowStatusFilter}
                >
                    <option value="all">All rows</option>
                    <option value="missing">Missing only</option>
                    <option value="unused">Unused only</option>
                    <option value="same">Same as source</option>
                    <option value="translated">Translated only</option>
                </select>
                <select aria-label="Localization review filter" onChange={event => setReviewStatusFilter(event.currentTarget.value as 'all' | LocalizationReviewStatus)} style={inputStyle(uiScale)} value={reviewStatusFilter}>
                    <option value="all">All review states</option>
                    {(['untracked', 'needs-review', 'reviewed', 'conflict', 'unused'] as const).map(value => <option key={value} value={value}>{value}</option>)}
                </select>
                <LocalizationNamespaceFilter namespace={namespaceFilter} namespaces={summary.namespaces} onChange={setNamespaceFilter} uiScale={uiScale} />
                <select
                    aria-label="Localization issue severity filter"
                    onChange={(event) => setIssueSeverityFilter(event.currentTarget.value as 'all' | LocalizationPanelRowIssueSeverity)}
                    style={inputStyle(uiScale)}
                    value={issueSeverityFilter}
                >
                    <option value="all">All severities</option>
                    <option value="error">Errors</option>
                    <option value="warning">Warnings</option>
                    <option value="none">No issues</option>
                </select>
            </div>

            <div style={saveRowStyle(uiScale)}>
                <button className="toolbar-btn" disabled={busy || !ready || !sourceReady || visibleReviewCount === 0} onClick={() => void draft.handleMarkReviewed(filteredRows)} style={actionButtonStyle(uiScale, !sourceReady || visibleReviewCount === 0)} type="button">Mark Reviewed ({visibleReviewCount})</button>
                <input
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Filter line IDs or text..."
                    style={{ ...inputStyle(uiScale), flex: '1 1 220px' }}
                    value={query}
                />
                <button
                    className="toolbar-btn"
                    disabled={busy || !ready || !sourceReady || visibleMissingCount === 0 || !selectedLocale}
                    onClick={() => void draft.handleFillMissing(filteredRows)}
                    style={actionButtonStyle(uiScale, visibleMissingCount === 0 || !selectedLocale)}
                    title="Create visible missing locale entries from source text"
                    type="button"
                >
                    <Plus size={14 * uiScale} />
                    <span>Fill Missing ({visibleMissingCount})</span>
                </button>
                <button
                    className="toolbar-btn"
                    disabled={busy || !ready || !sourceReady || visibleUnusedCount === 0 || !selectedBundle}
                    onClick={() => setShowPruneUnusedDialog(true)}
                    style={actionButtonStyle(uiScale, visibleUnusedCount === 0 || !selectedBundle)}
                    title="Prune visible unused locale entries"
                    type="button"
                >
                    <Trash2 size={14 * uiScale} />
                    <span>Prune Unused ({visibleUnusedCount})</span>
                </button>
                <button
                    className="toolbar-btn"
                    disabled={filteredRows.length === 0 || !selectedLocale}
                    onClick={() => {
                        void draft.handleExport(filteredRows);
                    }}
                    style={actionButtonStyle(uiScale, filteredRows.length === 0 || !selectedLocale)}
                    title="Export visible localization rows for translator round trip"
                    type="button"
                >
                    <Download size={14 * uiScale} />
                    <span>Export Visible</span>
                </button>
                <button
                    className="toolbar-btn"
                    disabled={busy || !ready || !selectedLocale}
                    onClick={() => {
                        void draft.handleImport();
                    }}
                    style={actionButtonStyle(uiScale, !selectedLocale)}
                    title="Import translator JSON into unsaved locale drafts"
                    type="button"
                >
                    <Upload size={14 * uiScale} />
                    <span>Import Drafts</span>
                </button>
                <select
                    aria-label="Translator format"
                    disabled={busy}
                    onChange={event => setTranslatorFormat(event.target.value as LocalizationExchangeFormat)}
                    style={inputStyle(uiScale)}
                    value={translatorFormat}
                >
                    <option value="csv">CSV</option>
                    <option value="po">Gettext PO</option>
                    <option value="xliff">XLIFF 2.0</option>
                </select>
                <button
                    className="toolbar-btn"
                    disabled={busy || !ready || !canExportExchange || !selectedLocale}
                    onClick={() => void draft.handleExportExchange(translatorFormat, filteredRows)}
                    style={actionButtonStyle(uiScale, !canExportExchange || !selectedLocale)}
                    title={`Export visible localization rows as ${formatLabel}`}
                    type="button"
                >
                    <Download size={14 * uiScale} />
                    <span>Export {formatLabel}</span>
                </button>
                <button
                    className="toolbar-btn"
                    disabled={busy || !ready || !selectedLocale}
                    onClick={() => void draft.handleImportExchange(translatorFormat)}
                    style={actionButtonStyle(uiScale, !selectedLocale)}
                    title={`Review translator ${formatLabel} before applying unsaved locale drafts`}
                    type="button"
                >
                    <Upload size={14 * uiScale} />
                    <span>Import {formatLabel}</span>
                </button>
                <button
                    className="toolbar-btn primary"
                    disabled={busy || !ready || dirtyEntryCount === 0 || !selectedLocale}
                    onClick={() => void handleSave()}
                    style={actionButtonStyle(uiScale, dirtyEntryCount === 0 || !selectedLocale)}
                    title="Save locale"
                    type="button"
                >
                    <Save size={14 * uiScale} />
                    <span>Save Locale</span>
                </button>
            </div>

            <div style={{ color: t.text.faint, fontSize: `${11 * uiScale}px` }}>
                {translatorFormat === 'csv' && 'In CSV, edit the value column and keep the other columns unchanged. Spreadsheet-safe text prefixes are restored on import.'}
                {translatorFormat === 'po' && 'In PO, edit msgstr and keep msgid and msgctxt unchanged. Blank and fuzzy targets are skipped. Add #. Zerith-Empty-Target for a deliberate blank.'}
                {translatorFormat === 'xliff' && 'In XLIFF 2.0, edit the plain-text target. Keep the unit ID and source unchanged, and use one segment per unit.'}
            </div>

            {localeIds.length === 0 ? (
                <div style={{ color: t.text.faint, fontStyle: 'italic' }}>No locale bundle is registered in this project.</div>
            ) : undefined}

            {filteredRows.map(row => {
                const key = toLocalizationEntryKey(row.namespace, row.lineId);
                return <LocalizationEntryRow busy={busy} dirty={Object.hasOwn(draftValues, key)} draftValue={ownLocalizationValue(draftValues, key) ?? row.value} key={key}
                    locale={selectedLocale} onChange={value => handleDraftChange(key, value)} onEditVoice={localeIds.includes(selectedLocale) && row.kind === 'dialogue' && row.reviewStatus !== 'conflict' ? () => setVoiceRequest({ key, owner: resourceOwner }) : undefined}
                    onOpen={location => void openSourceLocation(location)}
                    onReview={() => void draft.handleMarkReviewed([row])} ready={ready} row={row} sourceReady={sourceReady} uiScale={uiScale} />;
            })}

            <ConfirmDialog cancelText="Cancel" confirmText="Apply Drafts" message={draft.jsonReview ? [
                `Import ${draft.jsonReview.fileName} into ${selectedLocale}? ${draft.jsonReview.review.changes.length} of ${draft.jsonReview.review.entries.length} entries change. Nothing is saved until Save Locale.`,
                `${draft.jsonReview.review.untracked} entries lack complete source context; new or changed targets will be untracked. Changed targets require explicit review.`,
                ...draft.jsonReview.review.changes.map(entry => `${entry.namespace}:${entry.lineId}\nCurrent: ${entry.previousValue}\nJSON: ${entry.value}`),
            ].join('\n\n') : ''} onCancel={draft.cancelJsonImport} onConfirm={() => void draft.confirmJsonImport()} open={Boolean(draft.jsonReview)} title="Review JSON import" />
            <ConfirmDialog
                cancelText="Cancel"
                confirmText="Apply Drafts"
                message={exchangeReview ? [
                    `Import ${exchangeReview.fileName} into ${selectedLocale}? ${exchangeReview.review.changes.length} of ${exchangeReview.review.entries.length} entries change. Nothing is saved until Save Locale.`,
                    ...(exchangeReview.skipped ? [`Skipped ${exchangeReview.skipped} ${exchangeReview.skipped === 1 ? 'entry' : 'entries'} without an applicable target.`] : []),
                    ...exchangeReview.review.changes.map(entry => `${entry.namespace}:${entry.lineId}\nCurrent: ${entry.previousValue}\n${reviewLabel}: ${entry.value}`),
                ].join('\n\n') : ''}
                onCancel={draft.cancelExchangeImport}
                onConfirm={() => void draft.confirmExchangeImport()}
                open={Boolean(exchangeReview)}
                title={`Review ${reviewLabel ?? formatLabel} import`}
            />
            <ConfirmDialog
                cancelText="Cancel"
                confirmText="Prune"
                danger
                message={`Remove ${visibleUnusedCount} visible unused locale entr${visibleUnusedCount === 1 ? 'y' : 'ies'} from ${selectedLocale}? This updates the locale JSON file.`}
                onCancel={() => setShowPruneUnusedDialog(false)}
                onConfirm={() => {
                    void draft.handlePrune(filteredRows).then(() => setShowPruneUnusedDialog(false));
                }}
                open={showPruneUnusedDialog}
                title="Prune unused locale entries?"
            />
        </div>
    );
}

async function openSourceLocation(location: LocalizationPanelRowLocation): Promise<void> {
    if (!location.sourcePath) return;

    await openProjectEntry(location.sourcePath, basename(location.sourcePath), { forceView: 'timeline' });
    const editor = useEditorStore.getState();
    editor.setSelectedNodePaths([location.path]);
    editor.setSelectionAnchorPath(location.path);

    if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
        globalThis.dispatchEvent(new globalThis.CustomEvent('zerith:dock-select', { detail: DOCK_PANELS.editor }));
    }
}

function parseInitialLocalizationStatus(status: string | undefined): 'all' | LocalizationPanelRowStatus | undefined {
    switch (status) {
        case 'all':
        case 'missing':
        case 'same':
        case 'translated':
        case 'unused': {
            return status;
        }
        default: {
            return undefined;
        }
    }
}
