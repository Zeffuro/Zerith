import type { SceneSourceResult } from '@zeffuro/zerith-core/source';

import { parseSceneFile, SchemaRegistry } from '@zeffuro/zerith-core/schemas';
import { parseSceneSource } from '@zeffuro/zerith-core/source';

import type { SettledSceneDocument } from './types';

import { canonicalPathForComparison } from '../../utils/pathComparison';

export function compileSceneDocument(path: string, text: string, revision = 0, epoch = 0): SettledSceneDocument {
    const schemaRevision = SchemaRegistry.revision;
    return { epoch, path, result: parseSceneSource(text, { format: 'zerith', path }), revision, schemaRevision, status: 'settled', text };
}

export function formatSceneDocumentErrors(result: SceneSourceResult): string {
    return result.diagnostics.filter(issue => issue.severity === 'error')
        .map(issue => `${result.document.path ?? 'Scene'}:${issue.span.start.line}:${issue.span.start.column}: ${issue.message}`).join('\n');
}

export function isWriterScenePath(path: string | undefined): boolean {
    return /\.zerith$/iu.test(path ?? '');
}

export function parseSceneText(path: string, text: string, sceneName?: string) {
    if (!isWriterScenePath(path)) return parseSceneFile(JSON.parse(text) as unknown, { sceneName });
    const { result } = compileSceneDocument(path, text);
    if (!result.success) throw new TypeError(formatSceneDocumentErrors(result));
    const { commands, ...metadata } = result.scene;
    return { commands, metadata, schemaVersion: result.scene.schemaVersion ?? 2 };
}

export function sceneDocumentKey(path: string): string {
    return canonicalPathForComparison(path);
}

export function sceneDocumentModelPath(path: string): string {
    return `zerith-source://document/${encodeURIComponent(path)}`;
}
