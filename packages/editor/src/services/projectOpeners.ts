import { isSceneFileEnvelope, parseSceneFile, validateScript } from '@zeffuro/zerith-core/schemas';

import { executeProjectOpenAction } from '../store/actions/projectOpenActions';
import { isRecord } from '../utils/typeGuards';
import { isWriterScenePath } from './sceneDocuments/reader';

export function applyAssetSelection(assetPath: string) {
    executeProjectOpenAction({ action: 'applyAssetSelection', assetPath });
}

export function applyMacrosFile(path: string, object: Record<string, unknown>, owns?: () => boolean) {
    if (owns && !owns()) return;
    const keys = Object.keys(object).filter((key) => !key.startsWith('$') && Array.isArray(object[key]));
    const entries = keys
        .map((name) => ({ commands: validateScript(object[name] as unknown[]), name }))
        .toSorted((a, b) => a.name.localeCompare(b.name));

    if (owns && !owns()) return;
    if (owns) executeProjectOpenAction({ action: 'applyMacrosFile', entries, path }, owns);
    else executeProjectOpenAction({ action: 'applyMacrosFile', entries, path });
}

export function applyScriptFile(path: string, data: unknown, owns?: () => boolean) {
    if (owns && !owns()) return;
    if (isWriterScenePath(path)) throw new Error('Writer scenes must be opened from their current source document.');
    const validScript = parseSceneFile(data).commands;
    if (owns && !owns()) return;
    if (owns) executeProjectOpenAction({ action: 'applyScriptFile', path, script: validScript }, owns);
    else executeProjectOpenAction({ action: 'applyScriptFile', path, script: validScript });
}

export function looksLikeMacrosObject(data: unknown): data is Record<string, unknown> {
    if (!isRecord(data)) return false;
    const entries = Object.entries(data);
    if (entries.length === 0) return false;

    const macroEntries = entries.filter(([key]) => !key.startsWith('$'));
    if (macroEntries.length === 0) return false;

    return macroEntries.every(([, value]) => Array.isArray(value));
}

export function looksLikeSceneFile(data: unknown): boolean {
    return Array.isArray(data) || isSceneFileEnvelope(data);
}
