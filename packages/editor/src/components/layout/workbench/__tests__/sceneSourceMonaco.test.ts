import type * as Monaco from 'monaco-editor';

import { parseSceneSource } from '@zeffuro/zerith-core/source';
import { describe, expect, it, vi } from 'vitest';

import { sceneDocumentModelPath } from '../../../../services/sceneDocuments/reader';
import { acquireSceneSourceCompletionContext } from '../sceneSourceCompletionContext';
import { acquireSceneSourceLanguage, sceneSourceLanguage, sourceCommandAtOffset, sourceCommandRange, sourceCompletions, updateSceneSourceMarkers } from '../sceneSourceMonaco';

function api() {
    const ids: { id: string }[] = [];
    const providers = [vi.fn(), vi.fn(), vi.fn()];
    const setModelMarkers = vi.fn();
    const register = vi.fn(({ id }: { id: string }) => { ids.push({ id }); });
    const monaco = {
        editor: { setModelMarkers },
        languages: {
            CompletionItemInsertTextRule: { InsertAsSnippet: 4 }, CompletionItemKind: { Property: 9, Reference: 18, Snippet: 27 },
            getLanguages: () => ids, register,
            registerCompletionItemProvider: vi.fn(() => ({ dispose: providers[2] })),
            setLanguageConfiguration: vi.fn(() => ({ dispose: providers[1] })),
            setMonarchTokensProvider: vi.fn(() => ({ dispose: providers[0] })),
        },
        MarkerSeverity: { Error: 8, Warning: 4 },
        Uri: { parse: (uri: string) => ({ toString: () => uri }) },
    } as unknown as typeof Monaco;
    return { monaco, providers, register, setModelMarkers };
}

function model(text: string, path: string) {
    return {
        getPositionAt: (offset: number) => {
            const lines = text.slice(0, offset).split('\n');
            return { column: lines.at(-1)!.length + 1, lineNumber: lines.length };
        },
        getValue: () => text,
        uri: { toString: () => sceneDocumentModelPath(path) },
    } as unknown as Monaco.editor.ITextModel;
}

describe('writer Monaco integration model', () => {
    it('shares registration and disposes all providers once after the last editor closes', () => {
        const { monaco, providers, register } = api();
        const first = acquireSceneSourceLanguage(monaco);
        const second = acquireSceneSourceLanguage(monaco);
        expect(register).toHaveBeenCalledExactlyOnceWith({ extensions: ['.zerith'], id: sceneSourceLanguage });
        first.dispose();
        first.dispose();
        for (const dispose of providers) expect(dispose).not.toHaveBeenCalled();
        second.dispose();
        for (const dispose of providers) expect(dispose).toHaveBeenCalledTimes(1);
        const reopened = acquireSceneSourceLanguage(monaco);
        expect(register).toHaveBeenCalledTimes(1);
        reopened.dispose();
        for (const dispose of providers) expect(dispose).toHaveBeenCalledTimes(2);
    });

    it('maps innermost nested source paths and the next line boundary using UTF16/CRLF offsets', () => {
        const text = '# 🐈\r\nif flag == true:\r\n  : "Nested 🐈"\r\n: "After"\r\n';
        const result = parseSceneSource(text, { format: 'zerith', path: 'F:/chapter.zerith' });
        expect(result.success).toBe(true);
        expect(sourceCommandAtOffset(result, text.indexOf('Nested'))).toEqual([0, 'onTrue', 0]);
        expect(sourceCommandAtOffset(result, text.indexOf(': "After"'))).toEqual([1]);
        const span = sourceCommandRange(result, [0, 'onTrue', 0])!;
        expect(text.slice(span.start.offset, span.end.offset)).toBe('  : "Nested 🐈"\r\n');
        expect(span.start.line).toBe(3);
        expect(sourceCommandRange(result, [99])).toBeUndefined();
        expect(sourceCommandAtOffset(result, 0)).toBeUndefined();
    });

    it('publishes exact diagnostics then clears stale text, foreign document and closed-model markers', () => {
        const { monaco, setModelMarkers } = api();
        const path = 'F:/folder 🐈/chapter.zerith';
        const text = '# 🐈\r\n: "Broken 🐈" [voice=]\r\n';
        const result = parseSceneSource(text, { format: 'zerith', path });
        const current = model(text, path);
        expect(result.success).toBe(false);
        updateSceneSourceMarkers(monaco, current, result);
        const markers = setModelMarkers.mock.calls[0][2] as Monaco.editor.IMarkerData[];
        expect(markers.length).toBeGreaterThan(0);
        expect(markers[0].startLineNumber).toBe(2);
        expect(markers[0].startColumn).toBe(result.diagnostics[0].span.start.column);
        expect(markers[0].severity).toBe(8);
        updateSceneSourceMarkers(monaco, model(`${text}# new`, path), result);
        expect(setModelMarkers).toHaveBeenLastCalledWith(expect.anything(), 'zerith-scene-source', []);
        updateSceneSourceMarkers(monaco, model(text, 'F:/other.zerith'), result);
        expect(setModelMarkers).toHaveBeenLastCalledWith(expect.anything(), 'zerith-scene-source', []);
        updateSceneSourceMarkers(monaco, current);
        expect(setModelMarkers).toHaveBeenLastCalledWith(current, 'zerith-scene-source', []);
    });

    it('offers writer statements at command positions and local labels only after goto', () => {
        expect(sourceCompletions('  ch', '').find(entry => entry.label === 'choice')?.insertText).toContain('- "${1:First option}":');
        expect(sourceCompletions('goto o', 'label opening\r\n  label finish # end\r\n')).toEqual([
            { insertText: 'opening', label: 'opening' }, { insertText: 'finish', label: 'finish' },
        ]);
        for (const prefix of ['# comment', ': "Text', 'command {"type":']) {
            expect(sourceCompletions(prefix, '')).toEqual([]);
        }
        expect(sourceCompletions('Speaker: "Text" [', '').map(entry => entry.label)).toContain('lineId');
    });

    it('replaces the whole dotted label argument when completing in its middle', async () => {
        const { monaco } = api();
        const language = acquireSceneSourceLanguage(monaco);
        const provider = vi.mocked(monaco.languages.registerCompletionItemProvider).mock.calls[0][1];
        const line = '  goto chapter.old';
        const current = {
            getLineContent: () => line,
            getValue: () => `label chapter.opening\n${line}`,
            getWordUntilPosition: () => ({ endColumn: 16, startColumn: 16, word: '' }),
        } as unknown as Monaco.editor.ITextModel;
        const items = await provider.provideCompletionItems(current, { column: 16, lineNumber: 2 } as Monaco.Position, { triggerKind: 0 }, {
            isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }),
        });
        expect(items?.suggestions[0].range).toEqual({ endColumn: 19, endLineNumber: 2, startColumn: 8, startLineNumber: 2 });
        language.dispose();
    });

    it('keeps model references plain while syntax templates remain snippets', async () => {
        const { monaco } = api();
        const language = acquireSceneSourceLanguage(monaco);
        const provider = vi.mocked(monaco.languages.registerCompletionItemProvider).mock.calls[0][1];
        let line = 'jump ch';
        const current = { getLineContent: () => line, getValue: () => line, isDisposed: () => false,
            uri: { toString: () => 'source:one' } } as unknown as Monaco.editor.ITextModel;
        const context = acquireSceneSourceCompletionContext(current, { epoch: 1, owns: () => true, projectGeneration: 1,
            read: () => ({ epoch: 1, projectGeneration: 1, scenes: ['chapter$1'] }) });
        const result = await provider.provideCompletionItems(current, { column: 8, lineNumber: 1 } as Monaco.Position, { triggerKind: 0 }, {
            isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }),
        });
        expect(result?.suggestions[0]).toMatchObject({ insertText: 'chapter$1', insertTextRules: undefined, kind: 18 });
        line = 'jump "chap';
        const quoted = await provider.provideCompletionItems(current, { column: line.length + 1, lineNumber: 1 } as Monaco.Position, { triggerKind: 0 }, {
            isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }),
        });
        expect(quoted?.suggestions[0]).toMatchObject({ filterText: '"chapter$1"', insertText: '"chapter$1"', insertTextRules: undefined });
        context.dispose(); language.dispose();
    });
});
