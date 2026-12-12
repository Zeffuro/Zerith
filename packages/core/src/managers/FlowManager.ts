import type { EngineConfig } from '../EngineConfig';
import type { CommandHandlerRegistry, RegisteredCommandHandler } from '../interfaces/ICommandHandler';
import type { IEventBus, IFlowManager, ISceneManager } from '../interfaces/managers';
import type { OwnedVersion } from '../runtime/ownedContent';
import type { OwnedQueueEntry } from '../runtime/ownedQueue';
import type { ReproducerRender } from '../runtime/reproducerRender';
import type { BaseCommand, CommandInjection, CommandInvocation, CommandProvenance, ExecutionContext } from '../types';
import type { Logger } from '../utils/Logger';
import type { FlowContinuation, PresentationReplay } from './flowContinuation';

import { createAuthoredReadFlowRegistrar, registerAuthoredReadPresentation } from '../runtime/authoredReadIdentity';
import { invalidateAccessibleChoice, readAccessibleChoice } from '../runtime/choiceAccessibility';
import { authoredProvenance, snapshotProvenance, unknownProvenance } from '../runtime/commandProvenance';
import { flowContinuationMatches } from '../runtime/continuationContent';
import { beginExecutionEntryDispatch, beginExecutionEntryPump, cancelExecutionEntryDispatch, closeExecutionEntryWindow, consumeExecutionEntry, executionEntryCancelled, finishExecutionEntryDispatch, finishExecutionEntryPump, holdNativeExecutionEntry, openExecutionEntry, registerExecutionEntryFlow, retireExecutionEntryFlow, retireExecutionEntryScene, setExecutionEntryPaused, waitForExecutionEntry, wakeExecutionEntry } from '../runtime/executionEntryHold';
import { beginExecutionRun, captureNativeExecutionRunIdentity, isExecutionRunEntryCurrent, registerExecutionRunFlow, retireExecutionRun, stampExecutionRunEntry } from '../runtime/executionRun';
import { FlowCommandQueue } from '../runtime/flowCommandQueue';
import { captureRestoreFields, captureRestorePrototype, restoreSequenceCurrent } from '../runtime/jointRestoreGuards';
import { registerJointFlow } from '../runtime/jointRestoreRegistry';
import { stageJointFlow } from '../runtime/jointRestoreStaging';
import { narrativeDataCurrent, snapshotNarrativeData } from '../runtime/narrativeRestoreData';
import { nativeDialogueSettlement, stampNativeDialogueExecution } from '../runtime/nativeDialogueSettlement';
import { dispatchNativeChoice, markNativeChoiceShown, readNativeChoicePresentation, registerNativeShownChoiceFlow } from '../runtime/nativeShownChoice';
import { freezeOwned } from '../runtime/ownedContent';
import { admitOwnedContinuation, ownedContinuationRecord } from '../runtime/ownedContinuation';
import { childOwnedEntries } from '../runtime/ownedEntry';
import { ownedEntryRecord } from '../runtime/ownedEntry';
import { captureNativeFlowContent } from '../runtime/ownedFlowGuards';
import { OwnedFlowState } from '../runtime/ownedFlowState';
import { beginPresentationExecution, finishPresentationExecution, type PresentationDispatch, retireHandlerPresentationExecutions, retirePresentationExecutions, waitForPresentationTask } from '../runtime/presentationExecution';
import { remapProvenanceFrames } from '../runtime/provenanceFrames';
import { runtimeProvenance } from '../runtime/provenancePacket';
import { captureProvenancePacket, validateProvenancePacket } from '../runtime/provenanceValidation';
import { bindReproducerRender } from '../runtime/reproducerRender';
import { SchemaRegistry } from '../schemas';
import { canonicalContinuationJson, parseFlowContinuation } from './flowContinuation';

export interface FlowManagerDeps {
    events: IEventBus;
    handlers: CommandHandlerRegistry;
    logger: Logger;
    onSceneNavigation?: EngineConfig['onSceneNavigation'];
    scenes: ISceneManager;
}

// Model adoption only wakes resolvers created by this captured native constructor.
const restoreHandlerEntries = Reflect.get(Map.prototype, 'entries');
const readNativeHandler = Reflect.get(Map.prototype, 'get') as (key: string) => RegisteredCommandHandler | undefined;
const retireOwnedState = Reflect.get(OwnedFlowState.prototype, 'retireIfUnshared');
const checkpointCurrent = Reflect.get(OwnedFlowState.prototype, 'currentCheckpoint');
const checkpointRelease = Reflect.get(OwnedFlowState.prototype, 'releaseCheckpoint');
const checkpointSource = Reflect.get(OwnedFlowState.prototype, 'checkpointSource');
const SuspensionPromise = Promise;
const nativeWaiterHas = Reflect.get(WeakSet.prototype, 'has');
const nativeWaiterAdd = Reflect.get(WeakSet.prototype, 'add');
const clearExecutions = Reflect.get(Set.prototype, 'clear');
const restoreSetValues = Reflect.get(Set.prototype, 'values');
// eslint-disable-next-line @typescript-eslint/unbound-method -- Capture the built-in getter before callbacks.
const restoreQueueVersion = Object.getOwnPropertyDescriptor(FlowCommandQueue.prototype, 'version')!.get!;
const restoreQueueMap = Reflect.get(FlowCommandQueue.prototype, 'map');
const nativeChoiceQueue = captureRestorePrototype(FlowCommandQueue.prototype);
const nativeChoiceState = captureRestorePrototype(OwnedFlowState.prototype);

type RuntimePresentation = { execution?: ExecutionContext; owned?: OwnedQueueEntry; provenance: CommandProvenance; render?: ReproducerRender } & PresentationReplay;

export class FlowManager implements IFlowManager {
    static #nativeChoiceMethods = {
        completePresentation: Object.getOwnPropertyDescriptor(FlowManager.prototype, 'completePresentation')!.value as FlowManager['completePresentation'],
        consumeSkip: Object.getOwnPropertyDescriptor(FlowManager.prototype, 'consumeSkip')!.value as FlowManager['consumeSkip'],
        injectCommands: Object.getOwnPropertyDescriptor(FlowManager.prototype, 'injectCommands')!.value as FlowManager['injectCommands'],
    };
    // Native stop dispatches reset dynamically, so entry leases require this binding.
    static #nativeEntryReset = Reflect.getOwnPropertyDescriptor(FlowManager.prototype, 'reset')!.value!;
    static #nativeRunStart = Reflect.getOwnPropertyDescriptor(FlowManager.prototype, 'start')!.value as FlowManager['start'];
    static #nativeRunStop = Reflect.getOwnPropertyDescriptor(FlowManager.prototype, 'stop')!.value as FlowManager['stop'];
    static #registerReadOwner = createAuthoredReadFlowRegistrar(FlowManager.prototype);
    public get currentInteraction(): 'choice' | 'dialogue' | undefined { return this.presentation?.kind; }

    public get currentPresentationContext(): ExecutionContext | undefined { return this.presentation?.execution; }

    public get currentPresentationRevealed(): boolean {
        const context = this.presentation?.execution;
        if (!context || context.generation !== this.executionGeneration) return false;
        return this.presentation?.kind === 'choice' ? this.shownChoice === context
            : this.settledDialogue === context && nativeDialogueSettlement(readNativeHandler.call(this.handlers, 'dialogue'), context) !== false;
    }

    public get currentPresentationSettled(): boolean {
        const context = this.presentation?.execution;
        if (!context || context.generation !== this.executionGeneration) return false;
        const active = [...this.executingCommands].filter(entry => entry.generation === this.executionGeneration);
        const ready = this.presentation?.kind === 'choice' ? this.shownChoice === context
            : this.settledDialogue === context && nativeDialogueSettlement(readNativeHandler.call(this.handlers, 'dialogue'), context) !== false;
        return ready && !active.some(entry => entry.context !== context);
    }

    public get isBusy(): boolean {
        return this.isExecuting;
    }

    public get isPaused(): boolean {
        return this.paused;
    }

    public get isRestoringPresentation(): boolean {
        return this.restoringPresentation;
    }

    public get isStarted(): boolean {
        return this.started;
    }

    public get lastSavePoint(): number {
        return this._lastSavePoint;
    }

    private _lastSavePoint = 0;
    #nativeSuspensionWaiters = new WeakSet<() => void>();
    private destroyed = false;
    private readonly events: IEventBus;
    private readonly executingCommands = new Set<{ command: BaseCommand; context?: ExecutionContext; generation: number }>();
    private executionGeneration = 0;
    private handlerRevision = 0;
    private readonly handlers: CommandHandlerRegistry;
    private injectedCommands = new FlowCommandQueue();
    private isExecuting = false;
    private readonly logger: Logger;
    private occurrence = 0;
    private readonly onSceneNavigation?: EngineConfig['onSceneNavigation'];
    private ownedState = new OwnedFlowState();
    private paused = false;
    private pendingReplay: RuntimePresentation | undefined;
    private presentation: RuntimePresentation | undefined;
    private restoringPresentation = false;
    private readonly scenes: ISceneManager;
    private selectingCommand = false;
    private settledDialogue?: ExecutionContext;
    private shownChoice?: ExecutionContext;
    private skipRequested = false;
    private started = false;
    private stepRemaining = 0;
    private readonly suspensionTokens = new Set<symbol>();
    private readonly suspensionWaiters = new Set<() => void>();
    private waitingHandler: RegisteredCommandHandler | undefined;
    constructor(deps: FlowManagerDeps) {
        this.events = deps.events;
        this.handlers = deps.handlers;
        this.logger = deps.logger;
        this.onSceneNavigation = deps.onSceneNavigation;
        this.scenes = deps.scenes;
        if (new.target === FlowManager) {
            const registry = this.handlers, source = this.scenes;
            const bindingsCurrent = () => Object.getPrototypeOf(this) === FlowManager.prototype
                && !Object.hasOwn(this, 'reset') && Object.getOwnPropertyDescriptor(FlowManager.prototype, 'reset')?.value === FlowManager.#nativeEntryReset
                && Object.getOwnPropertyDescriptor(this, 'scenes')?.value === source
                && Object.getOwnPropertyDescriptor(this, 'handlers')?.value === registry
                && Object.getPrototypeOf(registry) === Map.prototype && Reflect.ownKeys(registry).length === 0;
            registerExecutionEntryFlow(this, source, () => {
                if (!bindingsCurrent()) throw new Error('Native entry bindings changed.');
                const fields = captureRestoreFields(this, ['destroyed', 'executionGeneration', 'handlerRevision', 'handlers', 'scenes']);
                return () => bindingsCurrent() && fields();
            });
            const runBindingsCurrent = () => bindingsCurrent() && !this.destroyed
                && !Object.hasOwn(this, 'stop') && Object.getOwnPropertyDescriptor(FlowManager.prototype, 'stop')?.value === FlowManager.#nativeRunStop
                && !Object.hasOwn(this, 'start') && Object.getOwnPropertyDescriptor(FlowManager.prototype, 'start')?.value === FlowManager.#nativeRunStart;
            registerExecutionRunFlow(this, source, () => {
                const fields = captureRestoreFields(this, ['destroyed', 'executionGeneration', 'handlerRevision', 'handlers', 'scenes']);
                const table = [...restoreHandlerEntries.call(registry)] as [string, RegisteredCommandHandler][];
                const current = () => runBindingsCurrent() && this.started && fields()
                    && table.length === registry.size && table.every(([type, handler]) => readNativeHandler.call(registry, type) === handler);
                if (!current()) throw new Error('Native run bindings changed.');
                return current;
            }, () => runBindingsCurrent() ? FlowManager.#nativeRunStart.call(this) : undefined,
            () => FlowManager.#nativeRunStop.call(this));
            registerNativeShownChoiceFlow(this, source, (handler, command, context, events, cancelDispatch) => {
                const fields = captureRestoreFields(this, ['destroyed', 'events', 'executingCommands', 'executionGeneration', 'handlerRevision', 'handlers', 'injectedCommands', 'ownedState', 'scenes', 'suspensionTokens']);
                const cancellation = captureRestoreFields(this, ['destroyed', 'executionGeneration']);
                const activePresentation = this.presentation;
                const activeExecution = [...this.executingCommands].find(entry => entry.command === command && entry.context === context && entry.generation === this.executionGeneration);
                const run = captureNativeExecutionRunIdentity(this);
                const bindings = () => runBindingsCurrent() && Object.entries(FlowManager.#nativeChoiceMethods).every(([key, value]) => !Object.hasOwn(this, key)
                    && Object.getOwnPropertyDescriptor(FlowManager.prototype, key)?.value === value);
                const lifetime = () => bindings() && this.started && fields() && run?.() === true && isExecutionRunEntryCurrent(this, context) && events === this.events
                    && nativeChoiceQueue(this.injectedCommands) && this.injectedCommands.hasNativeChoiceQueue() && nativeChoiceState(this.ownedState)
                    && readNativeHandler.call(registry, 'choice') === handler && !!activeExecution && this.executingCommands.has(activeExecution);
                const presentation = () => lifetime() && this.presentation === activePresentation && this.presentation?.kind === 'choice'
                    && this.presentation.command === command && this.presentation.execution === context;
                if (!presentation()) throw new Error('The native choice presentation does not match this dispatch.');
                return { available: () => this.suspensionTokens.size === 0, cancel: cancelDispatch,
                    cleared: () => this.presentation === undefined && this.shownChoice === undefined, lifetime, presentation, shown: () => presentation() && this.shownChoice === context,
                    stop: () => {
                        if (!runBindingsCurrent() || !cancellation() || run?.() !== true) return false;
                        FlowManager.#nativeRunStop.call(this); return true;
                    } };
            });
        }
        this.events.on?.('choice:shown', this.onChoiceShown);
        if (new.target === FlowManager) registerJointFlow(this, {
            adopt: stage => {
                retireExecutionEntryFlow(this);
                retireOwnedState.call(this.ownedState, stage.state);
                this.executionGeneration++; this.injectedCommands = stage.queue; clearExecutions.call(this.executingCommands); this.ownedState = stage.state;
                this.occurrence = stage.occurrence; this.pendingReplay = stage.replay; this.presentation = undefined;
                this.waitingHandler = undefined; this.shownChoice = undefined; this.settledDialogue = undefined; this.restoringPresentation = false;
                this.selectingCommand = false; this.isExecuting = false; this.skipRequested = false; this.stepRemaining = 0;
                for (const resolve of restoreSetValues.call(this.suspensionWaiters) as Iterable<() => void>) resolve();
                clearExecutions.call(this.suspensionWaiters);
                // Abort listeners can invoke application code.
                retirePresentationExecutions(this, true);
            },
            capture: () => {
                const fields = captureRestoreFields(this, ['destroyed', 'executingCommands', 'executionGeneration', 'handlerRevision', 'handlers', 'injectedCommands', 'isExecuting', 'occurrence', 'ownedState', 'paused', 'pendingReplay', 'presentation', 'restoringPresentation', 'selectingCommand', 'settledDialogue', 'shownChoice', 'skipRequested', 'started', 'stepRemaining', 'suspensionTokens', 'suspensionWaiters', 'waitingHandler']);
                if (this.destroyed) throw new Error('Destroyed Flow cannot restore.');
                const queue = this.injectedCommands;
                const bindingsCurrent = () => Reflect.ownKeys(queue).length === 0 && Object.getPrototypeOf(queue) === FlowCommandQueue.prototype
                    && Object.getOwnPropertyDescriptor(FlowCommandQueue.prototype, 'version')?.get === restoreQueueVersion
                    && Object.getOwnPropertyDescriptor(FlowCommandQueue.prototype, 'map')?.value === restoreQueueMap;
                if (!bindingsCurrent()) throw new Error('Restore queue implementation changed.');
                const executions = [...restoreSetValues.call(this.executingCommands)], suspensions = [...restoreSetValues.call(this.suspensionTokens)], version = restoreQueueVersion.call(queue) as object;
                const waiters = [...restoreSetValues.call(this.suspensionWaiters)] as (() => void)[];
                const nativeWaiters = () => waiters.every(waiter => nativeWaiterHas.call(this.#nativeSuspensionWaiters, waiter));
                if (!nativeWaiters()) throw new Error('Untrusted suspension waiter cannot participate in joint restoration.');
                const content = () => ({ injected: restoreQueueMap.call(queue, (entry: import('../types').QueuedCommand) => ({ command: entry.command, provenance: entry.provenance })),
                    pending: this.pendingReplay ? { command: this.pendingReplay.command, kind: this.pendingReplay.kind, provenance: this.pendingReplay.provenance } : false,
                    presentation: this.presentation ? { command: this.presentation.command, kind: this.presentation.kind, provenance: this.presentation.provenance } : false });
                const table = [...restoreHandlerEntries.call(this.handlers)] as [string, RegisteredCommandHandler][];
                const tableCurrent = () => { const current = [...restoreHandlerEntries.call(this.handlers)] as [string, RegisteredCommandHandler][]; return current.length === table.length && table.every(([type, handler], index) => current[index][0] === type && current[index][1] === handler); };
                const native = captureNativeFlowContent(queue, this.scenes.getOwnedContent?.(), this.ownedState, [this.pendingReplay, this.presentation]);
                const snapshot = native ? undefined : snapshotNarrativeData(content());
                const identity = () => fields() && bindingsCurrent() && tableCurrent() && nativeWaiters() && version === restoreQueueVersion.call(queue) && restoreSequenceCurrent(executions, restoreSetValues.call(this.executingCommands))
                    && restoreSequenceCurrent(suspensions, restoreSetValues.call(this.suspensionTokens)) && restoreSequenceCurrent(waiters, restoreSetValues.call(this.suspensionWaiters));
                return { current: () => identity() && (native ? native() : narrativeDataCurrent(snapshot, content())), identity };
            },
            captureCheckpointReplay: () => {
                const replay = this.pendingReplay;
                const catalog = this.scenes.getOwnedContent?.();
                const navigation = this.scenes.getOwnedNavigation?.();
                if (!replay?.owned || !catalog || !navigation) return;
                const index = this.scenes.currentIndex;
                const fields = captureRestoreFields(this, ['destroyed', 'executionGeneration', 'ownedState']);
                return () => {
                    const context = this.presentation?.execution;
                    if (!context || !fields() || !this.started || !this.restoringPresentation || !this.currentPresentationSettled
                        || this.ownedState.entry(context, catalog) !== replay.owned || !isExecutionRunEntryCurrent(this, context)) return false;
                    const choice = replay.kind === 'choice' ? readNativeHandler.call(this.handlers, 'choice') : undefined;
                    return (replay.kind !== 'choice' || (!!choice && !!readAccessibleChoice(choice)))
                        && this.scenes.getOwnedNavigation?.() === navigation && this.scenes.currentIndex === index
                        && this.scenes.getOwnedContent?.() === catalog && fields();
                };
            },
            checkpoint: handle => checkpointSource.call(this.ownedState, handle),
            handlers: () => Object.freeze(([...restoreHandlerEntries.call(this.handlers)] as [string, RegisteredCommandHandler][]).map(entry => Object.freeze(entry))),
            isSuspended: () => this.suspensionTokens.size > 0,
            occurrence: () => this.occurrence,
            reproducerPresentation: () => {
                const catalog = this.scenes.getOwnedContent?.(), presentation = this.presentation;
                const context = presentation?.execution;
                if (!presentation || !context || !catalog || context.provenance.origin.kind !== 'authored') return;
                const content = captureNativeFlowContent(this.injectedCommands, catalog, this.ownedState, [presentation]);
                const current = () => this.started && !this.pendingReplay && !this.selectingCommand && this.presentation === presentation
                    && isExecutionRunEntryCurrent(this, context) && content?.() === true && this.currentPresentationSettled
                    && (presentation.kind === 'choice' ? !!readNativeChoicePresentation(this, context)
                        : !this.isExecuting && nativeDialogueSettlement(readNativeHandler.call(this.handlers, 'dialogue'), context) === true);
                if (current()) return Object.freeze({ command: presentation.command, context, current, kind: presentation.kind });
            },
            scenes: this.scenes,
            stage: scene => stageJointFlow(scene, this.occurrence),
        });
        if (new.target === FlowManager) FlowManager.#registerReadOwner(this, () => ({ destroyed: this.destroyed, generation: this.executionGeneration,
            owned: this.ownedState, presentation: this.presentation, scenes: this.scenes }));
    }

    public acquireSuspension(): () => void {
        if (this.destroyed) return () => {};
        const token = Symbol();
        this.suspensionTokens.add(token);
        return () => {
            if (!this.suspensionTokens.delete(token)) return;
            wakeExecutionEntry(this);
            if (this.suspensionTokens.size === 0) this.wakeSuspensionWaiters();
        };
    }

    public captureContinuationCheckpoint(): OwnedVersion {
        const catalog = this.scenes.getOwnedContent?.();
        const context = this.presentation?.execution;
        const presentationReady = this.currentPresentationSettled;
        const busy = (this.isExecuting && !presentationReady) || [...this.executingCommands].some(entry => entry.generation === this.executionGeneration && (!presentationReady || entry.context !== context));
        if (!catalog || !context || !this.started || !presentationReady || busy || this.selectingCommand || this.restoringPresentation || this.suspensionTokens.size > 0) throw new Error('A settled owned presentation is required.');
        const queue = this.injectedCommands.owned(catalog);
        if (!queue || !this.scenes.captureOwnedScene) throw new Error('Runtime continuation contains unowned state.');
        return this.ownedState.capture(this.scenes.captureOwnedScene(), queue, context, this.occurrence);
    }

    public captureSaveContinuation(): FlowContinuation {
        if (this.destroyed) throw new Error('A destroyed game cannot be saved.');
        if (this.selectingCommand) throw new Error('Wait for the current command to finish before saving.');
        for (const command of this.executingCommands) {
            if (command.generation === this.executionGeneration
                && this.presentation?.command !== command.command) {
                throw new Error('Wait for the current command to finish before saving.');
            }
        }
        if (this.waitingHandler && !this.presentation) throw new Error('This command cannot be safely resumed from a save.');
        const generation = this.executionGeneration;
        const schemaRevision = SchemaRegistry.revision;
        const queue = this.injectedCommands.version;
        const sceneName = this.scenes.currentSceneName;
        const index = this.scenes.currentIndex;
        const scene = this.scenes.captureSceneContinuation?.();
        if (!scene) throw new Error('Scene continuation is unavailable.');
        const replay = this.pendingReplay ?? this.presentation;
        const continuation = parseFlowContinuation({ ...scene, injectedCommands: this.injectedCommands.map(entry => entry.command), ...(replay ? { replay: { command: replay.command, kind: replay.kind } } : {}) });
        if (!continuation) throw new Error('Game continuation exceeds save limits or contains unsupported data.');
        const supportsProvenance = typeof this.scenes.readAuthoredUnit === 'function' && typeof this.scenes.isSceneContinuationCurrent === 'function';
        const runtime = supportsProvenance ? this.scenes.captureSceneProvenance?.() ?? continuation.runtimeScript.map(entry => entry.kind === 'original'
            ? authoredProvenance('scene', sceneName, [entry.originalIndex]) : unknownProvenance('runtime-injection')) : [];
        const packet = supportsProvenance ? captureProvenancePacket(continuation, { injected: this.injectedCommands.map(entry => entry.provenance),
            ...(replay ? { replay: replay.provenance } : {}), runtime: [...runtime] }, this.occurrence, sceneName, unit => this.scenes.readAuthoredUnit!(unit), reason => this.logger.warn(reason)) : undefined;
        const contentCurrent = !supportsProvenance || (this.scenes.isSceneContinuationCurrent!(sceneName, continuation)
            && flowContinuationMatches(continuation, this.injectedCommands.map(entry => entry.command), this.pendingReplay ?? this.presentation));
        if (!contentCurrent || generation !== this.executionGeneration || queue !== this.injectedCommands.version || replay !== (this.pendingReplay ?? this.presentation)
            || sceneName !== this.scenes.currentSceneName || index !== this.scenes.currentIndex || schemaRevision !== SchemaRegistry.revision) throw new Error('Game content or execution changed during provenance capture.');
        return packet ? { ...continuation, provenance: packet } : continuation;
    }

    public completePresentation(kind: 'choice'): void {
        if (this.presentation?.kind === kind) {
            const context = this.presentation.execution;
            if (![...this.executingCommands].some(entry => entry.context === context)) this.ownedState.release(context);
            this.presentation = undefined;
        }
        if (kind === 'choice') this.shownChoice = undefined;
    }

    public consumeSkip(): boolean {
        if (!this.skipRequested) {
            return false;
        }
        this.skipRequested = false;
        return true;
    }

    public continuationCheckpointStats(): { checkpoints: number; logicalBytes: number; resources: number } { return this.ownedState.stats(); }

    public destroy() {
        this.destroyed = true;
        this.started = false;
        retireExecutionEntryFlow(this, true);
        this.events.off?.('choice:shown', this.onChoiceShown);
        this.paused = false;
        setExecutionEntryPaused(this, false);
        this.suspensionTokens.clear();
        this.destroyHandlers();
        this.reset();
    }

    public destroyHandlers() {
        retireExecutionRun(this);
        retireExecutionEntryFlow(this);
        const handlers = [...new Set(this.handlers.values())];
        retireExecutionEntryFlow(this);
        this.handlers.clear();
        this.handlerRevision++;
        for (const handler of handlers) {
            try {
                void Promise.resolve(handler.destroy?.()).catch(error => this.logger.error(`Handler '${handler.type}' destroy failed: ${String(error)}`));
            } catch (error) {
                this.logger.error(`Handler '${handler.type}' destroy failed: ${String(error)}`);
            }
        }
    }

    public getHandler(type: BaseCommand['type']): RegisteredCommandHandler | undefined {
        return this.handlers.get(type);
    }

    public holdExecutionEntry(context: ExecutionContext) { return holdNativeExecutionEntry(this, context); }

    public injectCommands(commands: BaseCommand[], metadata?: CommandInjection) {
        if (commands.length === 0 || (metadata && metadata.owner.generation !== this.executionGeneration)) return;
        retireExecutionEntryFlow(this);
        const catalog = this.scenes.getOwnedContent?.();
        if (catalog) {
            const generation = this.executionGeneration;
            const epoch = catalog.epoch;
            const version = this.injectedCommands.version;
            try {
                const parent = this.ownedState.entry(metadata?.owner, catalog);
                const owned = childOwnedEntries(catalog, commands, metadata?.entries ?? [], parent);
                if (generation !== this.executionGeneration) return;
                if (epoch !== catalog.epoch || catalog !== this.scenes.getOwnedContent?.() || version !== this.injectedCommands.version) { this.stop(); return; }
                retireExecutionEntryFlow(this);
                if (!this.injectedCommands.prependOwned(catalog, owned)) this.logger.warn('Owned checkpoint tracking is unavailable for a mixed or over-budget queue.');
            } catch (error) {
                if (generation === this.executionGeneration) { this.logger.error(`Owned command admission failed: ${String(error)}`); this.stop(); }
            }
            return;
        }
        const entries = commands.map((command, index) => ({ command,
            provenance: metadata?.entries[index] ? snapshotProvenance(metadata.entries[index]) : unknownProvenance('external-injection') }));
        retireExecutionEntryFlow(this);
        this.injectedCommands.prepend(entries);
    }

    public isContinuationCheckpointCurrent(handle: OwnedVersion): boolean {
        const descriptor = Object.getOwnPropertyDescriptor(this, 'ownedState');
        try { return !!descriptor && Object.hasOwn(descriptor, 'value') && checkpointCurrent.call(descriptor.value as OwnedFlowState, handle); } catch { return false; }
    }

    public markPresentationSettled(context: ExecutionContext): boolean {
        if (this.destroyed || !this.started || this.presentation?.kind !== 'dialogue' || this.presentation.execution !== context
            || context.generation !== this.executionGeneration || this.settledDialogue === context
            || nativeDialogueSettlement(readNativeHandler.call(this.handlers, 'dialogue'), context) === false) return false;
        const active = [...this.executingCommands].filter(entry => entry.generation === this.executionGeneration);
        if (!active.some(entry => entry.context === context)) return false;
        // The reveal stays recorded while other executions defer checkpoint readiness.
        this.settledDialogue = context;
        return true;
    }

    public materializeContinuationCheckpoint(handle: OwnedVersion, exportBatch?: object): FlowContinuation {
        const catalog = this.scenes.getOwnedContent?.();
        const generation = this.executionGeneration;
        const navigation = this.scenes.getOwnedNavigation?.();
        if (!catalog) throw new Error('Owned checkpoint session changed.');
        const result = this.ownedState.materialize(handle, catalog, exportBatch);
        if (generation !== this.executionGeneration || catalog !== this.scenes.getOwnedContent?.() || navigation !== this.scenes.getOwnedNavigation?.()) throw new Error('Checkpoint request changed during validation.');
        return result;
    }

    public pause() {
        if (this.destroyed || !this.started) return;
        this.stepRemaining = 0;
        this.paused = true;
        setExecutionEntryPaused(this, true);
        if (!this.isExecuting) {
            this.emitPaused();
        }
    }

    public async playNext() {
        await this.playCommands(false);
    }

    public registerHandler(handler: RegisteredCommandHandler) {
        retireExecutionRun(this);
        retireExecutionEntryFlow(this);
        // Handler metadata may reenter playback before this registry update.
        const type = handler.type;
        retireExecutionEntryFlow(this);
        const previous = this.handlers.get(type);
        this.handlers.set(type, handler);
        this.handlerRevision++;
        if (previous && previous !== handler) retireHandlerPresentationExecutions(this, type, previous);
    }

    public registerHandlers(handlers: RegisteredCommandHandler[]) {
        for (const handler of handlers) {
            this.registerHandler(handler);
        }
    }

    public releaseContinuationCheckpoint(handle: OwnedVersion): boolean {
        const descriptor = Object.getOwnPropertyDescriptor(this, 'ownedState');
        try { return !!descriptor && Object.hasOwn(descriptor, 'value') && checkpointRelease.call(descriptor.value as OwnedFlowState, handle); } catch { return false; }
    }


    public async requestAutomaticContinuation(handler: RegisteredCommandHandler): Promise<void> {
        const generation = this.executionGeneration;
        if (this.destroyed || !this.started || this.paused || this.waitingHandler !== handler || !handler.autoNext) return;
        if (this.suspensionTokens.size > 0) await this.waitForSuspensions(generation);
        if (generation !== this.executionGeneration || this.destroyed || !this.started
            || this.paused || this.waitingHandler !== handler || !handler.autoNext) return;
        await this.playCommands(true);
    }

    public requestSkip() {
        if (this.isExecuting) {
            this.skipRequested = true;
            this.events.emit('flow:skip_requested');
        }
    }

    public reset() {
        retireExecutionEntryFlow(this);
        this.executionGeneration += 1;
        // Caller-owned suspensions survive playback resets.
        this.wakeSuspensionWaiters();
        this.injectedCommands.clear();
        this.ownedState.reset();
        this.executingCommands.clear();
        this.pendingReplay = undefined;
        this.shownChoice = undefined;
        this.settledDialogue = undefined;
        this.presentation = undefined;
        this.restoringPresentation = false;
        this.selectingCommand = false;
        this.isExecuting = false;
        this.paused = false;
        setExecutionEntryPaused(this, false);
        this.skipRequested = false;
        this.stepRemaining = 0;
        this.waitingHandler = undefined;
        retirePresentationExecutions(this);
        invalidateAccessibleChoice(this);
    }

    public resetHandlers(except: readonly string[] = [], owns: () => boolean = () => true) {
        const identity = captureNativeExecutionRunIdentity(this);
        const current = () => owns() && (!identity || identity());
        if (!current()) return;
        retireExecutionRun(this);
        retireExecutionEntryFlow(this);
        const excluded = new Set(except);
        const pending = new Set<RegisteredCommandHandler>();
        for (const [type, handler] of restoreHandlerEntries.call(this.handlers) as Iterable<[string, RegisteredCommandHandler]>) if (!excluded.has(type)) pending.add(handler);
        const failures: unknown[] = [];
        for (const handler of pending) {
            if (!current()) return;
            try { handler.reset?.(); } catch (error) { failures.push(error); }
            if (!current()) return;
        }
        if (failures.length > 0) throw new AggregateError(failures, 'Command handler cleanup failed.');
    }

    public restoreSaveContinuation(continuation: FlowContinuation): void {
        const schemaRevision = SchemaRegistry.revision;
        const generation = this.executionGeneration;
        const sceneName = this.scenes.currentSceneName;
        const index = this.scenes.currentIndex;
        const parsed = parseFlowContinuation(continuation, reason => this.logger.warn(reason));
        if (this.destroyed || this.isExecuting || !parsed || generation !== this.executionGeneration
            || sceneName !== this.scenes.currentSceneName || index !== this.scenes.currentIndex) throw new Error('Save continuation cannot be restored.');
        if (parsed.provenance && !this.scenes.readAuthoredUnit) this.logger.warn('Runtime provenance restore discarded: authored sources are unavailable.');
        let packet = this.scenes.readAuthoredUnit ? validateProvenancePacket(parsed, this.scenes.currentSceneName,
            unit => this.scenes.readAuthoredUnit!(unit), reason => this.logger.warn(reason)) : undefined;
        if (packet && (this.scenes.currentIndex !== parsed.nextIndex || canonicalContinuationJson(this.scenes.script) !== canonicalContinuationJson(parsed.runtimeScript.map(entry => entry.command)))) {
            this.logger.warn('Runtime provenance restore discarded: runtime alignment changed.'); packet = undefined;
        }
        if (generation !== this.executionGeneration || schemaRevision !== SchemaRegistry.revision || this.destroyed || this.isExecuting || sceneName !== this.scenes.currentSceneName
            || index !== this.scenes.currentIndex) throw new Error('Execution changed while restoring provenance.');
        if (packet) {
            const remapped = remapProvenanceFrames(packet, this.occurrence);
            packet = remapped.packet; this.occurrence = remapped.maximum;
        }
        const catalog = this.scenes.getOwnedContent?.();
        const ownedAdmission = catalog && this.scenes.adoptOwnedContinuation ? admitOwnedContinuation(catalog, sceneName, { ...parsed, provenance: packet }, reason => this.logger.warn(reason)) : undefined;
        const ownedRecord = ownedAdmission ? ownedContinuationRecord(ownedAdmission) : undefined;
        if (ownedAdmission) {
            if (generation !== this.executionGeneration || schemaRevision !== SchemaRegistry.revision || this.isExecuting || this.destroyed
                || catalog !== this.scenes.getOwnedContent?.() || !this.scenes.isSceneContinuationCurrent?.(sceneName, parsed)) throw new Error('Execution or content changed during owned restore validation.');
            this.scenes.adoptOwnedContinuation!(ownedAdmission);
        } else this.scenes.restoreSceneProvenance?.(packet ? runtimeProvenance(packet, parsed, sceneName) : undefined);
        if (generation !== this.executionGeneration || this.destroyed || this.isExecuting) throw new Error('Execution changed while adopting provenance.');
        this.executionGeneration++;
        this.wakeSuspensionWaiters();
        if (ownedRecord) this.injectedCommands.adopt(ownedRecord.queue);
        else this.injectedCommands.replace(parsed.injectedCommands.map((command, index) => ({ command: catalog ? freezeOwned(command) : command, provenance: packet?.injected[index] ? snapshotProvenance(packet.injected[index]) : unknownProvenance('continuation-restore') })));
        this.ownedState.reset();
        this.pendingReplay = ownedRecord?.replay && ownedRecord.replayEntry ? { ...ownedRecord.replay, owned: ownedRecord.replayEntry, provenance: ownedRecord.replayEntry.provenance }
            : (parsed.replay ? { ...parsed.replay, command: catalog ? freezeOwned(parsed.replay.command) : parsed.replay.command, provenance: packet?.replay ? snapshotProvenance(packet.replay) : unknownProvenance('continuation-restore') } : undefined);
        this.presentation = undefined;
        this.settledDialogue = undefined;
        this.waitingHandler = undefined;
        this.restoringPresentation = false;
        retirePresentationExecutions(this);
    }

    public resume() {
        if (this.destroyed || !this.started || !this.paused) return;
        this.paused = false;
        setExecutionEntryPaused(this, false);
        this.stepRemaining = 0;
        this.events.emit('flow:resumed', this.scenes.currentSceneName, this.scenes.currentIndex);
        void this.playCommands(true);
    }

    public async runCommand(command: BaseCommand, metadata?: CommandInvocation, owned?: false | OwnedQueueEntry) {
        const signal = metadata?.signal;
        if (signal?.aborted || this.destroyed || (metadata?.owner && metadata.owner.generation !== this.executionGeneration)) return;
        const dispatch = beginExecutionEntryDispatch(this);
        try {
            const generation = this.executionGeneration;
            const commandType = command.type;
            const scene = signal ? this.scenes.currentSceneName : undefined;
            const catalog = this.scenes.getOwnedContent?.();
            const catalogEpoch = catalog?.epoch;
            const current = () => (!signal || (!signal.aborted && scene === this.scenes.currentSceneName
                && catalog === this.scenes.getOwnedContent?.() && catalogEpoch === catalog?.epoch))
                && !this.destroyed && generation === this.executionGeneration && !signal?.aborted;
            const typeUnchanged = () => {
                if (command.type === commandType) return true;
                this.logger.error('Runtime command type changed before dispatch. Playback stopped; check flow:execution listeners.');
                this.stop();
                return false;
            };
            if (catalog && owned !== false) {
                if (owned) {
                    try { ownedEntryRecord(owned, catalog); if (owned.command !== command) owned = undefined; } catch { owned = undefined; }
                }
                if (!owned) {
                    const epoch = catalog.epoch;
                    owned = childOwnedEntries(catalog, [command], [metadata?.provenance ?? unknownProvenance('direct-command')], this.ownedState.entry(metadata?.owner, catalog))[0];
                    if (!current() || epoch !== catalog.epoch || catalog !== this.scenes.getOwnedContent?.()) return;
                    command = owned.command;
                }
            }
            const provenance = (owned || undefined)?.provenance ?? (metadata?.provenance ? snapshotProvenance(metadata.provenance) : unknownProvenance('direct-command'));
            const executing: { command: BaseCommand; context?: ExecutionContext; generation: number } = { command, generation };
            this.executingCommands.add(executing);
            let presentationExecution: PresentationDispatch | undefined;
            try {
                let context: ExecutionContext;
                let attempts = 0;
                while (true) {
                    if (attempts++ >= 16) {
                        this.logger.error('Runtime entry kept changing scene. Playback stopped; check flow:execution listeners.');
                        this.stop();
                        return;
                    }
                    if (this.suspensionTokens.size > 0) await this.waitForSuspensions(generation, signal);
                    if (!current()) return;
                    if (!typeUnchanged()) return;
                    context = Object.freeze({ ...(commandType.length <= 128 ? { commandType } : {}), executionScene: this.scenes.currentSceneName,
                        generation, occurrence: ++this.occurrence, provenance });
                    openExecutionEntry(dispatch, context, catalog);
                    stampExecutionRunEntry(this, context);
                    try { this.events.emit('flow:execution', context); }
                    finally { closeExecutionEntryWindow(dispatch); }
                    while (!signal?.aborted && !executionEntryCancelled(dispatch)) {
                        const waiting = waitForExecutionEntry(dispatch, this.suspensionTokens.size > 0);
                        if (!waiting) break;
                        await waitForPresentationTask(waiting, signal);
                    }
                    if (executionEntryCancelled(dispatch)) return;
                    if (!current() || !typeUnchanged()) return;
                    if (this.suspensionTokens.size > 0) await this.waitForSuspensions(generation, signal);
                    if (!current()) return;
                    // A suspended entry listener may navigate before this handler starts.
                    if (!typeUnchanged()) return;
                    if (context.executionScene === this.scenes.currentSceneName) break;
                }
                executing.context = context;
                if (catalog && owned) this.ownedState.register(context, owned, catalog);
                if (this.presentation?.command === command && this.presentation.provenance === metadata?.provenance) this.presentation.execution = context;
                if (command.type === 'dialogue') registerAuthoredReadPresentation(this, command, context);
                const handler = this.getHandler(command.type);
                if (!current() || executionEntryCancelled(dispatch)) return;
                // An admitted handler may navigate without cancelling its own dispatch.
                consumeExecutionEntry(dispatch);
                if (!handler) {
                    this.logger.warn(`No handler registered for command type '${command.type}'`);
                    return;
                }
                const presenting = this.presentation?.execution === context && this.presentation.command === command ? this.presentation : undefined;
                if (presenting?.render) bindReproducerRender(context, presenting.render);
                if (command.type === 'dialogue') stampNativeDialogueExecution(handler, command, context, !!presenting);
                const describesVisual = ['background', 'scene_change', 'sprite'].includes(commandType) && typeof command.altText === 'string';
                if (signal || describesVisual || commandType === 'camera' || commandType === 'choice' || commandType === 'screen_text'
                    || (commandType === 'dialogue' && command.presentation !== undefined)) {
                    presentationExecution = beginPresentationExecution(this, this.scenes, handler, commandType, context, signal);
                }
                await (commandType === 'choice'
                    ? dispatchNativeChoice(this, handler, command, context, () => cancelExecutionEntryDispatch(dispatch), () => handler.execute(command, context))
                    : handler.execute(command, context));
                if (this.destroyed) return;
                if (nativeDialogueSettlement(handler) === undefined && generation === this.executionGeneration
                    && this.presentation?.kind === 'dialogue' && this.presentation.execution === context) this.settledDialogue = context;
            } catch (error) {
                if (executing.context && this.settledDialogue === executing.context) this.settledDialogue = undefined;
                if (executing.context && this.shownChoice === executing.context) this.shownChoice = undefined;
                this.logger.error(
                    `Handler '${command.type}' threw during execute: ${String(error)}`
                );
            } finally {
                if (presentationExecution) finishPresentationExecution(presentationExecution);
                this.executingCommands.delete(executing);
                if (executing.context !== this.presentation?.execution) this.ownedState.release(executing.context);
            }
        } finally {
            // A retired cue releases its entry without cancelling the parent dialogue's pump.
            if (signal?.aborted) consumeExecutionEntry(dispatch);
            finishExecutionEntryDispatch(dispatch);
        }
    }


    public start() {
        if (this.destroyed) return;
        this.started = true;
        this.paused = false;
        setExecutionEntryPaused(this, false);
        this.stepRemaining = 0;
        const run = beginExecutionRun(this);
        invalidateAccessibleChoice(this);
        void this.playCommands(true);
        return run;
    }

    public step() {
        if (this.destroyed || !this.started) return;

        if (!this.paused && !this.isExecuting) {
            this.pause();
        }

        this.paused = false;
        setExecutionEntryPaused(this, false);
        this.stepRemaining = 1;
        this.events.emit('flow:stepped', this.scenes.currentSceneName, this.scenes.currentIndex);
        void this.playCommands(true);
    }


    public stop() {
        this.started = false;
        this.reset();
    }

    public unregisterHandler(type: BaseCommand['type'], options?: { destroy?: boolean }) {
        const handler = this.handlers.get(type);
        if (!handler) return;
        retireExecutionRun(this);
        retireExecutionEntryFlow(this);
        this.handlers.delete(type);
        this.handlerRevision++;
        retireHandlerPresentationExecutions(this, type, handler);
        if (options?.destroy !== false && this.handlers.get(type) !== handler) return handler.destroy?.();
    }

    private emitPaused() {
        this.events.emit('flow:paused', this.scenes.currentSceneName, this.scenes.currentIndex);
    }

    private emitSceneEnteredForNavigation(command: BaseCommand): void {
        if (command.type === 'jump') {
            const sceneName =
                'to' in command && typeof command.to === 'string'
                    ? command.to
                    : '';
            if (!sceneName) return;
            this.events.emit('flow:scene_entered', sceneName, this.scenes.currentIndex);
            return;
        }

        if (command.type === 'scene_change') {
            const sceneName =
                'assetUrl' in command && typeof command.assetUrl === 'string'
                    ? command.assetUrl
                    : '';
            if (!sceneName) return;
            this.events.emit('flow:scene_entered', sceneName, this.scenes.currentIndex);
        }
    }

    private readonly onChoiceShown = () => {
        const context = this.presentation?.execution;
        if (this.isExecuting && this.presentation?.kind === 'choice' && context && [...this.executingCommands].some(entry => entry.context === context)) {
            this.shownChoice = context;
            markNativeChoiceShown(this, this.presentation.command, context);
        }
    };

    private async playCommands(automatic: boolean) {
        if (this.destroyed || this.isExecuting || !this.started) return;
        if (!automatic && this.suspensionTokens.size > 0) return;
        this.isExecuting = true;
        const generation = this.executionGeneration;

        try {
            if (this.paused) {
                this.emitPaused();
                return;
            }
            this.waitingHandler?.onAdvance?.();
            if (generation !== this.executionGeneration || this.destroyed || !this.started) return;
            this.waitingHandler = undefined;

            while (
                (this.pendingReplay !== undefined || this.injectedCommands.length > 0 || this.scenes.currentIndex < this.scenes.scriptLength)
                && !this.destroyed
                && this.started
                && this.isExecuting
                && generation === this.executionGeneration
            ) {
                if (this.suspensionTokens.size > 0) await this.waitForSuspensions(generation);
                if (generation !== this.executionGeneration || this.destroyed || !this.started) return;
                if (this.paused) {
                    this.emitPaused();
                    return;
                }
                const replay = this.pendingReplay;
                const hasInjected = replay !== undefined || this.injectedCommands.length > 0;
                const index = this.scenes.currentIndex;
                const command = replay?.command ?? (hasInjected
                    ? this.injectedCommands.first?.command
                    : this.scenes.getCommandAt(index));
                const owned = replay?.owned ?? (hasInjected ? this.injectedCommands.first?.owned : this.scenes.getOwnedEntry?.(index));
                const originalIndex = this.scenes.getOriginalIndex?.(index) ?? -1;
                const provenance = replay?.provenance ?? (hasInjected ? this.injectedCommands.first?.provenance : undefined)
                    ?? this.scenes.getCommandProvenance?.(index)
                    ?? (originalIndex >= 0 ? authoredProvenance('scene', this.scenes.currentSceneName, [originalIndex]) : unknownProvenance('scene-entry-unavailable'));

                if (!command) {
                    if (!hasInjected) { retireExecutionEntryScene(this.scenes); this.scenes.currentIndex++; }
                    continue;
                }
                this.selectingCommand = true;
                try {
                    if (!hasInjected) this.events.emit('flow:command', this.scenes.currentSceneName, index);
                    if (this.suspensionTokens.size > 0) await this.waitForSuspensions(generation);
                    if (generation !== this.executionGeneration || !this.started || !this.isExecuting) return;
                    if (this.paused) {
                        this.emitPaused();
                        return;
                    }
                    if (replay) this.pendingReplay = undefined;
                    else if (hasInjected) this.injectedCommands.shift();
                    else {
                        if (this.scenes.currentIndex !== index || this.scenes.getCommandAt(index) !== command) continue;
                        retireExecutionEntryScene(this.scenes);
                        this.scenes.currentIndex++;
                    }
                    const previous = this.presentation?.execution;
                    if (![...this.executingCommands].some(entry => entry.context === previous)) this.ownedState.release(previous);
                    this.settledDialogue = undefined;
                    this.presentation = command.type === 'dialogue' || command.type === 'choice'
                        ? { command, kind: command.type === 'dialogue' ? 'dialogue' : 'choice', provenance, ...(replay?.render && { render: replay.render }) }
                        : undefined;
                } finally {
                    if (generation === this.executionGeneration) this.selectingCommand = false;
                }
                const saveHandler = this.getHandler(command.type);
                if (saveHandler && (command.type === 'dialogue' || !saveHandler.autoNext)) {
                    this._lastSavePoint = this.scenes.getLastOriginalIndex(index);
                }
                this.restoringPresentation = replay !== undefined;
                const entryPump = beginExecutionEntryPump(this);
                let entryCancelled: boolean;
                try {
                    await (this.scenes.getOwnedContent?.() ? this.runCommand(command, { provenance }, owned ?? false) : this.runCommand(command, { provenance }));
                } finally {
                    entryCancelled = finishExecutionEntryPump(entryPump);
                    if (generation === this.executionGeneration) this.restoringPresentation = false;
                }
                if (entryCancelled) return;
                if (generation !== this.executionGeneration || this.destroyed || !this.isExecuting || !this.started) return;
                if (this.suspensionTokens.size > 0) await this.waitForSuspensions(generation);
                if (generation !== this.executionGeneration || this.destroyed || !this.isExecuting || !this.started) return;
                this.emitSceneEnteredForNavigation(command);

                if (this.shouldSkipSceneNavigation(command)) {
                    return;
                }

                const handler = this.getHandler(command.type);
                if (handler && !handler.autoNext) {
                    this.waitingHandler = handler;
                    this.isExecuting = false;
                    return;
                }
                handler?.onAdvance?.();
                if (generation !== this.executionGeneration || this.destroyed || !this.started) return;

                if (this.stepRemaining > 0) {
                    this.stepRemaining -= 1;
                    if (this.stepRemaining === 0) {
                        this.paused = true;
                        setExecutionEntryPaused(this, true);
                        this.emitPaused();
                        return;
                    }
                }

                if (this.paused) {
                    this.emitPaused();
                    return;
                }
            }
        } catch (error) {
            if (generation !== this.executionGeneration) return;
            const index = this.scenes.currentIndex - 1;
            const command = this.scenes.getCommandAt(index);
            const type = command ? command.type : 'unknown';
            this.logger.error(
                `Error executing command at index ${index} (type: '${type}'): ${String(error)}`
            );
        } finally {
            if (generation === this.executionGeneration) this.isExecuting = false;
        }
    }

    private shouldSkipSceneNavigation(command: BaseCommand): boolean {
        if (command.type === 'jump') {
            const sceneName =
                'to' in command && typeof command.to === 'string'
                    ? command.to
                    : '';
            const action = this.onSceneNavigation?.(sceneName, 'jump');
            if (action === 'skip') {
                this.logger.info(`[Engine] Skipping scene navigation to '${sceneName}'`);
                return true;
            }
            return false;
        }

        if (command.type === 'scene_change') {
            const sceneName =
                'assetUrl' in command && typeof command.assetUrl === 'string'
                    ? command.assetUrl
                    : '';
            const action = this.onSceneNavigation?.(sceneName, 'scene_change');
            if (action === 'skip') {
                this.logger.info(`[Engine] Skipping scene navigation to '${sceneName}'`);
                return true;
            }
            return false;
        }

        return false;
    }

    private async waitForSuspensions(generation: number, signal?: AbortSignal): Promise<void> {
        while (this.suspensionTokens.size > 0 && !signal?.aborted && !this.destroyed && generation === this.executionGeneration) {
            let wake!: () => void;
            const waiting = new SuspensionPromise<void>(resolve => { wake = resolve; nativeWaiterAdd.call(this.#nativeSuspensionWaiters, resolve); this.suspensionWaiters.add(resolve); });
            try { await waitForPresentationTask(waiting, signal); }
            finally { this.suspensionWaiters.delete(wake); }
        }
    }

    private wakeSuspensionWaiters(): void {
        for (const resolve of this.suspensionWaiters) resolve();
        this.suspensionWaiters.clear();
    }
}

