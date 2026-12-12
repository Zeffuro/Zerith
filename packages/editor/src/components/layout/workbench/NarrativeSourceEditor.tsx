import type * as Monaco from 'monaco-editor';

import Editor from '@monaco-editor/react';
import { useEffect, useState } from 'react';

import type { NarrativeSourceSnapshot } from '../../../services/narrativeSourceReveal';

import { editorTheme as t } from '../../../theme/editorTheme';
import { zerithMonacoTheme } from '../../../theme/monacoTheme';

export function NarrativeSourceEditor({ snapshot }: { snapshot: NarrativeSourceSnapshot }) {
    const [current, setCurrent] = useState(() => snapshot.current());
    const [binding, setBinding] = useState<{ editor: Monaco.editor.IStandaloneCodeEditor; revision: number }>();
    const editor = binding?.revision === snapshot.revision ? binding.editor : undefined;
    useEffect(() => {
        const refresh = () => setCurrent(snapshot.current());
        refresh();
        const timer = globalThis.setInterval(refresh, 150);
        return () => globalThis.clearInterval(timer);
    }, [snapshot]);
    useEffect(() => {
        const model = editor?.getModel();
        if (!current || !snapshot.current() || !editor || !model || model.isDisposed() || model.getValue() !== snapshot.location.text) return;
        const start = model.getPositionAt(snapshot.location.span.start.offset);
        const end = model.getPositionAt(snapshot.location.span.end.offset);
        if (!snapshot.current() || editor.getModel() !== model) return;
        editor.setSelection({ endColumn: end.column, endLineNumber: end.lineNumber, startColumn: start.column, startLineNumber: start.lineNumber });
        editor.revealPositionInCenter(start);
    }, [current, editor, snapshot]);
    return <section aria-label="Verified narrative source" onKeyDownCapture={event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); event.stopPropagation(); }
    }} style={{ background: t.bg.app, display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%', padding: 8 }}>
        <div role="status">{current && snapshot.current() ? 'Verified source snapshot — read-only' : 'Stale source snapshot — reveal the selected command again'}<br />{snapshot.location.file}</div>
        <Editor defaultLanguage="json" height="100%" key={snapshot.revision} onMount={editor => setBinding({ editor, revision: snapshot.revision })}
            options={{ ariaLabel: 'Verified narrative source', automaticLayout: true, domReadOnly: true, readOnly: true, tabFocusMode: true, wordWrap: 'on' }}
            path={`zerith-debug-source://source/${encodeURIComponent(snapshot.location.file)}`} theme={zerithMonacoTheme} value={snapshot.location.text} />
    </section>;
}
