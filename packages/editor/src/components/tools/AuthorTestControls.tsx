import type { Engine, NativeShownChoice, NativeShownChoiceOption } from '@zeffuro/zerith-core';
import type { CSSProperties, FormEvent } from 'react';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import { getAuthorTestSession } from '../../services/authorTestSession';
import { editorTheme as t } from '../../theme/editorTheme';
import { minimumInteractiveTargetSize, styles, toolbarButtonStyle } from '../../theme/styleHelpers';

export function AuthorTestControls({ engine, uiScale }: { engine: Engine; uiScale: number }) {
    const session = useMemo(() => getAuthorTestSession(engine), [engine]);
    const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
    const [key, setKey] = useState('');
    const [value, setValue] = useState('');
    const [issue, setIssue] = useState('');
    const [selection, setSelection] = useState<{ choice: NativeShownChoice; option: NativeShownChoiceOption }>();
    useEffect(() => {
        setKey(''); setValue(''); setIssue(''); setSelection(undefined);
        session.refresh();
        const timer = globalThis.setInterval(session.refresh, 250);
        return () => globalThis.clearInterval(timer);
    }, [session]);

    const shown = snapshot.shownChoice;
    const option = selection?.choice === shown ? selection?.option : undefined;
    const field: CSSProperties = { ...styles.input(uiScale), boxSizing: 'border-box', fontFamily: 'inherit', minHeight: minimumInteractiveTargetSize(uiScale), minWidth: 0, outline: undefined };
    const row: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 6 * uiScale };
    const label: CSSProperties = { display: 'grid', gap: 4 * uiScale, minWidth: 0 };
    const save = (event: FormEvent) => {
        event.preventDefault();
        let parsed: unknown;
        try { parsed = JSON.parse(value); }
        catch { setIssue('Enter a valid JSON value. Use double quotes for text.'); return; }
        setIssue('');
        session.setVariable(key, parsed);
    };
    const toggle = () => {
        setIssue(''); setSelection(undefined);
        if (snapshot.enabled) session.disable();
        else session.enable();
    };

    return <section aria-label="Author test mode" style={{ border: `1px solid ${t.border.subtle}`, borderRadius: t.radius.sm, display: 'grid', gap: 7 * uiScale, padding: 8 * uiScale }}>
        <div style={row}>
            <strong>Author Test Mode</strong>
            <button className="toolbar-btn" disabled={snapshot.retired} onClick={toggle} style={toolbarButtonStyle(uiScale, snapshot.retired)} type="button">{snapshot.enabled ? 'Disable author test mode' : 'Enable author test mode'}</button>
        </div>
        <div style={{ color: t.text.muted }}>Override narrative variables and select shown choices in the live preview. Disabling the mode leaves applied changes in the session.</div>
        {snapshot.enabled && <>
            <form onSubmit={save} style={label}>
                <label style={label}>Variable name
                    <input autoComplete="off" maxLength={256} onChange={event => { setKey(event.target.value); setIssue(''); }} style={field} value={key} />
                </label>
                <label style={label}>JSON value
                    <textarea maxLength={32 * 1024} onChange={event => { setValue(event.target.value); setIssue(''); }} rows={2} style={{ ...field, resize: 'vertical' }} value={value} />
                </label>
                <div style={row}>
                    <button className="toolbar-btn" disabled={!key || !value} style={toolbarButtonStyle(uiScale, !key || !value)} type="submit">Set variable</button>
                    <button className="toolbar-btn" disabled={!key} onClick={() => { setIssue(''); session.removeVariable(key); }} style={toolbarButtonStyle(uiScale, !key)} type="button">Remove variable</button>
                </div>
            </form>
            <label style={label}>Shown choice
                <select disabled={!shown} onChange={event => {
                    const next = shown?.options.find(item => String(item.index) === event.target.value);
                    setSelection(shown && next ? { choice: shown, option: next } : undefined);
                    setIssue('');
                }} style={field} value={option?.index ?? ''}>
                    <option value="">{shown ? 'Choose a shown option' : 'No verified choice is shown'}</option>
                    {shown?.options.map(item => <option key={item.index} value={item.index}>{item.index + 1}. {item.label}</option>)}
                </select>
            </label>
            <div style={row}>
                <button className="toolbar-btn" disabled={!option} onClick={() => {
                    setIssue(''); setSelection(undefined);
                    if (shown && option) session.forceChoice(shown, option);
                }} style={toolbarButtonStyle(uiScale, !option)} type="button">Force selected option</button>
            </div>
        </>}
        <div role="status" style={{ overflowWrap: 'anywhere' }}>{issue || snapshot.status}</div>
        {snapshot.modified && <details>
            <summary>Preview session actions ({snapshot.actions.length})</summary>
            <ol style={{ marginBlock: 4 * uiScale, overflowWrap: 'anywhere', paddingInlineStart: 24 * uiScale }}>
                {snapshot.actions.map(action => <li key={action.sequence}>{action.kind === 'variable'
                    ? `${action.key} · ${action.before.present ? JSON.stringify(action.before.value).slice(0, 240) : '(absent)'} → ${action.after.present ? JSON.stringify(action.after.value).slice(0, 240) : '(absent)'}`
                    : `${action.option.index + 1}. ${action.option.label} · ${action.outcome}`}</li>)}
            </ol>
        </details>}
    </section>;
}
