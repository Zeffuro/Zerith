import type { Engine } from '@zeffuro/zerith-core';

import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { currentSceneDocument } from './sceneDocuments/authority';
import { flushProjectSceneDocuments } from './sceneDocuments/compilation';
import { formatSceneDocumentErrors, isWriterScenePath, sceneDocumentKey } from './sceneDocuments/reader';

type ExecutionToken = { engine: Engine; epoch: number; generation: number; treeRevision: number };
type GateDependencies = {
    engine: () => Engine | undefined;
    flush: (purpose: string) => void;
    generation: () => number;
    source: () => SourceState;
    treeRevision: () => number;
};
type GateSnapshot = { blocked: boolean; epoch: number } & SourceState;
type SourceState = { errors: string[]; pending: boolean };

export function createPreviewSourceGate(dependencies: GateDependencies) {
    let snapshot: GateSnapshot = { blocked: false, epoch: 0, errors: [], pending: false };
    let owner: Engine | undefined;
    let unsupportedOwner: Engine | undefined;
    let runtimeUnavailable = false;
    let release: (() => void) | undefined;
    let generation = dependencies.generation();
    let ownerGeneration = generation;
    let treeRevision = dependencies.treeRevision();
    const listeners = new Set<() => void>();

    const refresh = () => {
        const source = { ...dependencies.source() };
        const nextGeneration = dependencies.generation();
        const nextTreeRevision = dependencies.treeRevision();
        const generationChanged = generation !== nextGeneration;
        if (generationChanged) runtimeUnavailable = false;
        const changed = generationChanged || treeRevision !== nextTreeRevision;
        const unsafe = source.pending || source.errors.length > 0 || runtimeUnavailable;
        const invalidate = changed || (unsafe && !snapshot.blocked) || (source.pending && !snapshot.pending);
        const blocked = unsafe || (!generationChanged && snapshot.blocked);
        generation = nextGeneration;
        treeRevision = nextTreeRevision;
        const engine = dependencies.engine();
        if (owner !== engine) {
            release?.();
            release = undefined;
            owner = engine;
            ownerGeneration = nextGeneration;
            unsupportedOwner = undefined;
        }
        if (!blocked && release) {
            owner?.pause();
            release();
            release = undefined;
        }
        if (blocked && owner && !release && owner !== unsupportedOwner) {
            // Suspensions survive Flow resets and also fence direct command dispatch.
            release = owner.flow.acquireSuspension?.();
            owner.pause();
            owner.setInputEnabled(false);
            if (!release) {
                unsupportedOwner = owner;
                runtimeUnavailable = true;
                owner.stop();
                owner.destroy();
            }
        }
        if (runtimeUnavailable) source.errors = [...source.errors, 'Preview cannot safely pause this runtime. Reopen the project to restart preview.'];
        if (blocked !== snapshot.blocked || source.pending !== snapshot.pending || invalidate || source.errors.join('\n') !== snapshot.errors.join('\n')) {
            snapshot = { ...source, blocked, epoch: snapshot.epoch + (invalidate ? 1 : 0) };
            for (const listener of listeners) listener();
        }
        return snapshot;
    };
    const isCurrent = (token: ExecutionToken) => {
        refresh();
        return !snapshot.blocked && token.epoch === snapshot.epoch && token.engine === dependencies.engine()
            && token.generation === dependencies.generation() && token.treeRevision === dependencies.treeRevision();
    };
    const prepare = (engine: Engine, purpose: string, explicit = false): ExecutionToken | undefined => {
        refresh();
        if (engine !== dependencies.engine() || ownerGeneration !== dependencies.generation() || (!explicit && snapshot.blocked)) return;
        const revision = dependencies.treeRevision();
        const requestedGeneration = dependencies.generation();
        dependencies.flush(purpose);
        refresh();
        if (snapshot.pending || snapshot.errors.length > 0 || engine !== dependencies.engine() || revision !== dependencies.treeRevision() || requestedGeneration !== dependencies.generation()) return;
        if (snapshot.blocked) {
            snapshot = { ...snapshot, blocked: false };
            release?.();
            release = undefined;
            for (const listener of listeners) listener();
        }
        return { engine, epoch: snapshot.epoch, generation: dependencies.generation(), treeRevision: dependencies.treeRevision() };
    };
    return {
        getSnapshot: () => snapshot,
        isCurrent,
        prepare,
        refresh,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}

function readSourceState(): SourceState {
    const project = useProjectStore.getState();
    const paths = new Set([
        ...Object.values(project.scenePaths).filter((path): path is string => isWriterScenePath(path)),
        ...(isWriterScenePath(project.activeFile) ? [project.activeFile!] : []),
    ]);
    const errors: string[] = [];
    let pending = false;
    for (const path of paths) {
        if (project.sceneDocuments[sceneDocumentKey(path)]?.status === 'pending') { pending = true; continue; }
        const record = currentSceneDocument(path);
        if (record?.status === 'pending') pending = true;
        else if (!record || record.status === 'unavailable') errors.push(`Scene source is unavailable: ${path}`);
        else if (!record.result.success) errors.push(formatSceneDocumentErrors(record.result));
    }
    return { errors, pending };
}

const gate = createPreviewSourceGate({
    engine: () => useEngineBridgeStore.getState().engine,
    flush: purpose => { flushProjectSceneDocuments(purpose); },
    generation: () => useProjectStore.getState().projectGeneration,
    source: readSourceState,
    treeRevision: () => useProjectStore.getState().treeRevision,
});
let subscribed = false;
const claimedPlaytests = new WeakSet<object>();

export function getPreviewSourceGate() {
    ensureSubscribed();
    return gate.getSnapshot();
}

export function isPreviewExecutionCurrent(token: ExecutionToken): boolean {
    return gate.isCurrent(token);
}

export function preparePlaytestExecution(engine: Engine, request: object) {
    const explicit = !claimedPlaytests.has(request);
    claimedPlaytests.add(request);
    return preparePreviewExecution(engine, 'playtest start', explicit);
}

export function preparePreviewExecution(engine: Engine, purpose: string, explicit = false) {
    ensureSubscribed();
    return gate.prepare(engine, purpose, explicit);
}

export function subscribePreviewSourceGate(listener: () => void): () => void {
    ensureSubscribed();
    return gate.subscribe(listener);
}

function ensureSubscribed(): void {
    if (subscribed) return;
    subscribed = true;
    useProjectStore.subscribe(gate.refresh);
    useWorkbenchStore.subscribe(gate.refresh);
    useEngineBridgeStore.subscribe(gate.refresh);
    gate.refresh();
}
