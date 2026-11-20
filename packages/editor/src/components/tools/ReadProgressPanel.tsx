import { memo, useEffect, useMemo, useRef, useState } from 'react';

import { createReadAnalyticsCollector, type ReadAnalyticsSnapshot } from '../../services/readProgressAnalyticsCollector';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { editorTheme as t } from '../../theme/editorTheme';
import { toolbarButtonStyle } from '../../theme/styleHelpers';

const PAGE_SIZE = 100;

export const ReadProgressPanel = memo(function ReadProgressPanel({ uiScale }: { uiScale: number }) {
    const [snapshot, setSnapshot] = useState<ReadAnalyticsSnapshot>();
    const [includeLegacy, setIncludeLegacy] = useState(false);
    const [page, setPage] = useState(0);
    const [status, setStatus] = useState('Refresh to collect read progress.');
    const collector = useRef<ReturnType<typeof createReadAnalyticsCollector> | undefined>(undefined);
    useEffect(() => {
        const binding = createReadAnalyticsCollector();
        collector.current = binding;
        const invalidate = () => { setSnapshot(undefined); setStatus('Project or preview changed. Refresh read progress.'); };
        const subscriptions = [useProjectStore.subscribe(invalidate), useEngineBridgeStore.subscribe(invalidate), useWorkbenchStore.subscribe(invalidate)];
        return () => {
            for (const unsubscribe of subscriptions) unsubscribe();
            binding.dispose();
            if (collector.current === binding) collector.current = undefined;
        };
    }, []);
    const refresh = () => {
        try {
            const next = collector.current?.refresh({ includeLegacy });
            setSnapshot(next); setPage(0);
            setStatus(next ? `Collected ${new Date().toLocaleTimeString()}. Refresh to include later reads.` : 'Read progress changed during collection. Refresh again.');
        } catch (error) {
            setSnapshot(undefined);
            setStatus(error instanceof Error ? error.message : 'Read progress is unavailable.');
        }
    };
    const report = snapshot?.report;
    const totals = useMemo(() => {
        if (!report) return;
        const sum = { ambiguous: 0, marked: 0, missing: 0, trackable: 0 };
        for (const unit of report.units) {
            sum.ambiguous += unit.reusedIds; sum.marked += unit.markedIds ?? 0;
            sum.missing += unit.missingIds + unit.invalidIds; sum.trackable += unit.trackableIds;
        }
        return sum;
    }, [report]);
    const unitCount = report?.units.length ?? 0;
    const rows = report?.units.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) ?? [];
    return <section aria-label="Read progress analytics" style={{ border: `1px solid ${t.border.subtle}`, borderRadius: t.radius.sm, display: 'grid', gap: 6 * uiScale, padding: 8 * uiScale }}>
        <strong>Read progress</strong>
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 * uiScale }}>
            <button className="toolbar-btn" onClick={refresh} style={toolbarButtonStyle(uiScale)} type="button">Refresh read progress</button>
            <label><input checked={includeLegacy} onChange={event => { setIncludeLegacy(event.target.checked); setSnapshot(undefined); setStatus('Refresh to collect read progress.'); }} type="checkbox" /> Include legacy observations</label>
        </div>
        <div role="status">{status}</div>
        {snapshot && <>
            <div>Authored markers: {snapshot.authoredStatus}. Source: {snapshot.sourceStatus}.</div>
            <div>The temporary preview scene is excluded. Authored scenes and macros use this project's read progress.</div>
            {snapshot.issues.map((issue, index) => <div key={index} style={{ overflowWrap: 'anywhere' }}>{issue}</div>)}
            <section aria-label="Declared ending observations" style={{ display: 'grid', gap: 6 * uiScale }}>
                <strong>Declared endings</strong>
                <div>Configuration: {snapshot.declaredRoutes.configuration}{snapshot.declaredRoutes.configuration === 'ready' ? ` · ${snapshot.declaredRoutes.declaredCount} declarations` : ''}</div>
                <div>Markers accumulate across playthroughs.</div>
                {snapshot.declaredRoutes.issues.map((issue, index) => <div key={index} style={{ overflowWrap: 'anywhere' }}>{issue}</div>)}
                {snapshot.declaredRoutes.routes.map(route => <article aria-label={route.label} key={route.id} style={{ borderTop: `1px solid ${t.border.subtle}`, overflowWrap: 'anywhere', paddingTop: 4 * uiScale }}>
                    <strong>{route.label}</strong>
                    <div>Ending: {route.endingObservation.replaceAll('-', ' ')}</div>
                    <div>Required markers: {route.requirements.observed} / {route.requirements.total} · {route.requirements.status.replaceAll('-', ' ')}</div>
                    <small>{route.ending.unit.kind}: {route.ending.unit.name} / {route.ending.lineId}</small>
                </article>)}
            </section>
        </>}
        {report && totals && <>
            <div>Observed: {report.authored.available ? totals.marked : 'unavailable'} / {totals.trackable} trackable IDs · {totals.missing} missing or invalid IDs · {totals.ambiguous} reused IDs</div>
            <div style={{ overflowX: 'auto' }}><table style={{ borderCollapse: 'collapse', textAlign: 'left', width: '100%' }}>
                <caption>Authored read coverage ({unitCount} units)</caption>
                <thead><tr><th>Unit</th><th>Observed</th><th>Trackable IDs</th><th>Missing / invalid</th><th>Reused IDs</th></tr></thead>
                <tbody>{rows.map((unit, index) => <tr key={`${page}:${index}`}>
                    <td style={{ overflowWrap: 'anywhere' }}>{unit.kind}: {unit.name}</td>
                    <td>{unit.markedIds ?? 'unavailable'}</td><td>{unit.trackableIds}</td>
                    <td>{unit.missingIds + unit.invalidIds}</td><td>{unit.reusedIds}</td>
                </tr>)}</tbody>
            </table></div>
            {unitCount > PAGE_SIZE && <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 * uiScale }}>
                <button className="toolbar-btn" disabled={page === 0} onClick={() => setPage(value => value - 1)} style={toolbarButtonStyle(uiScale, page === 0)} type="button">Previous units</button>
                <span>{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, unitCount)} of {unitCount}</span>
                <button className="toolbar-btn" disabled={(page + 1) * PAGE_SIZE >= unitCount} onClick={() => setPage(value => value + 1)} style={toolbarButtonStyle(uiScale, (page + 1) * PAGE_SIZE >= unitCount)} type="button">Next units</button>
            </div>}
            <details><summary>Unmatched and ambiguous observations</summary>
                <div>Unmatched authored markers: {report.authored.unmatched.length}</div>
                <div>Ambiguous authored markers: {report.authored.ambiguous.length}</div>
                <div>Unavailable authored markers: {report.authored.unavailable.length}</div>
                <div>Invalid stored markers: {report.invalidMarkers}</div>
                <div>Opaque commands: {report.opaqueCommands}</div>
                <div>Procedural read history: {report.unknown.available ? report.unknown.observations : 'unavailable'}</div>
            </details>
            {includeLegacy && <div>Legacy observations: {report.legacy.available ? report.legacy.observations.length : 'unavailable'}; unattributed: {report.legacy.unattributed.length}. Legacy observations do not mark authored lines.</div>}
            {report.issues.map((issue, index) => <div key={index} style={{ overflowWrap: 'anywhere' }}>{issue}</div>)}
        </>}
    </section>;
});
