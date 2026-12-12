import type { Engine } from '../Engine';
import type { ExecutionContext } from '../types';
import type { MaterializedRollbackFrame, PortableRollbackSuffix } from './portableRollbackSuffix';
import type { RuntimeCheckpointHandle } from './runtimeCheckpointHistory';

import { SpriteHandler } from '../handlers/SpriteHandler';
import { WeatherHandler } from '../handlers/WeatherHandler';
import { AnimationManager } from '../managers/AnimationManager';
import { getBuiltinStoryAudioCheckpoint } from '../managers/audio/StoryAudioCheckpoint';
import { FlowManager } from '../managers/FlowManager';
import { builtinCheckpointSupport, captureBuiltinCheckpointSupport, isBuiltinCheckpointSupportCurrent } from './builtinCheckpointSupport';
import { hasActiveEngineRestore } from './engineRestoreOperation';
import { captureEngineCheckpointEnvironment } from './engineRestoreOwnership';
import { captureNativeExecutionRunIdentity } from './executionRun';
import { captureJointFlowHandlers, jointRestoreParticipants } from './jointRestoreRegistry';
import { captureNarrativeSnapshot } from './narrativeRestoreRegistry';
import { nativeCheckpointBindings } from './nativeCheckpointBindings';
import { createOwnedCheckpointExport } from './ownedContinuation';
import { packPortableRollbackSuffix } from './portableRollbackSuffix';
import { restoreNarrativeCheckpoint } from './restoreNarrativeCheckpoint';
import { RuntimeCheckpointHistory } from './runtimeCheckpointHistory';

export type CheckpointRestoreWitness = Readonly<{ isCurrent: () => boolean }>;
type CheckpointRestoreOptions = Readonly<{ restart?: boolean; signal?: AbortSignal }>;
class CheckpointNotReady extends Error {}
// eslint-disable-next-line @typescript-eslint/unbound-method -- Capture the native getter before callbacks.
const revealedSource = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'currentPresentationRevealed')!.get! as () => boolean;
const captureSource = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'captureContinuationCheckpoint')!.value as FlowManager['captureContinuationCheckpoint'];
const currentSource = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'isContinuationCheckpointCurrent')!.value as FlowManager['isContinuationCheckpointCurrent'];
const materializeSource = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'materializeContinuationCheckpoint')!.value as FlowManager['materializeContinuationCheckpoint'];
const releaseSource = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'releaseContinuationCheckpoint')!.value as FlowManager['releaseContinuationCheckpoint'];
const sourceStats = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'continuationCheckpointStats')!.value as FlowManager['continuationCheckpointStats'];
const finiteEffects = Object.getOwnPropertyDescriptor(AnimationManager.prototype, 'hasPendingFiniteEffects')!.value as AnimationManager['hasPendingFiniteEffects'];
const controllers = new WeakMap<object, NarrativeCheckpointController>();

export class NarrativeCheckpointController {
    get unavailableReason(): string | undefined { return this.#reason; }
    #anchor: { handle: RuntimeCheckpointHandle; replayCurrent: (() => boolean) | undefined } | undefined;
    #destroyed = false;
    #engine: Engine;
    #environment: Readonly<{ current: () => boolean }> | undefined;
    #history: RuntimeCheckpointHistory;
    #lastContext: ExecutionContext | undefined;
    #reason: string | undefined;
    #restore: AbortController | undefined;
    #restoreRevision = 0;
    #retry: ReturnType<typeof setTimeout> | undefined;

    #seen = new WeakSet<ExecutionContext>();

    constructor(engine: Engine) {
        this.#engine = engine;
        controllers.set(engine, this);
        const flow = engine.flow;
        this.#history = new RuntimeCheckpointHistory({
            capture: () => captureSource.call(flow),
            current: handle => currentSource.call(flow, handle),
            materialize: (handle, exportBatch) => materializeSource.call(flow, handle, exportBatch),
            release: handle => { releaseSource.call(flow, handle); },
            stats: () => sourceStats.call(flow),
        });
        engine.events.on('flow:presentation_settled', this.#onSettled);
        engine.events.on('choice:shown', this.#onChoice);
        engine.events.on('flow:execution', this.#onExecution);
    }

    adoptSuffixImport(token: object, sources: readonly object[]): void {
        if (this.#destroyed) throw new Error('Checkpoint history is closed.');
        const environment = this.#captureEnvironment();
        this.#history.commitImport(token, sources);
        this.#cancelRetry(); this.#environment = environment; this.#lastContext = undefined; this.#seen = new WeakSet();
        this.#setAnchor(this.#history.list().at(-1)?.handle); this.#reason = undefined;
    }

    backTarget(): RuntimeCheckpointHandle | undefined {
        const entries = this.list();
        const anchor = this.#anchor;
        if (anchor) return entries[entries.findIndex(entry => entry.handle === anchor.handle) - 1]?.handle;
        const offset = this.#lastContext && this.#lastContext === this.#engine.flow.currentPresentationContext ? 2 : 1;
        return entries.at(-offset)?.handle;
    }

    cancelRestore(): void {
        this.#restoreRevision++;
        const controller = this.#restore; this.#restore = undefined;
        controller?.abort();
    }

    capture(): RuntimeCheckpointHandle {
        this.#pruneEnvironment();
        const engine = this.#engine, flow = engine.flow;
        if (this.#destroyed || this.#restore || flow.isRestoringPresentation) throw new Error('Wait for a settled dialogue or shown choice.');
        if (!flow.currentPresentationSettled) {
            if (nativeCheckpointBindings(engine) && revealedSource.call(flow)) throw new CheckpointNotReady('Wait for other story commands to finish.');
            throw new Error('Wait for a settled dialogue or shown choice.');
        }
        const context = flow.currentPresentationContext;
        if (!context || this.#seen.has(context)) throw new Error('This interaction already has a checkpoint.');
        const unsupported = builtinCheckpointSupport(flow);
        if (unsupported) throw new Error(unsupported);
        if (!nativeCheckpointBindings(engine)) throw new Error('Native checkpoint manager bindings are unavailable.');
        const environment = this.#environment ??= this.#captureEnvironment();
        if (!(engine.animations instanceof AnimationManager) || Object.getPrototypeOf(engine.animations) !== AnimationManager.prototype
            || Object.hasOwn(engine.animations, 'hasPendingFiniteEffects') || Object.getOwnPropertyDescriptor(AnimationManager.prototype, 'hasPendingFiniteEffects')?.value !== finiteEffects) throw new Error('Animation manager checkpoint state is unavailable.');
        const handlers = captureJointFlowHandlers(flow);
        if (finiteEffects.call(engine.animations) || handlers.some(([, handler]) => (handler instanceof SpriteHandler || handler instanceof WeatherHandler) && handler.hasPendingFiniteEffects())) throw new CheckpointNotReady('Wait for finite presentation effects to finish.');
        const bgm = handlers.find(([type]) => type === 'bgm')?.[1], sfx = handlers.find(([type]) => type === 'sfx')?.[1];
        const adapter = bgm && sfx && getBuiltinStoryAudioCheckpoint(engine.audio, { bgm, sfx });
        const audio = adapter?.capture();
        if (!audio) throw new CheckpointNotReady('Wait for owned story audio to settle.');
        const snapshot = captureNarrativeSnapshot({ flow, history: engine.history, items: engine.items, scene: engine.scenes, state: engine.stateManager }, engine);
        if (audio.bgm) snapshot.payload.system.bgm = audio.bgm.source.kind === 'url' ? audio.bgm.source.url : audio.bgm.source.source;
        else delete snapshot.payload.system.bgm;
        const owns = () => !this.#destroyed && !this.#restore && flow.currentPresentationContext === context && flow.currentPresentationSettled === true
            && !flow.isRestoringPresentation && environment.current() && snapshot.current();
        const dialogue = context.commandType === 'choice' ? { speaker: '', text: 'Choice' } : snapshot.payload.system.dialogue;
        const handle = this.#history.capture(snapshot.payload, { scene: context.executionScene.slice(0, 512), ...(dialogue ? { speaker: dialogue.speaker.slice(0, 512), text: dialogue.text.slice(0, 512) } : {}) }, owns, { audio }, context.executionScene);
        this.#seen.add(context); this.#lastContext = context; this.#reason = undefined;
        engine.events.emit('checkpoint:changed');
        return handle;
    }

    clear(): void {
        this.#retireHistory();
        this.#engine.events.emit('checkpoint:changed');
    }

    destroy(): void {
        if (this.#destroyed) return;
        this.#destroyed = true;
        this.#engine.events.off('flow:presentation_settled', this.#onSettled);
        this.#engine.events.off('choice:shown', this.#onChoice);
        this.#engine.events.off('flow:execution', this.#onExecution);
        this.clear();
    }

    exportSuffix(primary: MaterializedRollbackFrame, owns: () => boolean, requireComplete = false): PortableRollbackSuffix | undefined {
        this.#pruneEnvironment();
        const engine = this.#engine, flow = engine.flow;
        if (this.#destroyed || this.#restore || !flow.currentPresentationSettled || !nativeCheckpointBindings(engine) || !owns()) return;
        if (!(engine.animations instanceof AnimationManager) || Object.hasOwn(engine.animations, 'hasPendingFiniteEffects') || finiteEffects.call(engine.animations)
            || captureJointFlowHandlers(flow).some(([, handler]) => (handler instanceof SpriteHandler || handler instanceof WeatherHandler) && handler.hasPendingFiniteEffects())) return;
        const entries = this.#history.list();
        const anchor = this.#anchor;
        const atAnchor = !!anchor && entries.at(-1)?.handle === anchor.handle;
        // A replayed choice stays active while it waits for input.
        if (flow.isRestoringPresentation && (!atAnchor || hasActiveEngineRestore(engine) || !anchor.replayCurrent?.())) return;
        if (atAnchor || (this.#lastContext && this.#lastContext === flow.currentPresentationContext)) entries.pop();
        if (requireComplete && entries.length > 15) return;
        const exportBatch = createOwnedCheckpointExport();
        const frames = entries.slice(-15).map(entry => this.#history.materialize(entry.handle, owns, exportBatch) as MaterializedRollbackFrame);
        const suffix = packPortableRollbackSuffix([...frames, primary]);
        if (!owns()) throw new Error('Narrative save ownership changed while exporting checkpoints.');
        if (requireComplete && suffix?.frames.length !== frames.length + 1) return;
        return suffix;
    }

    list() { this.#pruneEnvironment(); return this.#history.list(); }

    prepareSuffixImport(suffix: PortableRollbackSuffix): Readonly<{ current: () => boolean }> {
        if (this.#destroyed) throw new Error('Checkpoint history is closed.');
        return this.#history.prepareImport(suffix.frames.map(frame => ({ metadata: frame.metadata, payload: frame.payload,
            resources: frame.resources, scene: suffix.sources[frame.source].scene })));
    }

    async restore(handle: RuntimeCheckpointHandle, isCurrent: () => boolean, { restart = true, signal }: CheckpointRestoreOptions = {}): Promise<CheckpointRestoreWitness | undefined> {
        if (this.#destroyed) throw new Error('Checkpoint history is closed.');
        const revision = this.#restoreRevision;
        const runIdentity = restart ? undefined : captureNativeExecutionRunIdentity(this.#engine.flow);
        const live = () => !this.#destroyed && !signal?.aborted && (restart || runIdentity?.() === true);
        if (!live() || !isCurrent() || !live() || this.#restoreRevision !== revision) throw new Error('Checkpoint restore owner changed.');
        this.#pruneEnvironment();
        const environment = this.#environment;
        if (!environment || !this.#history.list().some(entry => entry.handle === handle)) throw new Error('Checkpoint is foreign, expired or released.');
        if (!live() || this.#restoreRevision !== revision) throw new Error('Checkpoint restore owner changed.');
        this.#cancelRetry();
        const previous = this.#restore;
        const controller = new AbortController();
        // Publish before abort listeners can start another restore.
        this.#restore = controller;
        const request = ++this.#restoreRevision;
        const active = () => live() && this.#restoreRevision === request && !controller.signal.aborted;
        const authorized = () => active() && isCurrent() && environment.current() && active();
        const owns = () => this.#restore === controller && authorized();
        const abort = () => { controller.abort(); };
        signal?.addEventListener('abort', abort, { once: true });
        try {
            if (signal?.aborted) abort();
            previous?.abort();
            const frame = this.#history.read(handle, owns);
            const restored = await restoreNarrativeCheckpoint(this.#engine, frame, owns, controller.signal, () => {
                this.#history.discardAfter(handle); this.#setAnchor(handle);
            }, restart);
            if (!restored) {
                if (owns()) this.#engine.events.emit('checkpoint:changed');
                return;
            }
            let valid = true;
            const witness = Object.freeze({ isCurrent: () => {
                if (!valid) return false;
                try { if (!authorized() || !restored()) valid = false; } catch { valid = false; }
                return valid;
            } });
            if (!witness.isCurrent()) throw new Error('The restored checkpoint was superseded.');
            this.#engine.events.emit('checkpoint:changed');
            if (!witness.isCurrent()) throw new Error('The restored checkpoint was superseded.');
            return witness;
        } finally {
            signal?.removeEventListener('abort', abort);
            if (this.#restore === controller) this.#restore = undefined;
        }
    }

    stats() { this.#pruneEnvironment(); return this.#history.stats(); }

    #cancelRetry(): void { if (this.#retry !== undefined) clearTimeout(this.#retry); this.#retry = undefined; }

    #captureEnvironment(): Readonly<{ current: () => boolean }> {
        const environment = captureEngineCheckpointEnvironment(this.#engine);
        const support = captureBuiltinCheckpointSupport(this.#engine.flow);
        return Object.freeze({ current: () => environment.current() && isBuiltinCheckpointSupportCurrent(support) && nativeCheckpointBindings(this.#engine) });
    }

    #onChoice = () => { const context = this.#engine.flow.currentPresentationContext; if (context) this.#onSettled(context); };

    #onExecution = () => {
        if (this.#retry !== undefined && (!nativeCheckpointBindings(this.#engine) || !revealedSource.call(this.#engine.flow))) this.#cancelRetry();
        if (this.#restore || this.#engine.flow.isRestoringPresentation || !this.#anchor) return;
        try { this.#history.discardAfter(this.#anchor.handle); } catch { /* Source replacement already retired this branch. */ }
        this.#anchor = undefined;
    };

    #onSettled = (context: ExecutionContext) => {
        if (this.#destroyed || this.#restore || this.#engine.flow.isRestoringPresentation || context !== this.#engine.flow.currentPresentationContext || this.#seen.has(context)) return;
        try { this.capture(); }
        catch (error) {
            this.#reason = error instanceof Error ? error.message : 'Checkpoint capture is unavailable.';
            if (error instanceof CheckpointNotReady && this.#retry === undefined) this.#retry = setTimeout(() => {
                this.#retry = undefined; this.#onSettled(context);
            }, 50);
        }
    };

    #pruneEnvironment(): void {
        if (!this.#environment || this.#environment.current()) return;
        this.#reason = 'Checkpoint history retired because the game environment changed.';
        this.#retireHistory();
    }

    #retireHistory(): void {
        this.#cancelRetry();
        this.#history.clear();
        this.#environment = undefined;
        this.#anchor = undefined;
        this.#lastContext = undefined;
        this.#seen = new WeakSet();
        this.cancelRestore();
    }

    #setAnchor(handle: RuntimeCheckpointHandle | undefined): void {
        const { flow, scenes } = this.#engine;
        this.#anchor = handle && { handle, replayCurrent: jointRestoreParticipants(scenes, flow).flow.captureCheckpointReplay() };
    }
}

const exportSuffix = Object.getOwnPropertyDescriptor(NarrativeCheckpointController.prototype, 'exportSuffix')!.value as NarrativeCheckpointController['exportSuffix'];
const prepareSuffixImport = Object.getOwnPropertyDescriptor(NarrativeCheckpointController.prototype, 'prepareSuffixImport')!.value as NarrativeCheckpointController['prepareSuffixImport'];
const adoptSuffixImport = Object.getOwnPropertyDescriptor(NarrativeCheckpointController.prototype, 'adoptSuffixImport')!.value as NarrativeCheckpointController['adoptSuffixImport'];

export function exportEngineRollbackSuffix(engine: object, primary: MaterializedRollbackFrame, owns: () => boolean, requireComplete = false): PortableRollbackSuffix | undefined {
    const controller = controllers.get(engine);
    return controller ? exportSuffix.call(controller, primary, owns, requireComplete) : undefined;
}

export function prepareEngineRollbackSuffix(engine: object, suffix: PortableRollbackSuffix) {
    const controller = controllers.get(engine);
    if (!controller) throw new Error('Native checkpoint history is unavailable.');
    const token = prepareSuffixImport.call(controller, suffix);
    return { current: token.current, install: (sources: readonly object[]) => { adoptSuffixImport.call(controller, token, sources); } };
}

export function releaseRollbackSources(flow: object, sources: readonly object[]): void {
    for (const source of sources) releaseSource.call(flow, source);
}
