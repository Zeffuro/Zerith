import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';
import { editSceneSource, parseSceneSource } from '@zeffuro/zerith-core/source';

import type { ScriptPath } from '../../utils/scriptPathUtilities';
import type { GlobalSearchReplacementFile } from './contracts';

import { isRecord } from '../../utils/typeGuards';
import { formatSceneDocumentErrors } from '../sceneDocuments/reader';
import { getAtPath, setAtPath } from './pathAccess';

export function canonicalReplacementJson(value: unknown): string {
    return JSON.stringify(value, (_, entry: unknown) => isRecord(entry)
        ? Object.fromEntries(Object.entries(entry).toSorted(([a], [b]) => a.localeCompare(b))) : entry);
}

export function writerReplacementFieldAllowed(path: ScriptPath): boolean {
    return path.length > 0 && !['id', 'labelId', 'lineId', 'type'].includes(String(path.at(-1)));
}

export function writerReplacementSourceContent(file: GlobalSearchReplacementFile, source: string, modelText: string): string {
    if (file.kind !== 'scene' || !file.stringEdits?.length) throw new Error('Writer replacement requires explicit string field edits. Search again or edit the source directly.');
    const revision = SchemaRegistry.revision;
    const initial = parseSceneSource(source, { format: 'zerith', path: file.filePath });
    if (!initial.success) throw new Error(formatSceneDocumentErrors(initial));
    const model: unknown = JSON.parse(modelText);
    if (!Array.isArray(model) || canonicalReplacementJson(initial.scene.commands) !== canonicalReplacementJson(model)) {
        throw new Error('Source changed since search. Reopen the file and search again.');
    }
    const desired: unknown = structuredClone(model);
    const edits = new Map<string, NonNullable<GlobalSearchReplacementFile['stringEdits']>[number]>();
    for (const intent of file.stringEdits) {
        if (!writerReplacementFieldAllowed(intent.path)) throw new Error('Stable identities and command types require a direct source edit.');
        const key = JSON.stringify(intent.path);
        const previous = edits.get(key);
        if (previous && (previous.expectedValue !== intent.expectedValue || previous.value !== intent.value)) throw new Error('Conflicting replacements target the same source field. Search again.');
        if (typeof intent.expectedValue !== 'string' || typeof intent.value !== 'string'
            || getAtPath(initial.scene.commands, intent.path) !== intent.expectedValue || getAtPath(model, intent.path) !== intent.expectedValue) {
            throw new Error('A source field changed since search. Search again before replacing.');
        }
        if (!setAtPath(desired, intent.path, intent.value)) throw new Error('This source field cannot be replaced safely. Edit it directly.');
        edits.set(key, intent);
    }
    if (canonicalReplacementJson(desired) !== canonicalReplacementJson(JSON.parse(file.content) as unknown)) throw new Error('Replacement fields do not describe the intended scene. Search again.');
    const result = editSceneSource(initial.document, [...edits.values()].map(intent => ({ kind: 'set-field', path: intent.path, value: intent.value })));
    if (!result.success) throw new Error(result.error);
    if (SchemaRegistry.revision !== revision || canonicalReplacementJson(result.scene) !== canonicalReplacementJson({ ...initial.scene, commands: desired })) {
        throw new Error('The source or command schemas changed while preparing replacement. Search again.');
    }
    return result.sourceText;
}
