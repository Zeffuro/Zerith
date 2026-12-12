import type { SceneSourceResult } from '@zeffuro/zerith-core/source';

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { SceneDocumentRecord } from './types';

import { resetProjectionSelection } from '../../store/script/projectionSelectionBridge';
import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { cancelSceneDocumentCompilation, ensureSceneDocumentServices, flushSceneDocument, sceneDocumentEpoch } from './compilation';
import { queueSceneDocumentText } from './drafts';
import { closeSceneDocumentHistoryGroup, recordSceneDocumentHistory, sceneDocumentHistoryFor } from './history';
import { formatSceneDocumentErrors, isWriterScenePath, sceneDocumentKey } from './reader';

export { resetSceneDocumentHistory } from './history';

export function activeSceneDocument(): SceneDocumentRecord | undefined {
    const path = useProjectStore.getState().activeFile;
    return path && isWriterScenePath(path) ? currentSceneDocument(path) : undefined;
}

export function currentSceneDocument(path: string): SceneDocumentRecord | undefined {
    const record = useProjectStore.getState().sceneDocuments?.[sceneDocumentKey(path)];
    const tab = useWorkbenchStore.getState().tabs.find(entry => sceneDocumentKey(entry.path) === sceneDocumentKey(path));
    if (!record || (tab && tab.textContent !== record.text)) return;
    return record;
}

export function currentSceneDocumentErrors(): string[] {
    const project = useProjectStore.getState();
    const paths = new Set([
        ...Object.values(project.scenePaths).filter((path): path is string => isWriterScenePath(path)),
        ...(project.activeFile && isWriterScenePath(project.activeFile) ? [project.activeFile] : []),
    ]);
    return [...paths].flatMap(path => {
        const record = currentSceneDocument(path);
        return record?.result?.success ? [] : [record?.result ? formatSceneDocumentErrors(record.result) : (record?.status === 'pending' ? `Source compilation pending: ${path}` : record?.message ?? `Scene source is not loaded: ${path}`)];
    });
}

export function publishSceneDocument(record: SceneDocumentRecord, activate = false, owner: () => boolean = () => true, options: { preserveSelection?: boolean; refreshProjection?: boolean } = {}): void {
    if (!owner()) return;
    if (record.status === 'settled' && record.schemaRevision !== SchemaRegistry.revision) {
        publishSceneDocument({ ...record, message: 'Command schemas changed. Validate the source again.', result: undefined, status: 'unavailable' }, activate, owner, options);
        return;
    }
    ensureSceneDocumentServices();
    if (record.status !== 'pending') cancelSceneDocumentCompilation(record.path);
    const project = useProjectStore.getState();
    const session = `${project.projectGeneration}:${project.projectPath}`;
    if (acceptedSession !== session) { acceptedScenes.clear(); acceptedSession = session; pendingActivation = undefined; }
    if (activate && record.status === 'pending') pendingActivation = sceneDocumentKey(record.path);
    const previous = project.sceneDocuments?.[sceneDocumentKey(record.path)];
    const accepted = acceptedScenes.get(sceneDocumentKey(record.path));
    const baseline = accepted?.generation === project.projectGeneration && accepted.projectPath === project.projectPath
        ? accepted.scene : (previous?.result?.success ? previous.result.scene : undefined);
    if (record.status === 'pending' && !accepted && baseline) acceptedScenes.set(sceneDocumentKey(record.path), { generation: project.projectGeneration, projectPath: project.projectPath, scene: baseline });
    const scene = record.result?.success ? record.result.scene : undefined;
    const semanticChange = record.status !== 'pending' && !sameSceneData(baseline, scene);
    let scenes = project.scenes;
    let sceneNamespaces = project.sceneNamespaces;
    if (record.status !== 'pending') {
        acceptedScenes.set(sceneDocumentKey(record.path), { generation: project.projectGeneration, projectPath: project.projectPath, scene });
        for (const [name, path] of Object.entries(project.scenePaths)) {
            if (!path || sceneDocumentKey(path) !== sceneDocumentKey(record.path)) continue;
            if (scene && !semanticChange && scenes[name]) continue;
            scenes = { ...scenes };
            sceneNamespaces = { ...sceneNamespaces };
            if (scene) { scenes[name] = scene.commands; sceneNamespaces[name] = scene.localeNamespace; }
            else { delete scenes[name]; delete sceneNamespaces[name]; }
        }
    }
    const revisionDelta = semanticChange ? 1 : 0;
    useProjectStore.setState({ previewRevision: project.previewRevision + revisionDelta,
        sceneDocuments: { ...project.sceneDocuments, [sceneDocumentKey(record.path)]: record }, sceneNamespaces, scenes,
        treeRevision: project.treeRevision + revisionDelta });
    if (record.status === 'settled' && record.schemaRevision !== SchemaRegistry.revision && useProjectStore.getState().sceneDocuments?.[sceneDocumentKey(record.path)] === record) {
        publishSceneDocument({ ...record, message: 'Command schemas changed while publishing validation. Validate the source again.', result: undefined, status: 'unavailable' });
        return;
    }
    if (!owner() || useProjectStore.getState().sceneDocuments?.[sceneDocumentKey(record.path)] !== record
        || useProjectStore.getState().projectGeneration !== project.projectGeneration || useProjectStore.getState().projectPath !== project.projectPath) return;
    if (activate || project.activeFile === record.path) {
        if (activate) useProjectStore.setState({ activeFile: record.path, activeMacroName: undefined, editingAllMacrosFile: false, macroEntries: [] });
        if (!owner() || useProjectStore.getState().activeFile !== record.path || record.status === 'pending'
            || useWorkbenchStore.getState().activeTab()?.path !== record.path) return;
        if (activate || semanticChange || options.refreshProjection || !record.result?.success || pendingActivation === sceneDocumentKey(record.path)) {
            pendingActivation = undefined;
            const preserveSelection = !activate && options.preserveSelection === true;
            if (!preserveSelection) resetProjectionSelection();
            const current = useProjectStore.getState();
            if (current.projectGeneration !== project.projectGeneration || current.projectPath !== project.projectPath
                || current.sceneDocuments?.[sceneDocumentKey(record.path)] !== record) return;
            if (record.status === 'settled' && record.schemaRevision !== SchemaRegistry.revision) {
                publishSceneDocument({ ...record, message: 'Command schemas changed while updating selection. Validate the source again.', result: undefined, status: 'unavailable' });
                return;
            }
            if (!owner() || current.activeFile !== record.path || useWorkbenchStore.getState().activeTab()?.path !== record.path) return;
            useScriptStore.getState().loadProjection(scene?.commands ?? [], { preserveSelection });
        }
    }
}

const acceptedScenes = new Map<string, { generation: number; projectPath: string | undefined; scene: unknown }>();
let acceptedSession = '';
let pendingActivation: string | undefined;

export function replaceSceneDocumentText(path: string, text: string, historyMode: 'none' | 'record' | 'redo' | 'undo' = 'record'): SceneSourceResult | undefined {
    closeSceneDocumentHistoryGroup(path);
    queueSceneDocumentText(path, text, 'isolated', historyMode);
    return flushSceneDocument(path, 'raw edit')?.result;
}

export function sceneDocumentHistoryAvailable(direction: 'redo' | 'undo'): boolean | undefined {
    const record = activeSceneDocument();
    if (!record) return isWriterScenePath(useProjectStore.getState().activeFile) ? false : undefined;
    const history = sceneDocumentHistoryFor(record.path);
    return (direction === 'undo' ? history.past : history.future).length > 0;
}

export function transactSceneDocument(previous: SceneDocumentRecord, transform: () => SceneSourceResult, historyMode: 'none' | 'record' | 'redo' | 'undo' = 'record'): SceneSourceResult {
    const { path, revision: expectedRevision, text: expectedText } = previous;
    closeSceneDocumentHistoryGroup(path);
    cancelSceneDocumentCompilation(path);
    const project = useProjectStore.getState();
    const workbench = useWorkbenchStore.getState();
    const stored = project.sceneDocuments?.[sceneDocumentKey(path)];
    const epoch = sceneDocumentEpoch(path);
    const tab = workbench.tabs.find(entry => sceneDocumentKey(entry.path) === sceneDocumentKey(path));
    if (!tab) throw new Error('The source document was closed before the edit could be applied.');
    const expectedRecord = stored?.text === expectedText ? stored === previous : expectedRevision === (stored?.revision ?? 0) + 1;
    if (tab.textContent !== expectedText || !expectedRecord) throw new Error('The source document changed before the edit could be applied.');
    const schemaRevision = SchemaRegistry.revision;
    const result = transform();
    const current = useProjectStore.getState();
    const currentWorkbench = useWorkbenchStore.getState();
    if (current.projectGeneration !== project.projectGeneration || current.projectPath !== project.projectPath
        || current.activeFile !== project.activeFile || currentWorkbench.activeTabId !== workbench.activeTabId
        || current.sceneDocuments?.[sceneDocumentKey(path)] !== stored
        || currentWorkbench.tabs.find(entry => entry.id === tab.id) !== tab
        || sceneDocumentEpoch(path) !== epoch
        || SchemaRegistry.revision !== schemaRevision) throw new Error('The source document or command schemas changed during the edit. Retry it.');
    if (result.document.path !== path || result.document.format !== 'zerith') throw new Error('The compiled edit belongs to another source document.');
    const text = result.document.sourceText;
    if (text === expectedText) return result;
    const record = { epoch: previous.epoch, path, result, revision: expectedRevision + 1, schemaRevision, status: 'settled' as const, text };
    recordSceneDocumentHistory(path, previous.text, text, historyMode);
    useWorkbenchStore.getState().updateTabContent(tab.id, text, { markDirty: text !== tab.savedTextContent });
    const updated = useProjectStore.getState();
    if (updated.projectGeneration !== project.projectGeneration || updated.projectPath !== project.projectPath
        || updated.sceneDocuments?.[sceneDocumentKey(path)] !== stored
        || useWorkbenchStore.getState().tabs.find(entry => entry.id === tab.id)?.textContent !== text) throw new Error('The source document changed while publishing the edit. Retry it.');
    publishSceneDocument(record, false, () => true, { preserveSelection: true });
    return result;
}

export function travelSceneDocumentHistory(direction: 'redo' | 'undo'): boolean {
    const record = activeSceneDocument();
    if (!record) return isWriterScenePath(useProjectStore.getState().activeFile);
    closeSceneDocumentHistoryGroup(record.path);
    const history = sceneDocumentHistoryFor(record.path);
    const text = direction === 'undo' ? history.past.at(-1) : history.future[0];
    if (text !== undefined) replaceSceneDocumentText(record.path, text, direction);
    return true;
}

function sameSceneData(left: unknown, right: unknown): boolean {
    const pairs: [unknown, unknown][] = [[left, right]];
    let remaining = 100_000;
    while (pairs.length > 0) {
        if (--remaining === 0) return false;
        const [a, b] = pairs.pop()!;
        if (Object.is(a, b)) continue;
        if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
        const keys = Object.keys(a);
        if (keys.length !== Object.keys(b).length) return false;
        for (const key of keys) {
            if (!Object.hasOwn(b, key)) return false;
            pairs.push([(a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]]);
        }
    }
    return true;
}

