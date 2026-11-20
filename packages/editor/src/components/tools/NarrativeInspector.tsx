import type { Engine } from '@zeffuro/zerith-core';

import { registerEngineDisposal } from '@zeffuro/zerith-core';
import { useEffect, useMemo, useRef, useState } from 'react';

import { describeNarrativeOrigin, resolveNarrativeLocation } from '../../services/narrativeDebugModel';
import { captureNarrativeDebugPacket } from '../../services/narrativeDebugPacket';
import { createNarrativeDebugSession, type NarrativeDebugSnapshot } from '../../services/narrativeDebugSession';
import { captureNarrativeSourceBinding, revealNarrativeSource } from '../../services/narrativeSourceReveal';
import { getPreviewSourceGate } from '../../services/previewSourceGate';
import { currentSceneDocument } from '../../services/sceneDocuments/authority';
import { sceneDocumentKey } from '../../services/sceneDocuments/reader';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { editorTheme as t } from '../../theme/editorTheme';
import { toolbarButtonStyle } from '../../theme/styleHelpers';
import { NarrativeReproducerControls } from './NarrativeReproducerControls';

export function NarrativeInspector({ engine, uiScale }: { engine: Engine; uiScale: number }) {
    const [snapshot, setSnapshot] = useState<NarrativeDebugSnapshot>();
    const [status, setStatus] = useState('');
    const documents = useProjectStore(state => state.sceneDocuments);
    const session = useRef<ReturnType<typeof createNarrativeDebugSession> | undefined>(undefined);
    const lifetime = useRef<(() => boolean) | undefined>(undefined);
    const command = snapshot?.command;
    const context = command?.execution;
    useEffect(() => {
        let disposed = false;
        const project = useProjectStore.getState();
        const generation = project.projectGeneration;
        const path = project.projectPath;
        const owns = () => !disposed && useEngineBridgeStore.getState().engine === engine
            && useProjectStore.getState().projectGeneration === generation && useProjectStore.getState().projectPath === path;
        const binding = createNarrativeDebugSession(engine, owns, execution => captureNarrativeSourceBinding(execution, owns));
        const unregisterDisposal = registerEngineDisposal(engine, () => { disposed = true; binding.dispose(); });
        session.current = binding;
        lifetime.current = owns;
        setSnapshot(undefined);
        setStatus('');
        const pull = () => { if (owns()) setSnapshot(binding.pull()); };
        pull();
        const timer = globalThis.setInterval(pull, 250);
        return () => {
            disposed = true;
            unregisterDisposal();
            globalThis.clearInterval(timer);
            binding.dispose();
            if (session.current === binding) session.current = undefined;
            if (lifetime.current === owns) lifetime.current = undefined;
        };
    }, [engine]);
    const source = useMemo(() => command && command.sourceBinding?.current() ? resolveNarrativeLocation(command, { document: file => { const key = sceneDocumentKey(file); const record = Object.hasOwn(documents, key) ? documents[key] : undefined; return currentSceneDocument(file) === record && record?.status === 'settled' ? record.result : undefined; } }) : undefined, [command, documents]);
    useEffect(() => setStatus(''), [command]);
    const reveal = async () => {
        const owner = lifetime.current;
        const requested = snapshot?.command;
        const selected = () => lifetime.current === owner && owner?.() === true && session.current?.pull()?.command === requested;
        try {
            if (!selected() || !requested || getPreviewSourceGate().blocked) throw new Error('Resume a validated preview before revealing its source.');
            const current = await revealNarrativeSource(requested, () => selected() && !getPreviewSourceGate().blocked);
            if (!selected()) return;
            setStatus(`Source ${current.span.start.line}:${current.span.start.column}`);
        } catch (error) { if (lifetime.current === owner && owner?.()) setStatus(error instanceof Error ? error.message : 'Source location is unavailable.'); }
    };
    const copy = async () => {
        const owner = lifetime.current;
        const binding = session.current;
        const owns = () => lifetime.current === owner && owner?.() === true && session.current === binding && !getPreviewSourceGate().blocked;
        try {
            const text = captureNarrativeDebugPacket(engine, owns, binding?.pull()?.trace ?? [], () => binding?.canCopyPresentation() === true);
            await navigator.clipboard.writeText(text);
            if (owns()) setStatus('Copied diagnostic snapshot.');
        } catch (error) { if (lifetime.current === owner && owner?.()) setStatus(error instanceof Error ? error.message : 'Could not copy diagnostic snapshot.'); }
    };
    return <section aria-label="Narrative inspector" style={{ border: `1px solid ${t.border.subtle}`, borderRadius: t.radius.sm, display: 'grid', gap: 6 * uiScale, padding: 8 * uiScale }}>
        <strong>Narrative Inspector</strong>
        <div>Last selected command: {command?.commandType ?? '(none)'}</div>
        {context && <>
            <div>Execution scene: {context.executionScene || '(none)'}</div>
            <div>Origin: {describeNarrativeOrigin(context)}</div>
            <div>Source: {source ? `${source.file}:${source.span.start.line}:${source.span.start.column}` : command?.sourceBinding?.descriptor.file ?? command?.sourceFile ?? 'No verified backing descriptor'}</div>
            <div>Line ID: {command?.lineId ?? '(none)'}</div>
            <div>Occurrence: {context.generation}:{context.occurrence}</div>
            <div>Macro stack: {context.provenance.frames.map(frame => frame.macro).join(' → ') || '(none)'}</div>
            <div>Iterations: {context.provenance.iterations.map(iteration => `${iteration.index}${iteration.value === undefined ? '' : `=${iteration.value}`}`).join(', ') || '(none)'}</div>
        </>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 * uiScale }}>
            <button className="toolbar-btn" disabled={!command} onClick={() => { void reveal(); }} style={toolbarButtonStyle(uiScale, !command)} type="button">Reveal source</button>
            <button className="toolbar-btn" onClick={() => { void copy(); }} style={toolbarButtonStyle(uiScale)} type="button">Copy diagnostic snapshot</button>
            <button className="toolbar-btn" onClick={() => { session.current?.clearTrace(); setSnapshot(session.current?.pull()); }} style={toolbarButtonStyle(uiScale)} type="button">Clear command trace</button>
        </div>
        <NarrativeReproducerControls engine={engine} trace={snapshot?.trace ?? []} uiScale={uiScale} />
        {snapshot?.issue && <div role="status">{snapshot.issue}</div>}
        {status && <div role="status">{status}</div>}
        <details><summary>Recent variable changes ({snapshot?.changes.length ?? 0})</summary>
            {(snapshot?.changes ?? []).map(change => <div key={change.key} style={{ overflowWrap: 'anywhere' }}>{change.key}: {change.before?.slice(0, 240) ?? '(absent)'} → {change.after?.slice(0, 240) ?? '(absent)'}</div>)}
        </details>
        <details><summary>Command trace ({snapshot?.trace.length ?? 0})</summary>
            <p>Selections are recorded before dispatch. A paused or retired selection may not execute.</p>
            {(snapshot?.trace ?? []).toReversed().map(entry => <div key={`${entry.generation}:${entry.occurrence}`} style={{ overflowWrap: 'anywhere' }}>{entry.generation}:{entry.occurrence} · {entry.executionScene} · {entry.commandType ?? 'command'} · {entry.lineId ?? entry.origin.kind}</div>)}
        </details>
    </section>;
}
