import type { EngineConfig } from './EngineConfig';
import type { DialogueSkipMode } from './handlers/dialogue/DialogueReadState';
import type { DialogueHandler } from './handlers/DialogueHandler';
import type { RegisteredCommandHandler } from './interfaces/ICommandHandler';
import type {
    IAnimationManager,
    IAssetManager,
    IAudioManager,
    IDisplayManager,
    IEventBus,
    IEvidenceManager,
    IFlowManager,
    IHistoryManager,
    IInputManager,
    INotificationManager,
    IOverlayManager,
    ISaveManager,
    ISceneManager,
    ISpritesheetManager,
    IStartScreenManager,
    IStateManager,
} from './interfaces/managers';
import type { HistoryEntry } from './managers/HistoryManager';
import type { IReadProgressManager } from './managers/ReadProgressManager';
import type { SaveState } from './managers/SaveManager';
import type { CheckpointRestoreWitness } from './runtime/NarrativeCheckpointController';
import type { RuntimeCheckpointHandle } from './runtime/runtimeCheckpointHistory';
import type { MenuPanel } from './types';
import type { BaseCommand, GameManifest, Serializable } from './types';
import type {
    RegisteredRuntimePlugin,
    RuntimePlugin,
} from './types/RuntimePlugin';

import { preserveOverlayPresentation } from './managers/OverlayManager';
import { ReadProgressManager } from './managers/ReadProgressManager';
import { restoreEngineSave } from './restoreEngineSave';
import { captureAssetResourceBindings } from './runtime/assetResourceBindings';
import { disposeEngineResources } from './runtime/engineDisposal';
import { beginEngineRestore, cancelEngineRestore, finishEngineRestore, hasActiveEngineRestore } from './runtime/engineRestoreOperation';
import { captureEngineCheckpointEnvironment, registerEngineRestoreOwner } from './runtime/engineRestoreOwnership';
import { captureNativeExecutionRunIdentity } from './runtime/executionRun';
import { HistoryVoicePlayer } from './runtime/HistoryVoicePlayer';
import { jointRestoreParticipants } from './runtime/jointRestoreRegistry';
import { NarrativeCheckpointController } from './runtime/NarrativeCheckpointController';
import { capturedNarrativeParticipantsCurrent, captureNarrativeParticipants } from './runtime/narrativeRestoreRegistry';
import { nativeCheckpointBindings } from './runtime/nativeCheckpointBindings';
import { PresentationAccessibility, type PresentationAccessibilitySettings } from './runtime/presentationAccessibility';
import { assertReproducerContinuation, parsePreviewHandoffSave, parseReproducerSave } from './runtime/reproducerValidation';
import { registerSaveNarrativeSource } from './runtime/saveNarrativeState';
import { RuntimePluginRegistry } from './RuntimePluginRegistry';
import { SchemaRegistry } from './schemas';
import { Logger } from './utils/Logger';
import { DefaultTheme, type Theme } from './utils/Theme';

export type AssetResolver = (url: string) => Promise<string> | string;
export interface EngineDeps {
    animations: IAnimationManager;
    assets: IAssetManager;
    audio: IAudioManager;
    display: IDisplayManager;
    events: IEventBus;
    flow: IFlowManager;
    history: IHistoryManager;
    input: IInputManager;
    items: IEvidenceManager;
    notifications: INotificationManager;
    overlay: IOverlayManager;
    presentationAccessibility?: PresentationAccessibility;
    readProgress?: IReadProgressManager;
    saves: ISaveManager;
    scenes: ISceneManager;
    spritesheets: ISpritesheetManager;
    startScreen: IStartScreenManager;
    state: IStateManager;
}

type RestoreCheckpointOptions = Readonly<{ owns?: () => boolean; restart?: boolean; signal?: AbortSignal }>;

export class Engine {
    public readonly animations: IAnimationManager;
    public readonly assets: IAssetManager;
    public readonly audio: IAudioManager;
    public config: EngineConfig;
    public readonly display: IDisplayManager;
    public readonly events: IEventBus;

    public readonly flow: IFlowManager;
    public readonly history: IHistoryManager;
    public readonly input: IInputManager;
    public readonly items: IEvidenceManager;
    public logger: Logger = new Logger('[Engine]');
    public manifest: GameManifest = {};
    public readonly notifications: INotificationManager;
    public readonly overlay: IOverlayManager;
    public readonly presentationAccessibility: PresentationAccessibility;
    public readonly readProgress: IReadProgressManager;
    public readonly saves: ISaveManager;
    public readonly scenes: ISceneManager;
    public readonly spritesheets: ISpritesheetManager;
    public readonly startScreen: IStartScreenManager;
    public readonly stateManager: IStateManager;
    public theme: Theme = DefaultTheme;
    public get assetResolver(): AssetResolver {
        return this._assetResolver;
    }
    public set assetResolver(resolver: AssetResolver) {
        this._assetResolver = resolver;
        this.spritesheets.setResolver(resolver);
        this.assets.setResolver(resolver);
        this.stopHistoryVoice();
    }

    public get autoAdvanceDelay(): number | undefined {
        return this._autoAdvanceDelay;
    }

    public get checkpoints(): NarrativeCheckpointController { return this.checkpointHistory ??= new NarrativeCheckpointController(this); }

    public get currentIndex(): number {
        return this.scenes.currentIndex;
    }

    public get currentSceneName(): string {
        return this.scenes.currentSceneName;
    }

    public get isPaused(): boolean {
        return this.flow.isPaused;
    }

    public get isStarted(): boolean {
        return this.flow.isStarted;
    }

    public get lastSavePoint(): number {
        return this.flow.lastSavePoint;
    }

    public get persistentState(): Record<string, Serializable> {
        return this.stateManager.persistentState;
    }

    public get state(): Record<string, Serializable> {
        return this.stateManager.state;
    }

    public set state(value: Record<string, Serializable>) {
        this.stateManager.replaceState(value, this.stateManager.system);
    }

    private _autoAdvanceDelay: number | undefined;

    readonly #historyVoice: HistoryVoicePlayer;
    private checkpointHistory: NarrativeCheckpointController | undefined;
    private destroyed = false;
    private releaseVoicePause: (() => void) | undefined;
    private readonly runtimePlugins: RuntimePluginRegistry;
    private saveLoadSequence = 0;

    constructor(config: EngineConfig = {}, deps: EngineDeps) {
        this.config = config;
        this.presentationAccessibility = deps.presentationAccessibility ?? new PresentationAccessibility(config.accessibility);
        if (config.theme) {
            this.theme = { ...DefaultTheme, ...config.theme };
        }

        this.assets = deps.assets;
        this.animations = deps.animations;
        this.audio = deps.audio;
        this.display = deps.display;
        this.events = deps.events;
        this.flow = deps.flow;
        this.history = deps.history;
        this.#historyVoice = new HistoryVoicePlayer(this.assets, this.audio);
        this.input = deps.input;
        this.items = deps.items;
        this.notifications = deps.notifications;
        this.overlay = deps.overlay;
        this.readProgress = deps.readProgress ?? new ReadProgressManager(config.storage, message => this.logger.warn(message));
        this.saves = deps.saves;
        this.scenes = deps.scenes;
        this.spritesheets = deps.spritesheets;
        this.startScreen = deps.startScreen;
        this.stateManager = deps.state;
        this.runtimePlugins = new RuntimePluginRegistry(this);
        if (new.target === Engine) {
            registerEngineRestoreOwner(this, ['_assetResolver', 'animations', 'assets', 'audio', 'checkpointHistory', 'config', 'destroyed', 'display', 'events', 'flow', 'history', 'input', 'items', 'manifest', 'notifications', 'overlay', 'readProgress', 'saveLoadSequence', 'saves', 'scenes', 'spritesheets', 'startScreen', 'stateManager']);
            registerSaveNarrativeSource(this.saves, this);
        }
    }

    public acquireVoicePause(): () => void {
        return (this.getHandler('dialogue') as DialogueHandler | undefined)?.pauseVoice?.() ?? this.audio.pauseVoiceLines();
    }

    public async applySaveState(saveData: SaveState) {
        if (this.destroyed) throw new Error('The engine has been destroyed.');
        const history = this.checkpoints;
        const sequence = ++this.saveLoadSequence;
        const operation = beginEngineRestore(this);
        const owns = () => !this.destroyed && !operation.signal.aborted && sequence === this.saveLoadSequence;
        try {
            this.stopHistoryVoice();
            if (owns()) history.cancelRestore();
            if (!owns()) throw new Error('This save load was cancelled by a newer operation.');
            await restoreEngineSave(this, saveData, owns, (current, except) => this.resetPresentationForRestore(except, current), operation.signal);
        } finally { finishEngineRestore(this, operation); }
    }

    public clear(owns: () => boolean = () => true) {
        const identity = captureNativeExecutionRunIdentity(this.flow);
        const current = () => owns() && (!identity || identity());
        const cleanup = [() => { this.saveLoadSequence += 1; }, () => cancelEngineRestore(this), () => this.stopHistoryVoice(),
            () => this.checkpointHistory?.clear(), () => this.scenes.cancelSceneLoad?.(),
            () => this.display.clearLayers?.(), () => this.animations.clear(), () => this.audio.stopAll(),
            () => this.flow.resetHandlers([], current), () => {
                const releaseVoicePause = this.releaseVoicePause;
                this.releaseVoicePause = undefined;
                releaseVoicePause?.();
            }, () => this.history.clear(), () => this.items.clear(), () => this.stateManager.clear(), () => this.flow.reset()];
        for (const run of cleanup) {
            if (!current()) return;
            run();
        }
        if (current() && !this.destroyed) this.events.emit('presentation:cleared');
    }

    public consumeSkip(): boolean {
        return this.flow.consumeSkip();
    }

    public async deactivatePlugin(pluginId: string): Promise<boolean> {
        return await this.runtimePlugins.deactivate(pluginId);
    }

    public destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        cancelEngineRestore(this);
        const destroyTasks: Array<{
            name: string;
            run: () => Promise<void> | void;
        }> = [
            { name: 'history voice', run: () => this.stopHistoryVoice() },
            { name: 'resources', run: () => disposeEngineResources(this) },
            { name: 'checkpoints', run: () => this.checkpointHistory?.destroy() },
            { name: 'runtimePlugins', run: () => this.runtimePlugins.destroy() },
            { name: 'flow.stop', run: () => this.flow.stop() },
            { name: 'input.detach', run: () => this.input.detach() },
            { name: 'clear', run: () => this.clear() },
            { name: 'handlers', run: () => this.flow.destroyHandlers() },
            { name: 'animations', run: () => this.animations.destroy?.() },
            { name: 'overlay', run: () => this.overlay.destroy?.() },
            { name: 'startScreen', run: () => this.startScreen.destroy?.() },
            { name: 'notifications', run: () => this.notifications.destroy?.() },
            { name: 'saves', run: () => this.saves.destroy?.() },
            { name: 'scenes', run: () => this.scenes.destroy?.() },
            { name: 'events', run: () => this.events.destroy?.() },
            { name: 'stateManager', run: () => this.stateManager.destroy?.() },
            { name: 'history', run: () => this.history.destroy?.() },
            { name: 'items', run: () => this.items.destroy?.() },
            { name: 'spritesheets', run: () => this.spritesheets.destroy?.() },
            { name: 'assets', run: () => this.assets.destroy?.() },
            { name: 'input', run: () => this.input.destroy?.() },
            { name: 'display', run: () => this.display.destroy?.() },
            { name: 'audio', run: () => this.audio.destroy?.() },
        ];

        const destroyPromises = destroyTasks.map(({ run }) => {
            try {
                return Promise.resolve(run());
            } catch (error) {
                return Promise.reject(
                    error instanceof Error
                        ? error
                        : new Error(String(error))
                );
            }
        });

        void Promise.allSettled(destroyPromises).then((results) => {
            for (const [index, result] of results.entries()) {
                if (result.status === 'rejected') {
                    this.logger.error(
                        `Manager destroy failed (${destroyTasks[index].name}): ${String(result.reason)}`
                    );
                }
            }
        });
    }

    public getHandler(type: BaseCommand['type']): RegisteredCommandHandler | undefined {
        return this.flow.getHandler(type);
    }

    public getRegisteredPlugins(): RegisteredRuntimePlugin[] {
        return this.runtimePlugins.getRegistered();
    }

    public getState<T = Serializable>(key: string): T | undefined {
        return this.stateManager.get<T>(key);
    }

    public async init(canvasElement: HTMLCanvasElement) {
        if (this.destroyed) throw new Error('The engine has been destroyed.');
        await this.display.init(canvasElement);
        if (this.destroyed) throw new Error('The engine has been destroyed.');
        await this.audio.init?.();
        if (this.destroyed) throw new Error('The engine has been destroyed.');
        this.input.attach(canvasElement);
    }

    public async loadAsset<T = unknown>(url: string): Promise<T> {
        return await this.assets.load<T>(url);
    }

    public pause() {
        this.setSkipping(undefined);
        this.releaseVoicePause ??= this.acquireVoicePause();
        this.flow.pause();
    }

    public playHistoryVoice(entry: HistoryEntry, owns: () => boolean = () => true) {
        const assetsCurrent = captureAssetResourceBindings(this.assets, this.spritesheets);
        const runCurrent = captureNativeExecutionRunIdentity(this.flow);
        return this.#historyVoice.play(Object.getOwnPropertyDescriptor(entry, 'voice')?.value,
            () => owns() && !this.destroyed && !hasActiveEngineRestore(this) && assetsCurrent() && runCurrent?.() !== false && this.history.getAll().includes(entry));
    }

    public async playNext() {
        await this.flow.playNext();
    }

    public registerDefaultPanels(panels: MenuPanel[]) {
        for (const panel of panels) {
            this.overlay.registerPanel(panel);
        }
    }

    public registerHandler(handler: RegisteredCommandHandler) {
        this.flow.registerHandler(handler);
    }

    public registerHandlers(handlers: RegisteredCommandHandler[]) {
        this.flow.registerHandlers(handlers);
    }

    public async registerPlugin(plugin: RuntimePlugin): Promise<RegisteredRuntimePlugin> {
        return await this.runtimePlugins.register(plugin);
    }

    public requestSkip() {
        this.flow.requestSkip();
    }

    public resetPresentationForRestore(except: readonly string[] = [], owns: () => boolean = () => true): void {
        const failures: unknown[] = [];
        const animations = this.animations, audio = this.audio, display = this.display, flow = this.flow, overlay = this.overlay;
        const releaseVoicePause = this.releaseVoicePause;
        const cleanup = [() => this.stopHistoryVoice(), () => flow.resetHandlers(except, owns), () => animations.clear(),
            ...(except.includes('bgm') ? [] : [() => audio.stopAll()]),
            () => { releaseVoicePause?.(); if (this.releaseVoicePause === releaseVoicePause) this.releaseVoicePause = undefined; },
            () => preserveOverlayPresentation(overlay, () => display.clearLayers?.(), owns),
            () => this.events.emit('presentation:cleared')];
        for (const run of cleanup) {
            if (!owns()) throw new Error('The restored presentation was cancelled by a newer operation.');
            try { run(); } catch (error) { failures.push(error); }
        }
        if (failures.length > 0) throw new AggregateError(failures, 'Saved presentation cleanup failed. Narrative state was restored.');
    }

    public resolveText(text: string): string {
        return text.replaceAll(/{(\w+)}/g, (match: string, key: string) => {
            const value = this.stateManager.get(key) ?? this.stateManager.getPersistent(key);
            if (value === undefined || value === null) return match;
            if (typeof value === 'object') return JSON.stringify(value);
            return String(value);
        });
    }

    public restoreCheckpoint(handle: RuntimeCheckpointHandle, options: { restart: false } & RestoreCheckpointOptions): Promise<CheckpointRestoreWitness>;
    public restoreCheckpoint(handle: RuntimeCheckpointHandle, options?: { restart?: true } & RestoreCheckpointOptions): Promise<void>;
    public async restoreCheckpoint(handle: RuntimeCheckpointHandle, options: RestoreCheckpointOptions = {}): Promise<CheckpointRestoreWitness | void> {
        if (this.destroyed) throw new Error('The engine has been destroyed.');
        const admission = this.saveLoadSequence;
        const { owns: callerOwns, restart = true, signal } = options;
        const runIdentity = restart ? undefined : captureNativeExecutionRunIdentity(this.flow);
        const alive = () => !this.destroyed && !signal?.aborted && (restart || runIdentity?.() === true);
        const canAdmit = () => alive() && this.saveLoadSequence === admission;
        if (!canAdmit() || callerOwns?.() === false || !canAdmit()) throw new Error('Checkpoint restoration was cancelled.');
        const history = this.checkpoints;
        if (!history.list().some(entry => entry.handle === handle)) throw new Error('Checkpoint is foreign, expired or released.');
        if (!canAdmit()) throw new Error('Checkpoint restoration was cancelled.');
        const sequence = ++this.saveLoadSequence;
        const operation = beginEngineRestore(this);
        const current = () => alive() && !operation.signal.aborted && sequence === this.saveLoadSequence;
        const owns = () => current() && callerOwns?.() !== false && current();
        const abort = () => { operation.abort(); };
        signal?.addEventListener('abort', abort, { once: true });
        try {
            if (signal?.aborted) abort();
            if (!owns()) throw new Error('Checkpoint restoration was cancelled.');
            this.stopHistoryVoice();
            const restored = await history.restore(handle, owns, { restart, signal: operation.signal });
            if (!restart && !restored?.isCurrent()) throw new Error('The restored checkpoint was superseded.');
            return restored;
        } finally {
            signal?.removeEventListener('abort', abort);
            finishEngineRestore(this, operation);
        }
    }
    public async restorePreviewHandoffSave(input: unknown, options: Readonly<{ owns: () => boolean; signal?: AbortSignal }>): Promise<void> {
        await this.#restoreOwnedPreviewSave(input, options, true);
    }

    public async restoreReproducerSave(input: unknown, options: Readonly<{ owns: () => boolean; signal?: AbortSignal }>): Promise<void> {
        await this.#restoreOwnedPreviewSave(input, options);
    }

    public resume(owns: () => boolean = () => true) {
        if (!owns()) return;
        const releaseVoicePause = this.releaseVoicePause;
        this.releaseVoicePause = undefined;
        releaseVoicePause?.();
        if (!owns()) return;
        this.flow.resume();
    }

    public async runCommand(command: BaseCommand) {
        await this.flow.runCommand(command);
    }

    public setAutoAdvance(delayMs: number | undefined) {
        this._autoAdvanceDelay = delayMs;
    }

    public setInputEnabled(enabled: boolean) {
        if (this.display.canvas) {
            if (enabled) {
                this.input.attach(this.display.canvas);
            } else {
                this.input.detach();
            }
        }
    }

    public setManifest(manifest: GameManifest) {
        this.manifest = manifest;
    }

    public setPresentationAccessibility(settings: PresentationAccessibilitySettings): void {
        if (!this.destroyed) this.presentationAccessibility.set(settings);
    }

    public setSkipping(mode: DialogueSkipMode | undefined): void {
        const dialogue = this.getHandler('dialogue') as Partial<Pick<DialogueHandler, 'setSkipMode'>> | undefined;
        dialogue?.setSkipMode?.(mode);
    }

    public setState(key: string, value: unknown) {
        this.stateManager.set(key, value);
    }

    public start() {
        this.flow.start();
    }

    public step() {
        this.flow.step();
    }

    public stop() {
        this.stopHistoryVoice();
        this.checkpointHistory?.cancelRestore();
        this.setSkipping(undefined);
        this.saveLoadSequence += 1;
        cancelEngineRestore(this);
        this.scenes.cancelSceneLoad?.();
        (this.getHandler('dialogue') as DialogueHandler | undefined)?.stopVoice?.();
        this.releaseVoicePause?.();
        this.releaseVoicePause = undefined;
        this.flow.stop();
    }

    public stopHistoryVoice(): void { this.#historyVoice.stop(); }

    private _assetResolver: AssetResolver = (url) => url;

    async #restoreOwnedPreviewSave(input: unknown, options: Readonly<{ owns: () => boolean; signal?: AbortSignal }>, handoff = false): Promise<void> {
        const { owns: callerOwns, signal } = options;
        if (!nativeCheckpointBindings(this) || !this.isStarted || signal?.aborted || hasActiveEngineRestore(this)) throw new Error('Start a validated preview before restoring a preview snapshot.');
        const admission = this.saveLoadSequence, revision = SchemaRegistry.revision;
        const run = captureNativeExecutionRunIdentity(this.flow);
        const environment = captureEngineCheckpointEnvironment(this);
        const models = jointRestoreParticipants(this.scenes, this.flow);
        if (models.flow.isSuspended()) throw new Error('Finish any current preview suspension before restoring a preview snapshot.');
        const catalog = models.scene.catalog();
        if (!catalog || models.scene.isLoading()) throw new Error('Wait for native preview navigation to settle before restoring.');
        const flow = models.flow.capture(), scene = models.scene.capture();
        const narrative = captureNarrativeParticipants({ flow: this.flow, history: this.history, items: this.items, scene: this.scenes, state: this.stateManager });
        const environmentCurrent = () => !signal?.aborted && environment.current() && nativeCheckpointBindings(this)
            && revision === SchemaRegistry.revision;
        const stable = () => run?.() === true && environmentCurrent();
        const baseline = () => scene.current() && flow.current() && capturedNarrativeParticipantsCurrent(narrative);
        const canAdmit = () => stable() && baseline() && this.saveLoadSequence === admission && !hasActiveEngineRestore(this);
        if (!canAdmit() || callerOwns() !== true || !canAdmit()) throw new Error('This preview snapshot restore was cancelled.');
        const parsed = handoff ? parsePreviewHandoffSave(input) : { history: undefined, save: parseReproducerSave(input) };
        const { renderedChoice, ...save } = parsed.save;
        if (!canAdmit()) throw new Error('Preview changed during preview snapshot validation.');
        if (catalog.fingerprint(save.sceneName) !== save.continuation.sourceFingerprint) throw new Error('The preview snapshot scene or macro source differs from this preview.');
        assertReproducerContinuation(save.continuation, save.sceneName, unit => catalog.read(unit));
        if (!canAdmit() || callerOwns() !== true || !canAdmit()) throw new Error('Preview changed during preview snapshot validation.');

        const sequence = ++this.saveLoadSequence;
        const operation = beginEngineRestore(this);
        const replayCurrent = () => !operation.signal.aborted && this.saveLoadSequence === sequence && environmentCurrent();
        const current = () => run?.() === true && replayCurrent();
        const owns = () => current() && callerOwns() === true && current();
        const abort = () => operation.abort();
        signal?.addEventListener('abort', abort, { once: true });
        try {
            if (signal?.aborted) abort();
            if (!owns() || !baseline()) throw new Error('This preview snapshot restore was cancelled.');
            const history = handoff ? this.checkpoints : this.checkpointHistory;
            history?.cancelRestore();
            if (!owns() || !baseline()) throw new Error('Preview changed while claiming preview snapshot restore.');
            await restoreEngineSave(this, save, owns, (isCurrent, except) => this.resetPresentationForRestore(except, isCurrent), operation.signal,
                { ownsReplay: () => replayCurrent() && callerOwns() === true && replayCurrent(), renderedChoice, requiredHistory: parsed.history });
        } finally {
            signal?.removeEventListener('abort', abort);
            finishEngineRestore(this, operation);
        }
    }

}
