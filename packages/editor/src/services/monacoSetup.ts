import { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker';
import TypeScriptWorker from 'monaco-editor/language/typescript/ts.worker.js?worker';

import { createMonacoTheme, zerithMonacoTheme } from '../theme/monacoTheme';

globalThis.MonacoEnvironment = {
    getWorker(_moduleId, label) {
        if (label === 'json') return new JsonWorker();
        if (['css', 'less', 'scss'].includes(label)) return new CssWorker();
        if (['handlebars', 'html', 'razor'].includes(label)) return new HtmlWorker();
        if (label === 'typescript' || label === 'javascript') return new TypeScriptWorker();
        return new EditorWorker();
    },
};

loader.config({ monaco });

export function syncMonacoTheme(): void {
    monaco.editor.defineTheme(zerithMonacoTheme, createMonacoTheme());
    monaco.editor.setTheme(zerithMonacoTheme);
}
