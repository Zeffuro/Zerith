import { ExternalLink } from 'lucide-react';

import type { LocalizationPanelRow, LocalizationPanelRowLocation } from './localizationPanelModel';

import { editorTheme as t } from '../../theme/editorTheme';
import { actionButtonStyle, comparisonColumnStyle, comparisonGridStyle, comparisonLabelStyle, formatLocalizationRowKind,
    locationButtonStyle, locationListStyle, rowHeaderStyle, rowStyle, sourceTextStyle, statusBadgeStyle, textareaStyle } from './LocalizationPanelPresentation';
import { canReviewLocalizationRow } from './localizationReview';
import { localizationTextLength } from './localizationSourceHash';

export function LocalizationEntryRow({ busy, dirty, draftValue, locale, onChange, onEditVoice, onOpen, onReview, ready, row, sourceReady, uiScale }: {
    busy: boolean; dirty: boolean; draftValue: string; locale: string; onChange: (value: string) => void;
    onEditVoice?: () => void;
    onOpen: (location: LocalizationPanelRowLocation) => void; onReview: () => void; ready: boolean; row: LocalizationPanelRow; sourceReady: boolean; uiScale: number;
}) {
    const conflict = row.reviewStatus === 'conflict';
    const targetLength = localizationTextLength(draftValue);
    const variants = row.sources ?? [];
    return <div style={rowStyle(uiScale)}>
        <div style={rowHeaderStyle(uiScale)}>
            <div style={{ minWidth: 0 }}>
                <div style={{ color: t.text.primary, fontWeight: 700, overflowWrap: 'anywhere' }}>{row.lineId}</div>
                <div style={{ color: t.text.faint, fontSize: `${11 * uiScale}px`, overflowWrap: 'anywhere' }}>{row.namespace} - {formatLocalizationRowKind(row.kind)}</div>
                <div>{row.units?.join(' · ')}</div>
                {row.speakers?.length ? <div>Speakers: {row.speakers.join(', ')}</div> : undefined}
                {row.tags?.length ? <div>Tags: {row.tags.join(', ')}</div> : undefined}
            </div>
            <div><span style={statusBadgeStyle(row.status === 'missing' && row.hasTranslation ? 'translated' : row.status, uiScale)}>{row.status === 'missing' && row.hasTranslation ? 'empty' : row.status}</span> <span>{row.reviewStatus ?? 'untracked'}</span></div>
        </div>
        {conflict ? <div role="alert" style={{ color: t.accent.red }}>Conflicting source texts share this namespace and ID. Assign distinct IDs or align the source before editing or reviewing this translation.</div> : undefined}
        <div style={comparisonGridStyle(uiScale)}>
            <div style={comparisonColumnStyle(uiScale)}>
                <span style={comparisonLabelStyle(uiScale)}>Source</span>
                {variants.length > 0 ? variants.map(source => <div key={source.hash}>
                    {conflict ? <strong>{formatLocalizationRowKind(source.kind)}</strong> : undefined}
                    <div style={sourceTextStyle(uiScale)}>{source.text}</div>
                    <span title="Counts the authored text, including markup and placeholders.">{localizationTextLength(source.text).count} {localizationTextLength(source.text).unit}</span>
                    {source.occurrences.map((occurrence, index) => <div key={JSON.stringify([occurrence.unitKind, occurrence.unitName, occurrence.path, occurrence.optionIndex, index])} style={{ color: t.text.faint, fontSize: `${10 * uiScale}px` }}>
                        {occurrence.unitKind} {occurrence.unitName} @ {occurrence.path.join('.')}{occurrence.optionIndex === undefined ? '' : ` option ${occurrence.optionIndex + 1}`}
                        {occurrence.before === undefined ? undefined : <div>Before: {occurrence.before}</div>}
                        {occurrence.after === undefined ? undefined : <div>After: {occurrence.after}</div>}
                    </div>)}
                </div>) : <div style={sourceTextStyle(uiScale)}>{row.status === 'unused' ? 'Unused locale entry; no matching source line was found.' : row.sourceText}</div>}
            </div>
            <div style={comparisonColumnStyle(uiScale)}>
                <span style={comparisonLabelStyle(uiScale)}>{locale || 'Locale'}</span>
                <div style={sourceTextStyle(uiScale)}>{draftValue || (row.hasTranslation ? 'Empty translation' : 'Missing locale entry')}</div>
                <span title="Counts literal translation text, including markup and placeholders.">{targetLength.count} {targetLength.unit}</span>
            </div>
        </div>
        <textarea aria-label={`Translation ${row.namespace}:${row.lineId}`} disabled={!ready || conflict} onChange={event => onChange(event.currentTarget.value)} rows={3} style={textareaStyle(uiScale, dirty)} value={draftValue} />
        <div style={locationListStyle(uiScale)}>
            <button className="toolbar-btn" disabled={!ready || !sourceReady || busy || !canReviewLocalizationRow(row)} onClick={onReview} style={actionButtonStyle(uiScale, !sourceReady || !canReviewLocalizationRow(row))} type="button">Mark Reviewed</button>
            {onEditVoice && <button aria-label={`Edit voice ${row.namespace}:${row.lineId}`} className="toolbar-btn" onClick={onEditVoice} style={actionButtonStyle(uiScale, false)} type="button">Edit voice</button>}
            {row.locations.filter(location => location.sourcePath).slice(0, 3).map((location, index) => <button className="toolbar-btn" key={JSON.stringify([location.sceneName, location.path, index])} onClick={() => onOpen(location)} style={locationButtonStyle(uiScale)} title="Open source command" type="button">
                <ExternalLink size={12 * uiScale} /><span>{location.sceneName} @ {location.path.join('.')}</span>
            </button>)}
            {row.locations.length > 3 ? <span style={{ color: t.text.faint }}>+{row.locations.length - 3} more</span> : undefined}
        </div>
    </div>;
}
