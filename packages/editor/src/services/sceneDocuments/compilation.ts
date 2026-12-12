import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { SceneDocumentRecord, SettledSceneDocument } from './types';

import { subscribePluginRegistry } from '../../plugins/pluginRegistryEvents';
import { useProjectStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { currentSceneDocument, publishSceneDocument } from './authority';
import { closeSceneDocumentHistoryGroup, resetSceneDocumentHistory } from './history';
import { compileSceneDocument, isWriterScenePath, sceneDocumentKey } from './reader';

type Job = { firstEdit: number; record: SceneDocumentRecord; request: number; timer: ReturnType<typeof setTimeout> };
const jobs = new Map<string, Job>();
const epochs = new Map<string, number>();
const compiling = new Set<string>();
let sequence = 0;
let initialized = false;
let unsubscribers: (() => void)[] = [];
let serviceLifetime = 0;

export function cancelSceneDocumentCompilation(path: string): void {
    const key = sceneDocumentKey(path);
    clearTimeout(jobs.get(key)?.timer);
    jobs.delete(key);
}

export function disposeSceneDocumentServices(): void {
    serviceLifetime++;
    for (const path of new Set([...epochs.keys(), ...jobs.keys()])) invalidateSceneDocumentLifetime(path);
    for (const unsubscribe of unsubscribers) unsubscribe();
    unsubscribers = [];
    initialized = false;
}

export function ensureSceneDocumentServices(): void {
    if (initialized) return;
    initialized = true;
    const workbenchSubscription = useWorkbenchStore.subscribe((current, previous) => {
        for (const tab of previous.tabs) {
            if (!isWriterScenePath(tab.path)) continue;
            if (!current.tabs.some(next => next.id === tab.id && next.path === tab.path)) invalidateSceneDocumentLifetime(tab.path);
            else if (current.activeTabId !== previous.activeTabId) closeSceneDocumentHistoryGroup(tab.path);
        }
    });
    const projectSubscription = useProjectStore.subscribe((current, previous) => {
        if (current.projectGeneration === previous.projectGeneration && current.projectPath === previous.projectPath) return;
        for (const key of new Set([...epochs.keys(), ...jobs.keys()])) invalidateSceneDocumentLifetime(key);
    });
    const pluginSubscription = subscribePluginRegistry(() => {
        const project = useProjectStore.getState();
        for (const record of Object.values(project.sceneDocuments)) {
            if (useProjectStore.getState().projectGeneration !== project.projectGeneration || useProjectStore.getState().projectPath !== project.projectPath) return;
            if (compiling.has(sceneDocumentKey(record.path)) || currentSceneDocument(record.path) !== record) continue;
            const pending: SceneDocumentRecord = { epoch: sceneDocumentEpoch(record.path), path: record.path, revision: record.revision, status: 'pending', text: record.text };
            publishSceneDocument(pending);
            if (currentSceneDocument(record.path) === pending) scheduleSceneDocumentCompilation(pending);
        }
    });
    unsubscribers = [workbenchSubscription, projectSubscription, pluginSubscription];
}

export function flushProjectSceneDocuments(purpose = 'boundary'): SceneDocumentRecord[] {
    const project = useProjectStore.getState();
    const paths = new Set([
        ...Object.values(project.scenePaths).filter((path): path is string => isWriterScenePath(path)),
        ...Object.values(project.sceneDocuments).map(record => record.path),
        ...useWorkbenchStore.getState().tabs.filter(tab => isWriterScenePath(tab.path)).map(tab => tab.path),
    ]);
    const records: SceneDocumentRecord[] = [];
    for (const path of paths) {
        if (useProjectStore.getState().projectGeneration !== project.projectGeneration || useProjectStore.getState().projectPath !== project.projectPath) break;
        const record = flushSceneDocument(path, purpose);
        if (record) records.push(record);
    }
    return records;
}

export function flushSceneDocument(path: string, purpose = 'boundary'): SceneDocumentRecord | undefined {
    ensureSceneDocumentServices();
    cancelSceneDocumentCompilation(path);
    const previous = currentSceneDocument(path);
    if (!previous) return;
    const key = sceneDocumentKey(path);
    if (compiling.has(key)) {
        publishSceneDocument({ ...previous, message: 'Source validation is already running. Retry after it settles.', result: undefined, status: 'unavailable' });
        return currentSceneDocument(path);
    }
    if (previous.status === 'settled' && previous.schemaRevision === SchemaRegistry.revision) {
        if (purpose === 'pending') return previous;
        if ((purpose === 'blur' || purpose === 'visual view') && previous.result.success
            && previous.path === path && previous.result.document.path === path && previous.result.document.sourceText === previous.text
            && previous.epoch === sceneDocumentEpoch(path) && SchemaRegistry.hasOnlyBuiltInSchemas) return previous;
    }
    const { projectGeneration, projectPath } = useProjectStore.getState();
    const epoch = sceneDocumentEpoch(path);
    const lifetime = serviceLifetime;
    const tab = useWorkbenchStore.getState().tabs.find(entry => sceneDocumentKey(entry.path) === sceneDocumentKey(path));
    const owns = () => {
        const project = useProjectStore.getState();
        const currentTab = useWorkbenchStore.getState().tabs.find(entry => sceneDocumentKey(entry.path) === sceneDocumentKey(path));
        return serviceLifetime === lifetime && project.projectGeneration === projectGeneration && project.projectPath === projectPath
            && sceneDocumentEpoch(path) === epoch && currentSceneDocument(path) === previous
            && currentTab?.id === tab?.id && (!currentTab || currentTab.textContent === previous.text);
    };
    let settled: SceneDocumentRecord | undefined;
    compiling.add(key);
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const candidate: SettledSceneDocument = compileSceneDocument(path, previous.text, previous.revision, epoch);
                if (!owns()) return currentSceneDocument(path);
                if (candidate.schemaRevision !== SchemaRegistry.revision) continue;
                if (candidate.result.document.sourceText !== previous.text || candidate.result.document.path !== path) break;
                settled = candidate;
                break;
            } catch (error) {
                if (!owns()) return currentSceneDocument(path);
                settled = { ...previous, message: error instanceof Error ? error.message : 'Source validation failed.', result: undefined, status: 'unavailable' };
                break;
            }
        }
        if (!owns()) return currentSceneDocument(path);
        settled ??= { ...previous, message: 'Command schemas changed during validation. Retry after plugins settle.', result: undefined, status: 'unavailable' };
        const published = settled;
        publishSceneDocument(settled, false, () => published.status !== 'settled' || published.schemaRevision === SchemaRegistry.revision);
        if (currentSceneDocument(path) === settled && settled.status === 'settled' && settled.schemaRevision !== SchemaRegistry.revision) {
            publishSceneDocument({ ...settled, message: 'Command schemas changed while publishing validation. Retry after plugins settle.', result: undefined, status: 'unavailable' });
        }
        return currentSceneDocument(path);
    } finally { compiling.delete(key); }
}

export function invalidateSceneDocumentLifetime(path: string): void {
    const key = sceneDocumentKey(path);
    cancelSceneDocumentCompilation(path);
    epochs.set(key, ++sequence);
    resetSceneDocumentHistory(path);
    const project = useProjectStore.getState();
    const record = project.sceneDocuments[key];
    if (record) {
        publishSceneDocument(record.status === 'pending'
            ? { ...record, epoch: sequence, message: 'Source lifetime changed. Reopen the document.', status: 'unavailable' }
            : { ...record, epoch: sequence });
    }
}

export function sceneDocumentEpoch(path: string): number {
    ensureSceneDocumentServices();
    const key = sceneDocumentKey(path);
    if (!epochs.has(key)) epochs.set(key, 0);
    return epochs.get(key)!;
}

export function scheduleSceneDocumentCompilation(record: SceneDocumentRecord): void {
    ensureSceneDocumentServices();
    const key = sceneDocumentKey(record.path);
    const firstEdit = jobs.get(key)?.firstEdit ?? Date.now();
    cancelSceneDocumentCompilation(key);
    const request = ++sequence;
    const timer = setTimeout(() => {
        if (jobs.get(key)?.request !== request) return;
        flushSceneDocument(record.path, 'idle');
    }, Math.max(0, Math.min(Date.now() + 200, firstEdit + 1000) - Date.now()));
    jobs.set(key, { firstEdit, record, request, timer });
}
