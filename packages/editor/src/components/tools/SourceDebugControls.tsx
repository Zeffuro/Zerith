import type { Engine, RuntimeCheckpointHandle } from '@zeffuro/zerith-core';
import type { CSSProperties } from 'react';

import { useEffect, useId, useMemo, useRef, useState } from 'react';

import type { DebugSourceTarget } from '../../services/debugSourceTargets';
import type { SourceDebugSnapshot } from '../../services/sourceDebugController';

import { getSourceDebugController } from '../../services/sourceDebugController';
import { editorTheme as t } from '../../theme/editorTheme';
import { toolbarButtonStyle } from '../../theme/styleHelpers';

const PAGE_SIZE = 100;

export function SourceDebugControls({ engine, uiScale }: { engine: Engine; uiScale: number }) {
    const controller = useMemo(() => getSourceDebugController(engine), [engine]);
    const [observed, setObserved] = useState(() => ({ engine, snapshot: controller.getSnapshot() }));
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(0);
    const [scene, setScene] = useState('');
    const [checkpointHandle, setCheckpointHandle] = useState<RuntimeCheckpointHandle>();
    const [targetKey, setTargetKey] = useState('');
    const [persistent, setPersistent] = useState(false);
    const [issue, setIssue] = useState('');
    const lifetime = useRef<object | undefined>(undefined);
    const group = useId();
    const snapshot: SourceDebugSnapshot = observed.engine === engine ? observed.snapshot : controller.getSnapshot();
    useEffect(() => {
        const owner = {};
        lifetime.current = owner;
        setIssue(''); setScene(''); setCheckpointHandle(undefined); setTargetKey('');
        const pull = () => { if (lifetime.current === owner) setObserved({ engine, snapshot: controller.pull() }); };
        pull();
        const timer = globalThis.setInterval(pull, 250);
        return () => {
            globalThis.clearInterval(timer);
            if (lifetime.current === owner) lifetime.current = undefined;
        };
    }, [controller, engine]);
    const checkpoint = snapshot.checkpoints.find(entry => entry.handle === checkpointHandle);
    const selectedScene = snapshot.scenes.includes(scene) ? scene : '';
    const sync = () => { setObserved({ engine, snapshot: controller.getSnapshot() }); };
    const run = async () => {
        const owner = lifetime.current;
        setIssue('');
        try {
            const pending = checkpoint ? controller.runCheckpoint(checkpoint.handle, targetKey, !persistent) : controller.runScene(selectedScene, targetKey, !persistent);
            sync(); await pending;
        }
        catch { if (lifetime.current === owner) setIssue('Could not start the selected run. Refresh the current project targets.'); }
        finally { if (owner && lifetime.current === owner) sync(); }
    };
    const invoke = (action: () => unknown) => {
        setIssue('');
        try { action(); }
        catch { setIssue('The debugger action is unavailable. Refresh the current project targets.'); }
        sync();
    };
    const needle = query.trim().toLocaleLowerCase();
    const matches = snapshot.targets.filter(target => !needle || describeTarget(target).toLocaleLowerCase().includes(needle));
    const pages = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    const currentPage = Math.min(page, pages - 1);
    const visible = matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
    const selected = snapshot.targets.find(target => target.key === targetKey);
    const loading = snapshot.phase === 'loading';
    const stopped = snapshot.phase === 'held' || snapshot.phase === 'source-stale';
    const canRun = !loading && !!selected && (!!selectedScene || (!stopped && !!checkpoint));
    const field: CSSProperties = { background: t.bg.input, border: `1px solid ${t.border.input}`, borderRadius: t.radius.sm, boxSizing: 'border-box', color: t.text.normal, font: 'inherit', minWidth: 0, padding: 5 * uiScale, width: '100%' };
    const row: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 6 * uiScale };
    return <section aria-label="Source debugger" style={{ border: `1px solid ${t.border.subtle}`, borderRadius: t.radius.sm, display: 'grid', gap: 7 * uiScale, padding: 8 * uiScale }}>
        <div style={row}>
            <strong>Source Debugger</strong>
            <button className="toolbar-btn" disabled={loading} onClick={() => invoke(() => controller.inspect())} style={toolbarButtonStyle(uiScale, loading)} type="button">Refresh project targets</button>
        </div>
        <div style={{ color: t.text.muted }}>Choose a scene entry or a live checkpoint. Dialogue and choices wait for input. No earlier playthrough state is inferred.</div>
        <label style={{ display: 'grid', gap: 4 * uiScale }}>Scene entry
            <select aria-label="Debugger scene entry" disabled={loading} onChange={event => { setScene(event.target.value); setCheckpointHandle(undefined); }} style={field} value={selectedScene}>
                <option value="">Choose a scene entry</option>
                {snapshot.scenes.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
        </label>
        <label style={{ display: 'grid', gap: 4 * uiScale }}>Live checkpoint
            <select aria-label="Debugger live checkpoint" disabled={loading || stopped || snapshot.checkpoints.length === 0}
                onChange={event => { setCheckpointHandle(snapshot.checkpoints.find(entry => entry.key === event.target.value)?.handle); setScene(''); }} style={field} value={checkpoint?.key ?? ''}>
                <option value="">{snapshot.checkpoints.length > 0 ? 'Choose a live checkpoint' : 'No live checkpoints'}</option>
                {snapshot.checkpoints.map(({ key, metadata }, index) => <option key={key} value={key}>{index + 1}. {metadata.scene}{metadata.text ? ` · ${metadata.text}` : ''}</option>)}
            </select>
        </label>
        <label style={{ display: 'grid', gap: 4 * uiScale }}>Find an exact source target
            <input aria-label="Find exact source target" onChange={event => { setQuery(event.target.value); setPage(0); }} placeholder="Scene, macro, label or line ID" style={field} type="search" value={query} />
        </label>
        <div aria-label="Exact source targets" role="radiogroup" style={{ display: 'grid', gap: 4 * uiScale, maxHeight: 180 * uiScale, overflow: 'auto' }}>
            {visible.map(target => <label key={target.key} style={{ alignItems: 'start', display: 'flex', gap: 5 * uiScale, overflowWrap: 'anywhere' }}>
                <input checked={selected?.key === target.key} disabled={loading} name={group} onChange={() => setTargetKey(target.key)} type="radio" value={target.key} />
                <span>{describeTarget(target)}</span>
            </label>)}
            {visible.length === 0 && <div style={{ color: t.text.faint }}>{snapshot.targets.length === 0 ? 'Refresh project targets to list unique labels and stable dialogue line IDs.' : 'No exact targets match this search.'}</div>}
        </div>
        <div style={row}>
            <button className="toolbar-btn" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} style={toolbarButtonStyle(uiScale, currentPage === 0)} type="button">Previous targets</button>
            <span>{matches.length === 0 ? '0 targets' : `${currentPage * PAGE_SIZE + 1}–${Math.min((currentPage + 1) * PAGE_SIZE, matches.length)} of ${matches.length} targets`}</span>
            <button className="toolbar-btn" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)} style={toolbarButtonStyle(uiScale, currentPage + 1 >= pages)} type="button">Next targets</button>
        </div>
        <div style={{ overflowWrap: 'anywhere' }}>Selected target: {selected ? describeTarget(selected) : '(choose an exact target)'}</div>
        <label style={{ ...row, alignItems: 'start', flexWrap: 'nowrap' }}><input checked={persistent} disabled={loading} onChange={event => setPersistent(event.target.checked)} type="checkbox" /><span>Keep breakpoint armed after Continue for the next scene run</span></label>
        <div style={row}>
            <button className="toolbar-btn" disabled={!canRun} onClick={() => { void run(); }} style={toolbarButtonStyle(uiScale, !canRun)} type="button">Run to target</button>
            <button className="toolbar-btn" disabled={loading || !selected} onClick={() => invoke(() => controller.armCurrent(targetKey))} style={toolbarButtonStyle(uiScale, loading || !selected)} title="Arm the exact target for the current playback without restarting a scene" type="button">Arm current playback</button>
            <button className="toolbar-btn" disabled={!stopped} onClick={() => invoke(() => controller.continue())} style={toolbarButtonStyle(uiScale, !stopped)} type="button">Continue debugger</button>
            <button className="toolbar-btn" disabled={!snapshot.active} onClick={() => invoke(() => controller.cancel())} style={toolbarButtonStyle(uiScale, !snapshot.active)} type="button">Cancel debugger</button>
        </div>
        <div style={{ color: t.text.muted }}>Run to target stops once by default. Arm current playback keeps a breakpoint in the current run.</div>
        <div aria-live="polite" role="status" style={{ overflowWrap: 'anywhere' }}>{issue || snapshot.status} · {snapshot.commands} commands · {snapshot.phase}</div>
        {snapshot.selected?.target && <div style={{ overflowWrap: 'anywhere' }}>Breakpoint: {describeTarget(snapshot.selected.target)}</div>}
    </section>;
}

function describeTarget(target: DebugSourceTarget): string {
    return `${target.unit.kind} ${target.unit.name} · ${target.selector.kind === 'lineId' ? 'line ID' : 'label'} ${target.selector.value} · ${target.path.join(' › ')}`;
}
