import type { Engine } from '@zeffuro/zerith-core';

import { captureNativeExecutionRunLifetime } from '@zeffuro/zerith-core';

import type { PreparedPreviewContinuation, PreviewContinuation } from './previewContinuity';

import { useProjectStore } from '../store/storeBootstrap';
import { useEditorStore } from '../store/useEditorStore';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { debugExecutionEpoch, isDebugExecutionOwned } from './debugExecutionScope';
import { capturePreviewContinuation } from './previewContinuity';
import { currentSceneDocument } from './sceneDocuments/authority';
import { flushProjectSceneDocuments } from './sceneDocuments/compilation';
import { formatSceneDocumentErrors, isWriterScenePath, sceneDocumentKey } from './sceneDocuments/reader';

type ExecutionIntent = 'continue' | 'inspect' | 'start';
type ExecutionToken = { engine: Engine; epoch: number; generation: number; previewRevision: number };
type GateDependencies = {
    captureContinuation?: (engine: Engine, path: string, owns: () => boolean) => PreviewContinuation | undefined;
    engine: () => Engine | undefined;
    flush: (purpose: string) => void;
    generation: () => number;
    installedRevision?: () => number | undefined;
    previewRevision: () => number;
    source: () => SourceState;
};
type GateSnapshot = { blocked: boolean; canResume: boolean; epoch: number; restartReason?: 'position-unavailable' | 'source-changed'; transferReady?: boolean; transferring?: boolean; waitingForRuntime: boolean } & SourceState;
type SourceState = { errors: string[]; pending: boolean; sourceFile?: string };
type Transfer = { controller: AbortController; engine: Engine; released: boolean };

export function createPreviewSourceGate(dependencies: GateDependencies) {
    let snapshot: GateSnapshot = { blocked: false, canResume: false, epoch: 0, errors: [], pending: false, waitingForRuntime: false };
    let owner: Engine | undefined;
    let unsupportedOwner: Engine | undefined;
    let runtimeUnavailable = false;
    let release: (() => void) | undefined;
    let releaseCanvas: (() => void) | undefined;
    let interrupted: { engine: Engine; ownsPoint: () => boolean; revision: number } | undefined;
    let continuity: { path: string; session: PreviewContinuation } | undefined;
    let candidate: PreparedPreviewContinuation | undefined;
    let transfer: Transfer | undefined;
    let generation = dependencies.generation();
    let ownerGeneration = generation;
    let previewRevision = dependencies.previewRevision();
    let ownerPreviewRevision = previewRevision;
    const listeners = new Set<() => void>();
    const publish = () => { for (const listener of listeners) listener(); };

    const cancelTransfer = () => {
        const operation = transfer;
        if (!operation) return;
        transfer = undefined;
        operation.controller.abort();
        const stillAttached = () => !transfer && dependencies.engine() === operation.engine && snapshot.blocked;
        try {
            if (operation.released && stillAttached()) {
                operation.engine.stop();
                if (stillAttached()) operation.engine.clear(stillAttached);
            }
        } catch (error) { console.warn('[preview] Could not clear the interrupted restore:', error); }
    };
    const discard = () => {
        interrupted = undefined;
        continuity = undefined;
        candidate = undefined;
        cancelTransfer();
    };
    const unblock = () => {
        discard();
        snapshot = { ...snapshot, blocked: false, canResume: false, restartReason: undefined, sourceFile: undefined, transferReady: false, transferring: false, waitingForRuntime: false };
        release?.();
        release = undefined;
        releaseCanvas?.();
        releaseCanvas = undefined;
        publish();
    };

    const refresh = (changedSource?: string, settledDraftSource?: string) => {
        const source = { ...dependencies.source() };
        const nextGeneration = dependencies.generation();
        const nextPreviewRevision = dependencies.previewRevision();
        const generationChanged = generation !== nextGeneration;
        if (generationChanged) {
            runtimeUnavailable = false;
            discard();
        }
        const changed = generationChanged || previewRevision !== nextPreviewRevision;
        const advancedOneRevision = nextPreviewRevision === previewRevision + 1;
        const engine = dependencies.engine();
        const unsafe = source.pending || source.errors.length > 0 || runtimeUnavailable || !!(changedSource && engine?.isStarted);
        const invalidate = changed || (unsafe && !snapshot.blocked) || (source.pending && !snapshot.pending);
        const blocked = unsafe || (!generationChanged && snapshot.blocked);
        generation = nextGeneration;
        previewRevision = nextPreviewRevision;
        if (unsafe && !interrupted && engine?.isStarted && !generationChanged) {
            interrupted = { engine, ownsPoint: capturePreviewPoint(engine), revision: ownerPreviewRevision };
            const point = interrupted;
            if (!snapshot.blocked && source.pending && source.sourceFile && ownerPreviewRevision === nextPreviewRevision) {
                const session = dependencies.captureContinuation?.(engine, source.sourceFile, () => interrupted === point && point.ownsPoint()
                    && dependencies.engine() === engine && dependencies.previewRevision() === nextPreviewRevision && dependencies.generation() === nextGeneration);
                if (session) continuity = { path: source.sourceFile, session };
            }
        }
        if (continuity && (!continuity.session.current() || (changed && (!advancedOneRevision || settledDraftSource !== continuity.path))
            || (source.errors.length > 0) || (source.pending && source.sourceFile !== continuity.path))) continuity = undefined;
        if (transfer && (transfer.engine !== engine || !continuity || !candidate?.current() || source.pending)) discard();
        let restartReason = blocked && !generationChanged ? snapshot.restartReason : undefined;
        if (blocked && changedSource) restartReason = 'source-changed';
        else if (interrupted && !restartReason && (interrupted.revision !== nextPreviewRevision || interrupted.engine !== engine
            || !interrupted.ownsPoint())) restartReason = 'position-unavailable';
        const canResume = !!interrupted && !restartReason && engine?.isStarted === true;
        source.sourceFile = changedSource ?? (!generationChanged && snapshot.restartReason ? snapshot.sourceFile : source.sourceFile)
            ?? (blocked && !generationChanged ? snapshot.sourceFile : undefined);
        if (owner !== engine) {
            release?.();
            release = undefined;
            releaseCanvas?.();
            releaseCanvas = undefined;
            owner = engine;
            ownerGeneration = nextGeneration;
            ownerPreviewRevision = dependencies.installedRevision?.() ?? nextPreviewRevision;
            unsupportedOwner = undefined;
        }
        if (!blocked && release) {
            owner?.pause();
            release();
            release = undefined;
        }
        if (!blocked && releaseCanvas) {
            releaseCanvas();
            releaseCanvas = undefined;
        }
        const replayAllowed = transfer?.engine === owner && transfer?.released && !transfer.controller.signal.aborted;
        if (blocked && owner && !release && owner !== unsupportedOwner && !replayAllowed) {
            // Suspensions survive Flow resets and also fence direct command dispatch.
            release = owner.flow.acquireSuspension?.();
            const canvas = owner.display?.canvas;
            if (canvas && !canvas.inert) {
                canvas.inert = true;
                releaseCanvas = () => { canvas.inert = false; };
            }
            owner.pause();
            owner.setInputEnabled(false);
            if (!release) {
                unsupportedOwner = owner;
                runtimeUnavailable = true;
                owner.stop();
                owner.destroy();
            }
        }
        const waitingForRuntime = blocked && (!owner || ownerPreviewRevision !== nextPreviewRevision || ownerGeneration !== nextGeneration);
        if (!transfer) candidate = continuity && restartReason === 'source-changed' && !source.pending && source.errors.length === 0 && !waitingForRuntime && owner
            ? continuity.session.prepare(owner) : undefined;
        const transferReady = !transfer && !!candidate;
        const transferring = !!transfer;
        if (runtimeUnavailable) source.errors = [...source.errors, 'Preview cannot safely pause this runtime. Reopen the project to restart preview.'];
        if (blocked !== snapshot.blocked || source.pending !== snapshot.pending || invalidate || source.errors.join('\n') !== snapshot.errors.join('\n')
            || canResume !== snapshot.canResume || restartReason !== snapshot.restartReason || waitingForRuntime !== snapshot.waitingForRuntime
            || source.sourceFile !== snapshot.sourceFile || transferReady !== !!snapshot.transferReady || transferring !== !!snapshot.transferring) {
            snapshot = { ...source, blocked, canResume, epoch: snapshot.epoch + (invalidate ? 1 : 0), restartReason, transferReady, transferring, waitingForRuntime };
            publish();
        }
        return snapshot;
    };
    const owns = (token: ExecutionToken) => token.epoch === snapshot.epoch && token.engine === dependencies.engine()
        && token.generation === dependencies.generation() && token.previewRevision === dependencies.previewRevision();
    const admit = (token: ExecutionToken, intent: ExecutionIntent) => {
        refresh();
        if (transfer || !owns(token) || snapshot.pending || snapshot.errors.length > 0 || snapshot.waitingForRuntime) return;
        if (dependencies.installedRevision?.() !== undefined && ownerPreviewRevision !== token.previewRevision) return;
        if (intent === 'continue' && snapshot.blocked && !snapshot.canResume) return;
        if (snapshot.blocked && intent !== 'inspect') unblock();
        return token;
    };
    const prepare = (engine: Engine, purpose: string, explicit = false, intent: ExecutionIntent = 'start'): ExecutionToken | undefined => {
        refresh();
        if (engine !== dependencies.engine() || ownerGeneration !== dependencies.generation() || (!explicit && snapshot.blocked)) return;
        const token = { engine, epoch: snapshot.epoch, generation, previewRevision };
        dependencies.flush(purpose);
        return admit(token, intent);
    };
    const resumeTransfer = async (engine: Engine): Promise<boolean> => {
        refresh();
        if (transfer) return false;
        if (!snapshot.transferReady || !candidate || engine !== owner) return false;
        const prepared = candidate;
        const operation: Transfer = { controller: new AbortController(), engine, released: false };
        const token = { engine, epoch: snapshot.epoch, generation, previewRevision };
        transfer = operation;
        const current = () => transfer === operation && !operation.controller.signal.aborted && owns(token) && prepared.current();
        refresh();
        let restored = false;
        try {
            restored = await prepared.restore({ allowReplay: () => {
                if (!current() || !release || operation.released) return false;
                const resume = release;
                release = undefined;
                operation.released = true;
                resume();
                return current();
            }, owns: current, signal: operation.controller.signal }) && current();
        } catch (error) {
            if (current()) console.warn('[preview] Could not restore the previous story position:', error);
        } finally {
            if (transfer === operation) {
                if (restored) { transfer = undefined; unblock(); }
                else { discard(); refresh(); }
            }
        }
        return restored;
    };
    return {
        admit,
        discardContinuation: () => { discard(); refresh(); },
        getSnapshot: () => snapshot,
        isCurrent: (token: ExecutionToken) => { refresh(); return !snapshot.blocked && owns(token); },
        prepare,
        refresh,
        resumeTransfer,
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
}

function capturePreviewPoint(engine: Engine): () => boolean {
    const flow = engine.flow;
    const run = captureNativeExecutionRunLifetime(flow);
    if (!run) return () => false;
    if (isDebugExecutionOwned(engine)) {
        const epoch = debugExecutionEpoch(engine);
        return () => run() && debugExecutionEpoch(engine) === epoch;
    }
    const point = flow.currentPresentationContext;
    if (point?.provenance.origin.kind !== 'authored' || !flow.currentPresentationSettled) return () => false;
    return () => run() && engine.flow === flow && flow.currentPresentationContext === point && flow.currentPresentationSettled === true;
}

function readSourceState(): SourceState {
    const project = useProjectStore.getState();
    const paths = new Set([
        ...(isWriterScenePath(project.activeFile) ? [project.activeFile!] : []),
        ...Object.values(project.scenePaths).filter((path): path is string => isWriterScenePath(path)),
    ]);
    const errors: string[] = [];
    let pending = false;
    let sourceFile: string | undefined;
    for (const path of paths) {
        if (project.sceneDocuments[sceneDocumentKey(path)]?.status === 'pending') { pending = true; sourceFile ??= path; continue; }
        const record = currentSceneDocument(path);
        if (record?.status === 'pending') { pending = true; sourceFile ??= path; }
        else if (!record || record.status === 'unavailable') { errors.push(`Scene source is unavailable: ${path}`); sourceFile ??= path; }
        else if (!record.result.success) { errors.push(formatSceneDocumentErrors(record.result)); sourceFile ??= path; }
    }
    return { errors, pending, sourceFile };
}

const gate = createPreviewSourceGate({
    captureContinuation: capturePreviewContinuation,
    engine: () => useEngineBridgeStore.getState().engine,
    flush: purpose => { flushProjectSceneDocuments(purpose); },
    generation: () => useProjectStore.getState().projectGeneration,
    installedRevision: () => useEngineBridgeStore.getState().previewRevision,
    previewRevision: () => useProjectStore.getState().previewRevision,
    source: readSourceState,
});
let subscribed = false;
const claimedPlaytests = new WeakSet<object>();

export function canContinuePreview(gate: GateSnapshot, running: boolean, paused: boolean, allowTransfer = true): boolean {
    return running && (gate.blocked ? !gate.pending && gate.errors.length === 0 && (gate.canResume || (allowTransfer && gate.transferReady === true)) : paused);
}

export function discardPreviewContinuation(): void { gate.discardContinuation(); }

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

export function preparePreviewExecution(engine: Engine, purpose: string, explicit = false, intent: ExecutionIntent = 'start') {
    ensureSubscribed();
    return gate.prepare(engine, purpose, explicit, intent);
}

export function resumePreviewHandoff(engine: Engine): Promise<boolean> { return gate.resumeTransfer(engine); }

export function startPreparedPreviewExecution(token: ExecutionToken) { return gate.admit(token, 'start'); }

export function subscribePreviewSourceGate(listener: () => void): () => void {
    ensureSubscribed();
    return gate.subscribe(listener);
}

function ensureSubscribed(): void {
    if (subscribed) return;
    subscribed = true;
    useProjectStore.subscribe((project, previous) => {
        if (project.projectGeneration !== previous.projectGeneration || project.previewRevision === previous.previewRevision
            || project.sceneDocuments === previous.sceneDocuments) {
            gate.refresh();
            return;
        }
        const documents = Object.entries(project.sceneDocuments);
        const changed = documents.filter(([key, record]) => record !== previous.sceneDocuments[key]);
        const [key, record] = changed[0] ?? [];
        const draft = key === undefined ? undefined : previous.sceneDocuments[key];
        const settledDraft = changed.length === 1 && documents.length === Object.keys(previous.sceneDocuments).length
            && draft?.status === 'pending' && record?.status === 'settled' && record.result.success
            && draft.path === record.path && draft.epoch === record.epoch && draft.revision === record.revision && draft.text === record.text;
        gate.refresh(record?.path, settledDraft ? record.path : undefined);
    });
    useWorkbenchStore.subscribe(() => gate.refresh());
    useEngineBridgeStore.subscribe(() => gate.refresh());
    useEditorStore.subscribe((editor, previous) => {
        if (editor.previewLocale !== previous.previewLocale || editor.playTrigger !== previous.playTrigger || editor.stopTrigger !== previous.stopTrigger
            || editor.stepTrigger !== previous.stepTrigger || editor.pauseTrigger !== previous.pauseTrigger) gate.refresh();
    });
    gate.refresh();
}
