import type { IAssetManager, IEventBus } from '../interfaces/managers';
import type { OwnedVersion } from '../runtime/ownedContent';
import type { OwnedContinuation } from '../runtime/ownedContinuation';
import type { OwnedQueueEntry } from '../runtime/ownedQueue';
import type { ProvenanceUnit } from '../runtime/provenancePacket';
import type { BaseCommand, CommandProvenance, RuntimeEntry, SceneMap, Script } from '../types';
import type { FlowContinuation, PreparedSceneRestore, SceneContinuation } from './flowContinuation';

import { authoredProvenance, snapshotProvenance, unknownProvenance } from '../runtime/commandProvenance';
import { sameContinuationJson } from '../runtime/continuationContent';
import { sceneContinuationMatches } from '../runtime/continuationContent';
import { registerExecutionEntryScene, retireExecutionEntryScene } from '../runtime/executionEntryHold';
import { captureExecutionRunCatalog, registerExecutionRunSource } from '../runtime/executionRun';
import { captureRestoreFields, captureRestorePrototype } from '../runtime/jointRestoreGuards';
import { registerJointScene } from '../runtime/jointRestoreRegistry';
import { finishJointScene, stageJointScene } from '../runtime/jointRestoreStaging';
import { narrativeDataCurrent, snapshotNarrativeData } from '../runtime/narrativeRestoreData';
import { registerNativeShownChoiceSource } from '../runtime/nativeShownChoice';
import { freezeOwned, OwnedContentCatalog, snapshotOwnedCommands, validateOwnedCommandSchemas } from '../runtime/ownedContent';
import { ownedContinuationRecord } from '../runtime/ownedContinuation';
import { captureOwnedScene, createOwnedRootLayout, injectOwnedLayout, ownedLayoutFromAdmission, readOwnedLayout } from '../runtime/ownedSceneLayout';
import { retireScenePresentationExecutions } from '../runtime/presentationExecution';
import { readSourceCommand } from '../runtime/provenanceCatalog';
import { runtimeProvenance, unitKey } from '../runtime/provenancePacket';
import { validateProvenancePacket } from '../runtime/provenanceValidation';
import { SchemaRegistry } from '../schemas';
import { commandChildKeys } from '../source/commandStructure';
import { canonicalContinuationJson, isCursor, parseFlowContinuation, sourceFingerprint } from './flowContinuation';

const restoreMapGet = Reflect.get(Map.prototype, 'get');
const restoreMapEntries = Reflect.get(Map.prototype, 'entries');
const captureOwnedRestoreSources = Reflect.get(OwnedContentCatalog.prototype, 'captureRestoreSources');
const closeOwnedContent = Reflect.get(OwnedContentCatalog.prototype, 'close');
const ownedCatalogEntries = Reflect.get<OwnedContentCatalog, 'entries'>(OwnedContentCatalog.prototype, 'entries');
const choiceCatalogBindings = captureRestorePrototype(OwnedContentCatalog.prototype);

export interface SceneManagerDeps {
    assets: Pick<IAssetManager, 'preloadSceneAssets'>;
    events: Pick<IEventBus, 'emit'>;
    logger: { error(message: string): void; warn?(message: string): void };
}

export class SceneManager {
    static #choiceBindings = captureRestorePrototype(SceneManager.prototype);
    public currentIndex: number = 0;
    public currentSceneName: string = "";
    public get script(): Script {
        return this.runtimeScript.map((entry) => entry.command);
    }
    public get scriptLength(): number {
        return this.runtimeScript.length;
    }

    private contentOwner: object = Object.freeze({});
    private readonly deps: SceneManagerDeps;
    private loadGeneration = 0;
    private loadingScene: string | undefined;
    private navigationOwner: object = Object.freeze({});
    private ownedCatalog?: OwnedContentCatalog;
    private ownedLayout?: OwnedVersion;
    private readonly preparedRestores = new WeakMap<PreparedSceneRestore, { continuation?: FlowContinuation; generation: number }>();
    private runtimeOrigins: CommandProvenance[] = [];
    private runtimeScript: RuntimeEntry[] = [];

    private scenes: SceneMap = {};

    private templates: Map<string, Script> = new Map();

    constructor(deps: SceneManagerDeps) {
        this.deps = deps;
        if (new.target === SceneManager) registerExecutionEntryScene(this, () => {
            if (Object.getPrototypeOf(this) !== SceneManager.prototype) throw new Error('Native entry source changed.');
            const fields = captureRestoreFields(this, ['contentOwner', 'currentIndex', 'currentSceneName', 'deps', 'loadGeneration', 'navigationOwner', 'ownedCatalog', 'ownedLayout', 'runtimeOrigins', 'runtimeScript', 'scenes', 'templates']);
            return () => Object.getPrototypeOf(this) === SceneManager.prototype && fields();
        }, () => this.ownedCatalog);
        if (new.target === SceneManager) registerExecutionRunSource(this, () => {
            const fields = captureRestoreFields(this, ['contentOwner', 'deps', 'ownedCatalog', 'scenes', 'templates']);
            if (Object.getPrototypeOf(this) !== SceneManager.prototype || !this.ownedCatalog) throw new Error('Owned native run source required.');
            const owned = captureOwnedRestoreSources.call(this.ownedCatalog), revision = SchemaRegistry.revision;
            const catalogCurrent = captureExecutionRunCatalog(this.ownedCatalog);
            return () => Object.getPrototypeOf(this) === SceneManager.prototype && revision === SchemaRegistry.revision && fields() && owned.current() && catalogCurrent();
        });
        if (new.target === SceneManager) registerNativeShownChoiceSource(this, (command, context) => {
            const fields = captureRestoreFields(this, ['contentOwner', 'currentIndex', 'currentSceneName', 'deps', 'loadGeneration', 'navigationOwner', 'ownedCatalog', 'ownedLayout', 'runtimeOrigins', 'runtimeScript']);
            const catalog = this.ownedCatalog, revision = SchemaRegistry.revision;
            if (!catalog) throw new Error('Shown choice authoring requires immutable native source.');
            const source = captureOwnedRestoreSources.call(catalog);
            const origin = context.provenance.origin;
            if (origin.kind !== 'authored') throw new Error('The shown choice has no exact authored source.');
            const unit = origin.address.unit, script = source.read(unit);
            if (!script || origin.address.path.length > 256
                || readSourceCommand(new Map([[unitKey(unit), { identity: '', script, unit }]]), origin.address, () => {}) !== command) throw new Error('The shown choice differs from its authored source.');
            return () => SceneManager.#choiceBindings(this) && fields() && choiceCatalogBindings(catalog) && source.current() && revision === SchemaRegistry.revision;
        });
        const readLegacySource = (unit: ProvenanceUnit) => {
            if (unit.kind === 'macro') return restoreMapGet.call(this.templates, unit.name) as Script | undefined;
            const descriptor = Object.getOwnPropertyDescriptor(this.scenes, unit.name);
            return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value as Script : undefined;
        };
        if (new.target === SceneManager) registerJointScene(this, {
            adopt: model => {
                retireExecutionEntryScene(this);
                this.loadGeneration++; this.navigationOwner = model.navigation; this.loadingScene = undefined;
                this.currentSceneName = model.scene; this.currentIndex = model.index; this.runtimeScript = model.runtime;
                this.runtimeOrigins = model.origins; this.ownedLayout = model.layout;
            },
            capture: () => {
                const fields = captureRestoreFields(this, ['deps', 'contentOwner', 'currentIndex', 'currentSceneName', 'loadGeneration', 'loadingScene', 'navigationOwner', 'ownedCatalog', 'ownedLayout', 'runtimeOrigins', 'runtimeScript', 'scenes', 'templates']);
                const owned = this.ownedCatalog && captureOwnedRestoreSources.call(this.ownedCatalog);
                const identity = () => fields() && (!owned || owned.current());
                const layout = this.ownedLayout && readOwnedLayout(this.ownedLayout);
                if (layout && layout.runtime === this.runtimeScript && Object.isFrozen(this.runtimeOrigins)
                    && this.runtimeOrigins.length === layout.entries.length && this.runtimeOrigins.every((origin, index) => origin === layout.entries[index].provenance)) return { current: identity, identity };
                const origins = snapshotNarrativeData(this.runtimeOrigins), runtime = snapshotNarrativeData(this.runtimeScript);
                return { current: () => identity() && narrativeDataCurrent(runtime, this.runtimeScript) && narrativeDataCurrent(origins, this.runtimeOrigins), identity };
            },
            catalog: () => this.ownedCatalog,
            finish: finishJointScene,
            isLoading: () => this.loadingScene !== undefined,
            prepare: (scene, index, input) => SceneManager.prototype.prepareSaveRestore.call(this, scene, index, input),
            prepareOwned: async (admission, validatePath) => {
                const record = ownedContinuationRecord(admission);
                if (record.catalog !== this.ownedCatalog) throw new Error('Native checkpoint catalog is foreign.');
                const epoch = record.catalog.epoch;
                const commands = [...record.layoutEntries.map(entry => entry.command), ...record.queue.entries().map(entry => entry.command), ...(record.replay ? [record.replay.command] : [])];
                this.appendReferencedTemplates(commands);
                await this.deps.assets.preloadSceneAssets(commands, { strict: true, ...(validatePath && { validatePath }) });
                if (record.catalog !== this.ownedCatalog || record.catalog.epoch !== epoch) throw new Error('Native checkpoint catalog changed during preload.');
            },
            stage: (scene, input) => stageJointScene(scene, input, () => { const script = readLegacySource({ kind: 'scene', name: scene }); if (!script) throw new Error('Restore scene is missing or has an accessor.'); return script; }, () => [...restoreMapEntries.call(this.templates)] as [string, Script][], readLegacySource, this.ownedCatalog),
        });
    }

    public addScene(name: string, script: Script, owns: () => boolean = () => true) {
        const catalog = this.ownedCatalog, owner = this.contentOwner, revision = SchemaRegistry.revision;
        let epoch = catalog?.epoch ?? 0, generation = this.loadGeneration;
        const unchanged = () => catalog === this.ownedCatalog && (catalog?.epoch ?? 0) === epoch && owner === this.contentOwner
            && generation === this.loadGeneration && revision === SchemaRegistry.revision;
        const current = () => unchanged() && owns() && unchanged();
        if (!current()) return;
        retireExecutionEntryScene(this);
        if (this.loadingScene === name) { generation++; this.cancelSceneLoad(); }
        if (!current()) return;
        if (catalog) {
            if (!catalog.replace({ kind: 'scene', name }, script, current)) return;
            epoch++;
            if (!current()) return;
        }
        else Object.defineProperty(this.scenes, name, { configurable: true, enumerable: true, value: script, writable: true });
        retireExecutionEntryScene(this);
        this.contentOwner = Object.freeze({});
    }

    public adoptOwnedContinuation(admission: OwnedContinuation): void {
        retireExecutionEntryScene(this);
        const record = ownedContinuationRecord(admission);
        if (record.catalog !== this.ownedCatalog || record.scene !== this.currentSceneName || record.cursor !== this.currentIndex
            || !sameContinuationJson(record.layout, this.runtimeScript, { spent: 0 })) throw new Error('Owned restored runtime does not match.');
        const layout = ownedLayoutFromAdmission(admission);
        retireExecutionEntryScene(this);
        this.ownedLayout = layout; this.runtimeScript = record.layout;
        this.runtimeOrigins = Object.freeze(record.layoutEntries.map(entry => entry.provenance)) as unknown as CommandProvenance[];
    }

    public cancelSceneLoad(): void {
        retireExecutionEntryScene(this);
        this.navigationOwner = Object.freeze({});
        this.loadGeneration += 1;
        const sceneName = this.loadingScene;
        this.loadingScene = undefined;
        if (sceneName !== undefined) this.deps.events.emit('scene:loaded', sceneName);
    }

    public captureOwnedScene(): OwnedVersion {
        if (!this.ownedLayout || !this.ownedCatalog) throw new Error('Runtime layout is not owned.');
        const record = readOwnedLayout(this.ownedLayout);
        if (record.catalog !== this.ownedCatalog || record.scene !== this.currentSceneName) throw new Error('Owned runtime layout changed.');
        this.ownedCatalog.captureScope(record.scene, record.dependencies);
        return captureOwnedScene(this.ownedLayout, this.currentIndex);
    }

    public captureSceneContinuation(): SceneContinuation {
        const script = this.getScene(this.currentSceneName);
        const continuation = parseFlowContinuation({
            injectedCommands: [],
            nextIndex: this.currentIndex,
            runtimeScript: this.runtimeScript,
            sourceFingerprint: sourceFingerprint(script, this.templateEntries()),
        });
        if (!continuation || !this.matchesOriginalScript(continuation.runtimeScript, script)) {
            throw new Error('Current scene cannot be saved safely.');
        }
        const { nextIndex, runtimeScript, sourceFingerprint: fingerprint } = continuation;
        return { nextIndex, runtimeScript, sourceFingerprint: fingerprint };
    }

    public captureSceneProvenance(): readonly CommandProvenance[] { return this.runtimeOrigins.map(provenance => snapshotProvenance(provenance)); }

    public commitSaveRestore(prepared: PreparedSceneRestore): void {
        retireExecutionEntryScene(this);
        if (!this.isPreparedContentCurrent(prepared)) throw new Error('Save restore changed before it could be applied.');
        retireExecutionEntryScene(this);
        this.preparedRestores.delete(prepared);
        this.currentSceneName = prepared.sceneName;
        this.currentIndex = prepared.index;
        this.ownedLayout = undefined;
        this.runtimeScript = this.ownedCatalog ? freezeOwned(structuredClone(prepared.runtimeScript)) : structuredClone(prepared.runtimeScript);
        this.runtimeOrigins = (prepared.provenance ? runtimeProvenance(prepared.provenance, prepared, prepared.sceneName).map(provenance => snapshotProvenance(provenance)) : undefined) ?? this.runtimeScript.map(entry => entry.kind === 'original'
            ? authoredProvenance('scene', prepared.sceneName, [entry.originalIndex]) : unknownProvenance('continuation-restore'));
        retireScenePresentationExecutions(this);
    }

    public getCommandAt(index: number): BaseCommand | undefined {
        return this.runtimeScript[index]?.command;
    }

    public getCommandProvenance(index: number): CommandProvenance | undefined { return this.runtimeOrigins[index]; }

    public getLastOriginalIndex(runtimeIndex: number): number {
        if (!isCursor(runtimeIndex)) return 0;
        for (let index = Math.min(runtimeIndex, this.runtimeScript.length - 1); index >= 0; index--) {
            const entry = this.runtimeScript[index];
            if (entry?.kind === 'original') return entry.originalIndex;
        }
        return 0;
    }

    public getOriginalIndex(runtimeIndex: number): number {
        const entry = this.runtimeScript[runtimeIndex];
        return entry?.kind === 'original' ? entry.originalIndex : -1;
    }

    public getOwnedContent(): OwnedContentCatalog | undefined { return this.ownedCatalog; }

    public getOwnedEntry(index: number): OwnedQueueEntry | undefined { return this.ownedLayout ? readOwnedLayout(this.ownedLayout).entries[index] : undefined; }

    public getOwnedNavigation(): object { return this.navigationOwner; }

    public getTemplate(name: string): Script | undefined {
        return this.ownedCatalog ? this.ownedCatalog.read({ kind: 'macro', name }) : this.templates.get(name);
    }

    public hasScene(name: string): boolean {
        return this.ownedCatalog ? this.ownedCatalog.version({ kind: 'scene', name }) !== undefined : Object.hasOwn(this.scenes, name);
    }

    public injectCommands(commands: BaseCommand[], provenance?: readonly CommandProvenance[]) {
        retireExecutionEntryScene(this);
        if (this.ownedCatalog) {
            const catalog = this.ownedCatalog;
            const epoch = catalog.epoch;
            const layout = this.ownedLayout;
            const navigation = this.navigationOwner;
            if (layout) {
                const next = injectOwnedLayout(layout, this.currentIndex, commands);
                if (catalog !== this.ownedCatalog || epoch !== catalog.epoch || navigation !== this.navigationOwner || layout !== this.ownedLayout) throw new Error('Owned runtime changed during injection.');
                retireExecutionEntryScene(this);
                this.ownedLayout = next;
                const record = readOwnedLayout(next);
                this.runtimeScript = record.runtime;
                this.runtimeOrigins = Object.freeze(record.entries.map(entry => entry.provenance)) as unknown as CommandProvenance[];
                return;
            }
            const owned = snapshotOwnedCommands(commands);
            const metadata = commands.map((_command, index) => provenance?.[index] ? snapshotProvenance(provenance[index]) : unknownProvenance('runtime-injection'));
            if (catalog !== this.ownedCatalog || epoch !== catalog.epoch || navigation !== this.navigationOwner) throw new Error('Owned runtime changed during injection.');
            retireExecutionEntryScene(this);
            this.runtimeScript = Object.freeze([...this.runtimeScript.slice(0, this.currentIndex), ...owned.map(command => Object.freeze({ command, kind: 'injected' as const })), ...this.runtimeScript.slice(this.currentIndex)]) as unknown as RuntimeEntry[];
            this.runtimeOrigins = Object.freeze([...this.runtimeOrigins.slice(0, this.currentIndex), ...metadata, ...this.runtimeOrigins.slice(this.currentIndex)]) as unknown as CommandProvenance[];
            return;
        }
        const injectedEntries: RuntimeEntry[] = commands.map((command) => ({ command, kind: 'injected' }));
        const origins = commands.map((_command, index) => provenance?.[index] ? snapshotProvenance(provenance[index]) : unknownProvenance('runtime-injection'));
        retireExecutionEntryScene(this);
        if (Object.isFrozen(this.runtimeScript) || Object.isFrozen(this.runtimeOrigins)) {
            this.runtimeScript = [...this.runtimeScript.slice(0, this.currentIndex), ...injectedEntries, ...this.runtimeScript.slice(this.currentIndex)];
            this.runtimeOrigins = [...this.runtimeOrigins.slice(0, this.currentIndex), ...origins, ...this.runtimeOrigins.slice(this.currentIndex)];
        } else {
            this.runtimeScript.splice(this.currentIndex, 0, ...injectedEntries);
            this.runtimeOrigins.splice(this.currentIndex, 0, ...origins);
        }
    }

    public isPreparedRestoreCurrent(prepared: PreparedSceneRestore): boolean {
        return this.preparedRestores.get(prepared)?.generation === this.loadGeneration && this.isPreparedContentCurrent(prepared);
    }

    public isSceneContinuationCurrent(sceneName: string, continuation: SceneContinuation): boolean {
        if (this.currentSceneName !== sceneName || this.currentIndex !== continuation.nextIndex) return false;
        const descriptor = this.ownedCatalog ? { value: this.ownedCatalog.read({ kind: 'scene', name: sceneName }) } : Object.getOwnPropertyDescriptor(this.scenes, sceneName);
        if (!descriptor || !Object.hasOwn(descriptor, 'value') || !Array.isArray(descriptor.value)) return false;
        return sceneContinuationMatches(continuation, this.runtimeScript, descriptor.value as Script, this.templateEntries())
            && this.currentSceneName === sceneName && this.currentIndex === continuation.nextIndex;
    }

    public async jumpToScene(sceneName: string, startIndex: number = 0, owns: () => boolean = () => true) {
        const catalog = this.ownedCatalog, epoch = catalog?.epoch, owner = this.contentOwner;
        const revision = SchemaRegistry.revision, scenes = this.scenes, templates = this.templates;
        const legacy = !catalog && Object.getOwnPropertyDescriptor(scenes, sceneName);
        let snapshot: unknown;
        try { if (legacy && Object.hasOwn(legacy, 'value')) snapshot = snapshotNarrativeData(legacy.value as unknown); }
        catch { /* Legacy handlers may accept non-JSON payloads; replacements still change contentOwner. */ }
        let generation = this.loadGeneration;
        const unchanged = () => owner === this.contentOwner && catalog === this.ownedCatalog && catalog?.epoch === epoch
            && scenes === this.scenes && templates === this.templates && revision === SchemaRegistry.revision && generation === this.loadGeneration
            && (!snapshot || narrativeDataCurrent(snapshot, Object.getOwnPropertyDescriptor(scenes, sceneName)?.value));
        const current = () => unchanged() && owns() && unchanged();
        if (!current()) return;
        const { assets, events, logger } = this.deps;
        const script = this.hasScene(sceneName) ? this.getScene(sceneName) : undefined;
        if (!current()) return;
        if (!isCursor(startIndex) || (script && startIndex > script.length)) {
            throw new Error('Scene cursor is invalid.');
        }
        // Reserve our one cancellation increment before its event can start another navigation.
        generation++;
        this.cancelSceneLoad();
        if (!current()) return;
        if (!script) {
            logger.error(`Scene '${sceneName}' missing.`);
            return;
        }
        this.loadingScene = sceneName;
        let adopted = false;
        try {
            events.emit('scene:loading', sceneName);
            if (!current()) return;
            await assets.preloadSceneAssets(script);
            if (!current()) return;

            const layout = catalog ? createOwnedRootLayout(catalog, sceneName) : undefined;
            const record = layout ? readOwnedLayout(layout) : undefined;
            const runtime = record?.runtime ?? script.map((command, originalIndex) => ({ command, kind: 'original' as const, originalIndex }));
            const origins = record ? Object.freeze(record.entries.map(entry => entry.provenance)) as unknown as CommandProvenance[]
                : script.map((_command, index) => authoredProvenance('scene', sceneName, [index]));
            if (!current()) return;
            retireExecutionEntryScene(this);
            this.currentSceneName = sceneName;
            this.runtimeScript = runtime;
            this.runtimeOrigins = origins;
            this.ownedLayout = layout;
            this.currentIndex = startIndex;
            adopted = true;
        } finally {
            if (generation === this.loadGeneration && this.loadingScene === sceneName) {
                this.loadingScene = undefined;
                if (adopted) retireScenePresentationExecutions(this);
                if (generation === this.loadGeneration) events.emit('scene:loaded', sceneName);
            }
        }
    }

    public loadOwnedContent(scenes: SceneMap, templates: Record<string, Script> = {}, owns: () => boolean = () => true): void {
        const owner = this.contentOwner;
        const before = this.ownedCatalog;
        const epoch = before?.epoch;
        const revision = SchemaRegistry.revision;
        let generation = this.loadGeneration;
        const unchanged = () => owner === this.contentOwner && before === this.ownedCatalog && before?.epoch === epoch
            && generation === this.loadGeneration && revision === SchemaRegistry.revision;
        const current = () => unchanged() && owns() && unchanged();
        if (!current()) throw new Error('Scene content admission owner changed.');
        retireExecutionEntryScene(this);
        const catalog = new OwnedContentCatalog(scenes, templates);
        if (!current()) throw new Error('Scene content changed during owned admission.');
        const interruptedLoad = this.loadingScene !== undefined;
        // Own cancellation advances once; a callback's newer load must remain separate.
        generation++;
        this.cancelSceneLoad();
        if (!current()) throw new Error('Scene content changed during owned admission.');
        if (interruptedLoad) {
            for (const kind of ['scene', 'macro'] as const) {
                for (const [, commands] of ownedCatalogEntries.call(catalog, kind)) validateOwnedCommandSchemas(commands);
            }
            if (!current()) throw new Error('Scene content changed during owned admission.');
        }
        retireExecutionEntryScene(this);
        if (before) closeOwnedContent.call(before);
        this.ownedCatalog = catalog; this.ownedLayout = undefined;
        retireExecutionEntryScene(this);
        this.contentOwner = Object.freeze({});
    }

    public loadScenes(scenes: SceneMap, owns: () => boolean = () => true) {
        const catalog = this.ownedCatalog, epoch = catalog?.epoch, owner = this.contentOwner;
        let generation = this.loadGeneration;
        const unchanged = () => catalog === this.ownedCatalog && catalog?.epoch === epoch && owner === this.contentOwner && generation === this.loadGeneration;
        const current = () => unchanged() && owns() && unchanged();
        if (!current()) return;
        generation++;
        this.cancelSceneLoad();
        if (!current()) return;
        retireExecutionEntryScene(this);
        if (catalog) closeOwnedContent.call(catalog);
        this.ownedCatalog = undefined; this.ownedLayout = undefined;
        retireExecutionEntryScene(this);
        this.contentOwner = Object.freeze({});
        this.scenes = scenes;
    }

    public async prepareSaveRestore(sceneName: string, index: number, continuation?: FlowContinuation): Promise<PreparedSceneRestore> {
        const generation = this.loadGeneration;
        const script = this.getScene(sceneName);
        if (!isCursor(index) || index > script.length) throw new Error('Save scene cursor is invalid.');
        const parsed = continuation === undefined ? undefined : parseFlowContinuation(continuation, reason => this.reportProvenance(reason));
        if (continuation !== undefined && !parsed) throw new Error('Save continuation is invalid.');
        const fingerprint = sourceFingerprint(script, this.templateEntries());
        if (parsed && (parsed.sourceFingerprint !== fingerprint || !this.matchesOriginalScript(parsed.runtimeScript, script))) {
            throw new Error('Scene or macro content changed since this save.');
        }
        const prepared: PreparedSceneRestore = {
            ...(parsed?.provenance ? { provenance: validateProvenancePacket(parsed, sceneName, unit => this.readAuthoredUnit(unit), reason => this.reportProvenance(reason)) } : {}),
            index: parsed?.nextIndex ?? index,
            runtimeScript: parsed?.runtimeScript ?? structuredClone(script.map((command, originalIndex) => ({ command, kind: 'original' as const, originalIndex }))),
            sceneName,
            sourceFingerprint: fingerprint,
        };
        const commands = [
            ...prepared.runtimeScript.map(entry => entry.command),
            ...(parsed?.injectedCommands ?? []),
            ...(parsed?.replay ? [parsed.replay.command] : []),
        ];
        this.appendReferencedTemplates(commands);
        await this.deps.assets.preloadSceneAssets(commands, { strict: true });
        if (generation !== this.loadGeneration) throw new Error('Scene navigation changed while preparing this save.');
        this.preparedRestores.set(prepared, { continuation: parsed, generation });
        if (!this.isPreparedRestoreCurrent(prepared)) {
            this.preparedRestores.delete(prepared);
            throw new Error('Scene or macro content changed while preparing this save.');
        }
        return prepared;
    }

    public readAuthoredUnit(unit: ProvenanceUnit): Script | undefined {
        if (this.ownedCatalog) return this.ownedCatalog.read(unit);
        if (unit.kind === 'macro') return this.templates.get(unit.name);
        const descriptor = Object.getOwnPropertyDescriptor(this.scenes, unit.name);
        return descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value as Script : undefined;
    }

    public registerTemplate(name: string, script: Script) {
        retireExecutionEntryScene(this);
        if (this.ownedCatalog) this.ownedCatalog.replace({ kind: 'macro', name }, script);
        else this.templates.set(name, script);
        retireExecutionEntryScene(this);
        this.contentOwner = Object.freeze({});
    }

    public restoreSceneProvenance(provenance?: readonly CommandProvenance[]): void {
        retireExecutionEntryScene(this);
        const origins = provenance?.length === this.runtimeScript.length ? provenance.map(provenance => snapshotProvenance(provenance)) : this.runtimeScript.map(entry => entry.kind === 'original'
            ? authoredProvenance('scene', this.currentSceneName, [entry.originalIndex]) : unknownProvenance('continuation-restore'));
        retireExecutionEntryScene(this);
        this.ownedLayout = undefined;
        this.runtimeOrigins = origins;
    }

    private appendReferencedTemplates(commands: Script): void {
        const visited = new Set<string>();
        const walk = (script: Script) => {
            for (const command of script) {
                if (command.type === 'call' && typeof command.name === 'string' && !visited.has(command.name)) {
                    visited.add(command.name);
                    const template = this.getTemplate(command.name);
                    if (template) {
                        commands.push(...template);
                        walk(template);
                    }
                }
                for (const key of commandChildKeys(command.type)) {
                    if (Array.isArray(command[key])) walk(command[key] as Script);
                }
                if (command.type === 'choice' && Array.isArray(command.options)) {
                    for (const option of command.options as { commands?: Script }[]) {
                        if (Array.isArray(option.commands)) walk(option.commands);
                    }
                }
            }
        };
        walk([...commands]);
    }

    private getScene(name: string): Script {
        if (!this.hasScene(name)) throw new Error(`Scene '${name}' is missing.`);
        return this.ownedCatalog?.read({ kind: 'scene', name }) ?? this.scenes[name];
    }

    private isPreparedContentCurrent(prepared: PreparedSceneRestore): boolean {
        const revision = SchemaRegistry.revision;
        if (!this.preparedRestores.has(prepared) || !this.hasScene(prepared.sceneName)) return false;
        if (!parseFlowContinuation({ injectedCommands: [], nextIndex: prepared.index, runtimeScript: prepared.runtimeScript, sourceFingerprint: prepared.sourceFingerprint })) return false;
        const script = this.getScene(prepared.sceneName);
        if (prepared.sourceFingerprint !== sourceFingerprint(script, this.templateEntries()) || !isCursor(prepared.index)
            || prepared.index > prepared.runtimeScript.length || !this.matchesOriginalScript(prepared.runtimeScript, script)) return false;
        const packet = this.preparedRestores.get(prepared)?.continuation;
        if (packet && prepared.provenance) prepared.provenance = validateProvenancePacket({ ...packet, provenance: prepared.provenance }, prepared.sceneName,
            unit => this.readAuthoredUnit(unit), reason => this.reportProvenance(reason));
        return revision === SchemaRegistry.revision && prepared.sourceFingerprint === sourceFingerprint(this.getScene(prepared.sceneName), this.templateEntries()) && this.matchesOriginalScript(prepared.runtimeScript, this.getScene(prepared.sceneName));
    }

    private matchesOriginalScript(runtimeScript: RuntimeEntry[], script: Script): boolean {
        const originals = runtimeScript.filter(entry => entry.kind === 'original');
        return originals.length === script.length && originals.every((entry, index) => entry.kind === 'original'
            && entry.originalIndex === index && canonicalContinuationJson(entry.command) === canonicalContinuationJson(script[index]));
    }

    private reportProvenance(reason: string): void {
        if (this.deps.logger.warn) this.deps.logger.warn(reason);
        else this.deps.logger.error(reason);
    }

    private templateEntries(): [string, Script][] { return this.ownedCatalog?.entries('macro') ?? [...this.templates]; }
}
