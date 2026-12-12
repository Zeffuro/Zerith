import type * as Monaco from 'monaco-editor';

import Editor, { type OnMount } from '@monaco-editor/react';
import { type RefObject, useEffect, useRef, useState } from 'react';

import { currentSceneDocument, sceneDocumentHistoryAvailable, travelSceneDocumentHistory } from '../../../services/sceneDocuments/authority';
import { flushSceneDocument, sceneDocumentEpoch } from '../../../services/sceneDocuments/compilation';
import { queueSceneDocumentText } from '../../../services/sceneDocuments/drafts';
import { closeSceneDocumentHistoryGroup } from '../../../services/sceneDocuments/history';
import { formatSceneDocumentErrors, isWriterScenePath, sceneDocumentModelPath } from '../../../services/sceneDocuments/reader';
import { saveWriterSceneDocument } from '../../../services/sceneDocuments/save';
import { useProjectStore, useScriptStore } from '../../../store/storeBootstrap';
import { useEditorStore } from '../../../store/useEditorStore';
import { useWorkbenchStore } from '../../../store/useWorkbenchStore';
import { editorTheme as t } from '../../../theme/editorTheme';
import { zerithMonacoTheme } from '../../../theme/monacoTheme';
import { codeEditorTabHint } from './codeEditorTabHint';
import { acquireSceneSourceCompletionContext } from './sceneSourceCompletionContext';
import { acquireSceneSourceHistory, mapSceneSourceHistoryOffset } from './sceneSourceHistory';
import { acquireSceneSourceLanguage, sceneSourceLanguage, sourceCommandAtOffset, sourceCommandRange, updateSceneSourceMarkers } from './sceneSourceMonaco';

type SourceBinding = { editor: Monaco.editor.IStandaloneCodeEditor; monaco: typeof Monaco };

export function SceneSourceEditor({ hidden, surfaceReference, uiScale }: { hidden: boolean; surfaceReference: RefObject<HTMLDivElement | null>; uiScale: number }) {
    const tab = useWorkbenchStore(state => state.activeTab());
    const generation = useProjectStore(state => state.projectGeneration);
    const selectedPath = useScriptStore(state => state.selectedNodePath);
    const [binding, setBinding] = useState<SourceBinding>();
    const bindingReference = useRef<SourceBinding | undefined>(undefined);
    const disposables = useRef<Monaco.IDisposable[]>([]);
    const cursorPath = useRef<string | undefined>(undefined);
    const revealing = useRef(false);
    const composing = useRef(false);
    const isolatedEdit = useRef(false);
    const synchronizing = useRef(false);
    const historyControl = useRef<((direction: 'redo' | 'undo') => void) | undefined>(undefined);
    useProjectStore(state => state.sceneDocuments);
    const document = tab ? currentSceneDocument(tab.path) : undefined;
    const epoch = tab ? sceneDocumentEpoch(tab.path) : 0;
    useEffect(() => () => {
        bindingReference.current = undefined;
        for (const disposable of disposables.current.splice(0).toReversed()) disposable.dispose();
    }, []);
    useEffect(() => {
        const model = binding?.editor.getModel();
        if (hidden || !binding || !model || model.isDisposed()) return;
        updateSceneSourceMarkers(binding.monaco, model, document?.result);
        if (!selectedPath || !document?.result?.success || model.getValue() !== document.text) return;
        const signature = JSON.stringify(selectedPath);
        if (cursorPath.current === signature) return;
        const span = sourceCommandRange(document.result, selectedPath);
        if (!span) return;
        const start = model.getPositionAt(span.start.offset);
        const end = model.getPositionAt(span.end.offset);
        cursorPath.current = signature;
        revealing.current = true;
        try { binding.editor.setSelection({ endColumn: end.column, endLineNumber: end.lineNumber, startColumn: start.column, startLineNumber: start.lineNumber }); }
        finally { revealing.current = false; }
        binding.editor.revealPositionInCenterIfOutsideViewport(start);
    }, [binding, document, hidden, selectedPath]);
    if (!tab) return;
    const isolateNextEdit = () => { closeSceneDocumentHistoryGroup(tab.path); isolatedEdit.current = true; };
    const error = document?.result && !document.result.success ? formatSceneDocumentErrors(document.result) : (document?.status === 'unavailable' ? document.message : undefined);
    return (
        <div data-writer-ready={binding ? '' : undefined} hidden={hidden} inert={hidden} onCutCapture={isolateNextEdit} onDropCapture={isolateNextEdit} onPasteCapture={isolateNextEdit} ref={surfaceReference} style={{ background: t.bg.app, display: hidden ? 'none' : 'grid', gridTemplateRows: error ? 'auto auto 1fr' : 'auto 1fr', height: '100%', padding: `${8 * uiScale}px` }}>
            <div style={{ paddingBottom: `${8 * uiScale}px` }}>
                <div role="status" style={{ color: t.text.primary }}>Source: {tab.title}{document?.status === 'pending' ? ' — Checking…' : ''}</div>
                <small style={{ color: t.text.muted }}>{codeEditorTabHint}</small>
            </div>
            {error && <div role="alert" style={{ color: t.accent.red, paddingBottom: 8, whiteSpace: 'pre-wrap' }}>{error}</div>}
            <Editor
                defaultLanguage="plaintext"
                height="100%"
                onChange={(value = '', event) => {
                    if (synchronizing.current || surfaceReference.current?.hidden !== false) return;
                    if (useProjectStore.getState().projectGeneration !== generation || useWorkbenchStore.getState().activeTabId !== tab.id
                        || sceneDocumentEpoch(tab.path) !== epoch || bindingReference.current?.editor.getModel()?.getValue() !== value) return;
                    if (event.isUndoing || event.isRedoing) { historyControl.current?.(event.isUndoing ? 'undo' : 'redo'); return; }
                    const isolated = isolatedEdit.current || (!composing.current && (event.changes.length !== 1 || event.changes[0].text.length > 1));
                    isolatedEdit.current = false;
                    try { queueSceneDocumentText(tab.path, value, isolated ? 'isolated' : (composing.current ? 'composition' : 'typing')); }
                    catch (error) { report(error); }
                }}
                onMount={((editor: Monaco.editor.IStandaloneCodeEditor, monaco: typeof Monaco) => {
                    bindingReference.current = { editor, monaco };
                    const language = acquireSceneSourceLanguage(monaco);
                    const model = editor.getModel();
                    const ownsModel = () => surfaceReference.current?.hidden === false && model && !model.isDisposed() && editor.getModel() === model
                        && model.uri.toString() === monaco.Uri.parse(sceneDocumentModelPath(tab.path)).toString()
                        && useProjectStore.getState().projectGeneration === generation && sceneDocumentEpoch(tab.path) === epoch
                        && useWorkbenchStore.getState().activeTabId === tab.id;
                    if (model) disposables.current.push(acquireSceneSourceCompletionContext(model, {
                        epoch, owns: () => !!ownsModel(), projectGeneration: generation,
                        read: () => {
                            const project = useProjectStore.getState();
                            return { epoch: sceneDocumentEpoch(tab.path), macros: Object.keys(project.macros), projectGeneration: project.projectGeneration,
                                scenes: Object.keys(project.manifest?.scenes ?? project.scenes), speakers: Object.keys(project.characters) };
                        },
                    }));
                    let historySelection: { anchor: number; position: number; text: string } | undefined;
                    const travel = (direction: 'redo' | 'undo') => {
                        if (!ownsModel() || !model) return;
                        const selection = editor.getSelection();
                        historySelection = { anchor: selection ? model.getOffsetAt({ column: selection.selectionStartColumn, lineNumber: selection.selectionStartLineNumber }) : 0,
                            position: selection ? model.getOffsetAt({ column: selection.positionColumn, lineNumber: selection.positionLineNumber }) : 0, text: model.getValue() };
                        try { travelSceneDocumentHistory(direction); } catch (error) { report(error); }
                    };
                    const sync = () => {
                        const previous = historySelection;
                        historySelection = undefined;
                        const current = currentSceneDocument(tab.path);
                        if (!ownsModel() || !model || !current) return;
                        synchronizing.current = true;
                        try {
                            if (model.getValue() !== current.text) model.setValue(current.text);
                            if (previous) {
                                const anchor = model.getPositionAt(mapSceneSourceHistoryOffset(previous.text, current.text, previous.anchor));
                                const position = model.getPositionAt(mapSceneSourceHistoryOffset(previous.text, current.text, previous.position));
                                editor.setSelection({ positionColumn: position.column, positionLineNumber: position.lineNumber, selectionStartColumn: anchor.column, selectionStartLineNumber: anchor.lineNumber });
                            }
                        } finally { synchronizing.current = false; }
                    };
                    if (model) disposables.current.push(acquireSceneSourceHistory(model, { canTravel: direction => sceneDocumentHistoryAvailable(direction) ?? false, owns: () => !!ownsModel(), sync, travel }));
                    historyControl.current = direction => { travel(direction); sync(); };
                    if (model) monaco.editor.setModelLanguage(model, sceneSourceLanguage);
                    const cursor = editor.onDidChangeCursorPosition(event => {
                        if (revealing.current) return;
                        if (!ownsModel()) return;
                        if (event.reason === monaco.editor.CursorChangeReason.Explicit && !composing.current) closeSceneDocumentHistoryGroup(tab.path);
                        const current = currentSceneDocument(tab.path);
                        const model = editor.getModel();
                        if (!current?.result?.success || !model || model.getValue() !== current.text) return;
                        const path = sourceCommandAtOffset(current.result, model.getOffsetAt(event.position));
                        if (path) {
                            const signature = JSON.stringify(path);
                            if (cursorPath.current === signature && JSON.stringify(useScriptStore.getState().selectedNodePath) === signature) return;
                            cursorPath.current = signature;
                            useScriptStore.getState().setSelectedNodePath(path);
                        }
                    });
                    disposables.current.push(language, cursor, editor.onDidPaste(() => { if (ownsModel()) closeSceneDocumentHistoryGroup(tab.path); }),
                    editor.onDidCompositionStart(() => { if (ownsModel()) { composing.current = true; closeSceneDocumentHistoryGroup(tab.path); } }),
                    editor.onDidCompositionEnd(() => { composing.current = false; if (ownsModel()) { closeSceneDocumentHistoryGroup(tab.path); flushSceneDocument(tab.path, 'composition'); } }),
                    editor.onDidBlurEditorText(() => { if (ownsModel()) { closeSceneDocumentHistoryGroup(tab.path); flushSceneDocument(tab.path, 'blur'); } }), { dispose: () => {
                        historyControl.current = undefined;
                        closeSceneDocumentHistoryGroup(tab.path);
                        if (model && !model.isDisposed()) updateSceneSourceMarkers(monaco, model);
                    } });
                    setBinding({ editor, monaco });
                    disposables.current.push(editor.addAction({ id: 'zerith-save-scene-source', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS], label: 'Save Source', run: () => {
                        if (!ownsModel()) return;
                        const path = useWorkbenchStore.getState().activeTab()?.path;
                        if (path && isWriterScenePath(path)) return saveWriterSceneDocument(path).catch(report);
                    } }),
                    editor.addAction({ id: 'undo', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ], label: 'Undo Source', run: () => model?.undo() }),
                    editor.addAction({ id: 'redo', keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ], label: 'Redo Source', run: () => model?.redo() }));
                }) satisfies OnMount}
                options={{ ariaLabel: `Scene source. ${codeEditorTabHint}`, automaticLayout: true, fontFamily: 'ui-monospace, monospace', insertSpaces: true, tabSize: 2, wordBasedSuggestions: 'off' }}
                path={sceneDocumentModelPath(tab.path)}
                theme={zerithMonacoTheme}
                value={tab.textContent ?? tab.savedTextContent ?? ''}
            />
        </div>
    );
}

function report(error: unknown): void {
    useEditorStore.getState().announceOperationStatus(error instanceof Error ? error.message : 'Source operation failed.', 'error');
}
