import type { Engine } from '@zeffuro/zerith-core';

import { useEffect, useRef, useState } from 'react';

import type { NarrativeTraceEntry } from '../../services/narrativeDebugSession';

import { createNarrativeReproducerSession, NARRATIVE_REPRODUCER_LIMIT } from '../../services/narrativeReproducer';
import { editorTheme as t } from '../../theme/editorTheme';
import { minimumInteractiveTargetSize, styles, toolbarButtonStyle } from '../../theme/styleHelpers';

export function NarrativeReproducerControls({ engine, trace, uiScale }: { engine: Engine; trace: readonly NarrativeTraceEntry[]; uiScale: number }) {
    const session = useRef<ReturnType<typeof createNarrativeReproducerSession> | undefined>(undefined);
    const request = useRef<object | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [text, setText] = useState('');
    useEffect(() => {
        const binding = createNarrativeReproducerSession(engine);
        session.current = binding;
        setBusy(false); setStatus(''); setText('');
        return () => { request.current = undefined; session.current = undefined; binding.dispose(); };
    }, [engine]);

    const run = async (kind: 'copy' | 'restore') => {
        const binding = session.current;
        if (!binding || request.current) return;
        const selected = {};
        request.current = selected;
        setBusy(true);
        setStatus(kind === 'copy' ? 'Preparing preview snapshot…' : 'Checking preview snapshot…');
        try {
            await (kind === 'copy' ? binding.copy(trace, value => navigator.clipboard.writeText(value)) : binding.restore(text));
            if (request.current === selected) setStatus(kind === 'copy' ? 'Preview snapshot copied.' : 'Preview snapshot restored.');
        } catch (error) {
            if (request.current === selected) setStatus(error instanceof Error ? error.message : 'Preview snapshot request failed.');
        } finally {
            if (request.current === selected) { request.current = undefined; setBusy(false); }
        }
    };
    const cancel = () => {
        request.current = undefined;
        session.current?.cancel();
        setBusy(false);
        setStatus('');
    };

    return <div aria-label="Preview snapshot" role="group" style={{ display: 'grid', gap: 6 * uiScale, minWidth: 0 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 * uiScale }}>
            <button className="toolbar-btn" disabled={busy} onClick={() => { void run('copy'); }} style={toolbarButtonStyle(uiScale, busy)}
                title="Copy the current dialogue or choice and its story state" type="button">Copy preview snapshot</button>
            {busy && <button className="toolbar-btn" onClick={cancel} style={toolbarButtonStyle(uiScale)} type="button">Cancel snapshot request</button>}
        </div>
        <details>
            <summary>Restore preview snapshot</summary>
            <form onSubmit={event => { event.preventDefault(); void run('restore'); }} style={{ display: 'grid', gap: 6 * uiScale, minWidth: 0, paddingBlockStart: 6 * uiScale }}>
                <label style={{ display: 'grid', gap: 4 * uiScale, minWidth: 0 }}>Paste a preview snapshot
                    <textarea autoComplete="off" maxLength={NARRATIVE_REPRODUCER_LIMIT} onChange={event => { cancel(); setText(event.target.value); }}
                        rows={3} spellCheck={false} style={{ ...styles.input(uiScale), boxSizing: 'border-box', fontFamily: 'inherit', maxWidth: '100%', minHeight: minimumInteractiveTargetSize(uiScale), minWidth: 0, outline: undefined, resize: 'vertical' }} value={text} />
                </label>
                <div style={{ color: t.text.muted }}>Open the matching saved project and scene first. Restoring returns the preview to the captured dialogue or choice.</div>
                <div><button className="toolbar-btn" disabled={busy || !text} style={toolbarButtonStyle(uiScale, busy || !text)} type="submit">Restore to preview</button></div>
            </form>
        </details>
        {status && <div role="status" style={{ overflowWrap: 'anywhere' }}>{status}</div>}
    </div>;
}
