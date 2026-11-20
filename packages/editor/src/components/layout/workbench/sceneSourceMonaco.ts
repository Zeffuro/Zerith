import type { SceneSourceResult, SourcePath } from '@zeffuro/zerith-core/source';
import type * as Monaco from 'monaco-editor';

import { sceneDocumentModelPath } from '../../../services/sceneDocuments/reader';
import { readSceneSourceCompletionContext } from './sceneSourceCompletionContext';
import { completeSceneSource } from './sceneSourceCompletions';

export const sceneSourceLanguage = 'zerith-scene';
const markerOwner = 'zerith-scene-source';
const registrations = new WeakMap<object, { dispose(): void; references: number }>();

export function acquireSceneSourceLanguage(monaco: typeof Monaco): Monaco.IDisposable {
    let registration = registrations.get(monaco);
    if (!registration) {
        if (!monaco.languages.getLanguages().some(language => language.id === sceneSourceLanguage)) {
            monaco.languages.register({ extensions: ['.zerith'], id: sceneSourceLanguage });
        }
        const disposables = [
            monaco.languages.setMonarchTokensProvider(sceneSourceLanguage, {
                tokenizer: { root: [
                    [/#.*$/u, 'comment'],
                    [/"(?:[^"\\]|\\.)*"/u, 'string'],
                    [/^\s*(?:scene|namespace|label|jump|goto|call|choice|if|else|set|command)\b/u, 'keyword'],
                    [/\b(?:true|false|null|toggle)\b/u, 'keyword'],
                    [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/u, 'number'],
                    [/[[\]{}:,]/u, 'delimiter'],
                ] },
            }),
            monaco.languages.setLanguageConfiguration(sceneSourceLanguage, {
                autoClosingPairs: [{ close: '"', open: '"' }, { close: ']', open: '[' }, { close: '}', open: '{' }],
                brackets: [['[', ']'], ['{', '}']],
                comments: { lineComment: '#' },
                indentationRules: { decreaseIndentPattern: /^\s*else\s*:/u, increaseIndentPattern: /:\s*(?:#.*)?$/u },
            }),
            monaco.languages.registerCompletionItemProvider(sceneSourceLanguage, {
                provideCompletionItems(model, position) {
                    const line = model.getLineContent(position.lineNumber);
                    const suggestions = completeSceneSource({ column: position.column, line, lineNumber: position.lineNumber,
                        symbols: readSceneSourceCompletionContext(model), text: model.getValue() }).map(entry => ({
                        filterText: entry.kind === 'reference' ? (line[entry.start] === '"' ? JSON.stringify(entry.label) : entry.label) : undefined,
                        insertText: entry.insertText, insertTextRules: entry.kind === 'snippet' ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
                        kind: entry.kind === 'snippet' ? monaco.languages.CompletionItemKind.Snippet
                            : (entry.kind === 'attribute' ? monaco.languages.CompletionItemKind.Property : monaco.languages.CompletionItemKind.Reference),
                        label: entry.label,
                        range: { endColumn: entry.end + 1, endLineNumber: position.lineNumber, startColumn: entry.start + 1, startLineNumber: position.lineNumber },
                    }));
                    return { suggestions };
                },
                triggerCharacters: [' ', '.', '[', ','],
            }),
        ];
        registration = { dispose: () => { for (const disposable of disposables.toReversed()) disposable.dispose(); }, references: 0 };
        registrations.set(monaco, registration);
    }
    registration.references++;
    let released = false;
    return { dispose: () => {
        if (released) return;
        released = true;
        if (--registration.references === 0) { registration.dispose(); registrations.delete(monaco); }
    } };
}

export function sourceCommandAtOffset(result: SceneSourceResult, offset: number): SourcePath | undefined {
    return result.document.mappings.filter(mapping => mapping.kind === 'command'
        && mapping.span.start.offset <= offset && (offset < mapping.span.end.offset
            || (offset === result.document.sourceText.length && offset === mapping.span.end.offset)))
        .toSorted((a, b) => (a.span.end.offset - a.span.start.offset) - (b.span.end.offset - b.span.start.offset))[0]?.path;
}

export function sourceCommandRange(result: SceneSourceResult, path: SourcePath) {
    return result.document.mappings.find(mapping => mapping.kind === 'command'
        && JSON.stringify(mapping.path) === JSON.stringify(path))?.span;
}

export function sourceCompletions(prefix: string, text: string): { insertText: string; label: string }[] {
    return completeSceneSource({ column: prefix.length + 1, line: prefix, lineNumber: 1, text }).map(({ insertText, label }) => ({ insertText, label }));
}

export function updateSceneSourceMarkers(monaco: typeof Monaco, model: Monaco.editor.ITextModel, result?: SceneSourceResult): void {
    const current = result?.document.sourceText === model.getValue()
        && result.document.path !== undefined
        && model.uri.toString() === monaco.Uri.parse(sceneDocumentModelPath(result.document.path)).toString() ? result : undefined;
    monaco.editor.setModelMarkers(model, markerOwner, current?.diagnostics.map(issue => {
        const start = model.getPositionAt(issue.span.start.offset);
        const end = model.getPositionAt(Math.max(issue.span.start.offset + 1, issue.span.end.offset));
        return { code: issue.code, endColumn: end.column, endLineNumber: end.lineNumber, message: issue.message,
            severity: issue.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
            startColumn: start.column, startLineNumber: start.lineNumber };
    }) ?? []);
}
