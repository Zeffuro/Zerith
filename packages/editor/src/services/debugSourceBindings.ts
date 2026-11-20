import type { ExecutionContext, Script } from '@zeffuro/zerith-core';

import { Engine, FlowManager, registerEngineDisposal, SceneManager } from '@zeffuro/zerith-core';
import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { DebugRunBinding } from './debugRunSession';
import type { DebugSourceTargetIndex } from './debugSourceTargets';
import type { NarrativeSourceDescriptor, NarrativeUnit } from './narrativeSourceBacking';

import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { canonicalPathForComparison } from '../utils/pathComparison';
import { captureDebugGraph, captureDebugMethod, captureDebugPrototype, captureDebugRawWitness } from './debugSourceBindingGuards';
import { buildDebugSourceTargets, debugSourceTargetKey } from './debugSourceTargets';
import { narrativeDataSignature, narrativeUnitSignature } from './narrativeDebugModel';
import { describeNarrativeBacking } from './narrativeSourceBacking';
import { captureReadAnalyticsSources, captureReadFields, ownReadData } from './readAnalyticsOwnership';

export type DebugSourceBinding = DebugRunBinding & Readonly<{ backing: NarrativeSourceDescriptor; sourceTargetKey: string }>;
export type DebugSourceBindings = Readonly<{
    bindings: readonly DebugSourceBinding[]; current: () => boolean; dispose: () => void; index?: DebugSourceTargetIndex; issues: readonly string[]; status: 'ready' | 'unavailable'; units?: readonly VerifiedUnit[]; verify: () => boolean;
}>;
type VerifiedUnit = Readonly<{ backing: NarrativeSourceDescriptor; native: NarrativeUnit; signature: string; source: NarrativeUnit }>;
const engineCurrent = captureDebugPrototype(Engine.prototype), flowCurrent = captureDebugPrototype(FlowManager.prototype), sceneCurrent = captureDebugPrototype(SceneManager.prototype);
const subscribeBridge = useEngineBridgeStore.subscribe, subscribeProject = useProjectStore.subscribe, subscribeWorkbench = useWorkbenchStore.subscribe;
const readBridge = useEngineBridgeStore.getState, readProject = useProjectStore.getState, readWorkbench = useWorkbenchStore.getState;
const revisionPrototype = Object.getPrototypeOf(SchemaRegistry) as object;
// eslint-disable-next-line @typescript-eslint/unbound-method -- Call only with the native singleton receiver.
const revisionGetter = Object.getOwnPropertyDescriptor(revisionPrototype, 'revision')!.get!;
// eslint-disable-next-line @typescript-eslint/unbound-method -- Call only with the captured native Scene receiver.
const nativeCatalog = SceneManager.prototype.getOwnedContent, nativeRead = SceneManager.prototype.readAuthoredUnit;

export function captureDebugSourceBindings(engine: Engine, owns: () => boolean = () => true): DebugSourceBindings {
    let retired = false;
    const subscriptions: (() => void)[] = [];
    const dispose = () => { retired = true; for (const unsubscribe of subscriptions.splice(0)) unsubscribe(); };
    const unavailable = (message: string): DebugSourceBindings => { dispose(); return Object.freeze({ bindings: Object.freeze([]), current: () => false, dispose, issues: Object.freeze([message.slice(0, 4096)]), status: 'unavailable', verify: () => false }); };
    try {
        const bridge = readBridge(), project = readProject(), workbench = readWorkbench();
        const projectFields = captureReadFields(project, ['macros', 'manifest', 'projectGeneration', 'projectPath', 'sceneDocuments', 'scenePaths', 'scenes', 'treeRevision']);
        const bridgeFields = captureReadFields(bridge, ['engine', 'previewSourceFile']), workbenchFields = captureReadFields(workbench, ['tabs']);
        if (bridge.engine !== engine || !project.projectPath || project.projectPath.length > 32_768 || !project.manifest || !engineCurrent(engine)) return unavailable('A current default preview Engine and project are required.');
        const flow = ownReadData(engine, 'flow'), scene = ownReadData(engine, 'scenes');
        if (!flow || typeof flow !== 'object' || !scene || typeof scene !== 'object' || !flowCurrent(flow) || !sceneCurrent(scene)) return unavailable('Native Flow and Scene implementations are required.');
        const engineFields = captureReadFields(engine, ['_assetResolver', 'animations', 'assets', 'audio', 'config', 'destroyed', 'display', 'events', 'flow', 'history', 'input', 'items', 'manifest', 'notifications', 'overlay', 'readProgress', 'saves', 'scenes', 'spritesheets', 'startScreen', 'stateManager']);
        const flowFields = captureReadFields(flow, ['destroyed', 'events', 'handlerRevision', 'handlers', 'scenes']);
        const sceneFields = captureReadFields(scene, ['contentOwner', 'deps', 'ownedCatalog']);
        const catalog = nativeCatalog.call(scene as SceneManager);
        if (!catalog) return unavailable('Immutable authored content is unavailable for this preview.');
        const catalogPrototype = Object.getPrototypeOf(catalog) as object;
        const catalogCurrent = captureDebugPrototype(catalogPrototype);
        const capture = captureDebugMethod(catalog, 'captureRestoreSources');
        const entries = captureDebugMethod(catalog, 'entries');
        const revision = revisionGetter.call(SchemaRegistry) as number;
        let nativeSourceCurrent = () => true;
        const cheap = () => !retired && Object.getOwnPropertyDescriptor(useProjectStore, 'getState')?.value === readProject
            && Object.getOwnPropertyDescriptor(useProjectStore, 'subscribe')?.value === subscribeProject
            && Object.getOwnPropertyDescriptor(useEngineBridgeStore, 'subscribe')?.value === subscribeBridge && Object.getOwnPropertyDescriptor(useWorkbenchStore, 'subscribe')?.value === subscribeWorkbench
            && Object.getOwnPropertyDescriptor(useEngineBridgeStore, 'getState')?.value === readBridge && Object.getOwnPropertyDescriptor(useWorkbenchStore, 'getState')?.value === readWorkbench
            && Object.getPrototypeOf(SchemaRegistry) === revisionPrototype && Object.getOwnPropertyDescriptor(revisionPrototype, 'revision')?.get === revisionGetter
            && !Object.hasOwn(SchemaRegistry, 'revision') && revisionGetter.call(SchemaRegistry) === revision
            && projectFields(readProject()) && bridgeFields(readBridge()) && workbenchFields(readWorkbench())
            && engineCurrent(engine) && engineFields(engine) && ownReadData(engine, 'destroyed') === false
            && flowCurrent(flow) && flowFields(flow) && ownReadData(flow, 'destroyed') === false && ownReadData(flow, 'scenes') === scene
            && sceneCurrent(scene) && sceneFields(scene) && nativeCatalog.call(scene as SceneManager) === catalog
            && catalogCurrent(catalog) && Reflect.ownKeys(catalog).length === 0 && capture.current() && entries.current() && nativeSourceCurrent();
        let rawCurrent = () => true;
        const invalidate = (observed: boolean) => { try { if (!observed || !cheap() || !rawCurrent()) dispose(); } catch { dispose(); } };
        subscriptions.push(
            subscribeProject((next, previous) => { invalidate(projectFields(next) && projectFields(previous)); }),
            subscribeBridge((next, previous) => { invalidate(bridgeFields(next) && bridgeFields(previous)); }),
            subscribeWorkbench((next, previous) => { invalidate(workbenchFields(next) && workbenchFields(previous)); }),
            registerEngineDisposal(engine, dispose),
        );
        if (!cheap()) return unavailable('Preview source ownership changed before capture.');
        const sources = captureReadAnalyticsSources(project, workbench.tabs, revision);
        if (sources.status !== 'ready') return unavailable(sources.issues[0] ?? 'Project source is pending or unavailable.');
        const sourceUnits = sources.units;
        if (sourceUnits.length > 10_000) return unavailable('Project source exceeds 10,000 units.');
        const sourceProof = Reflect.apply(capture.value, catalog, []) as ReturnType<typeof catalog.captureRestoreSources>;
        nativeSourceCurrent = sourceProof.current;
        const nativeLists: { kind: 'macro' | 'scene'; units: [string, Script][] }[] = [];
        let nativeCount = 0;
        for (const kind of ['scene', 'macro'] as const) {
            const units = Reflect.apply(entries.value, catalog, [kind]) as [string, Script][];
            if (!cheap() || !sourceProof.current()) return unavailable('Native content changed during capture.');
            if ((nativeCount += units.length) > 10_000) return unavailable('Native source exceeds 10,000 units.');
            nativeLists.push({ kind, units });
        }
        const pathMap = new Map<string, { count: number; index: number }>(), sourceMap = new Map<string, number>();
        let sourceKeyCharacters = 0;
        for (const [index, unit] of sourceUnits.entries()) {
            const key = unitKey(unit);
            if (sourceMap.has(key)) return unavailable('Project source unit identity is duplicated.');
            if ((sourceKeyCharacters += key.length) > 8 * 1024 * 1024) return unavailable('Project unit keys exceed their aggregate limit.');
            sourceMap.set(key, index);
            if (unit.kind !== 'scene') continue;
            const path = ownReadData(project.scenePaths, unit.name);
            if (typeof path !== 'string') continue;
            if (path.length > 32_768) return unavailable('Source backing path exceeds the debugger limit.');
            const pathKey = canonicalPathForComparison(path), previous = pathMap.get(pathKey);
            if (previous) previous.count++; else pathMap.set(pathKey, { count: 1, index });
        }
        const engineManifest = captureDebugGraph(ownReadData(engine, 'manifest')), manifestData = captureDebugGraph(project.manifest);
        const config = captureDebugGraph(ownReadData(engine, 'config'), true);
        rawCurrent = captureDebugRawWitness(project.sceneDocuments, workbench.tabs);
        let sourceCharacters = 0;
        const sourceSignatures = sourceUnits.map(unit => {
            const signature = narrativeDataSignature(unit.commands, 200_000);
            if ((sourceCharacters += signature.length) > 16 * 1024 * 1024) throw new Error('Project source comparison exceeds its aggregate limit.');
            return signature;
        });
        const inspect = () => cheap() && sourceProof.current() && sources.current() && manifestData() && engineManifest() && config()
            && sourceUnits.every((unit, index) => narrativeDataSignature(unit.commands, 200_000) === sourceSignatures[index]) && cheap() && sourceProof.current();
        if (!inspect() || !owns() || retired || !inspect()) return unavailable('Preview source ownership changed during capture.');
        const units: { commands: Script; kind: 'macro' | 'scene'; name: string }[] = [];
        const backing = new Map<string, NarrativeSourceDescriptor>();
        const sourceUnitsByTarget = new Map<string, NarrativeUnit>();
        const verifiedUnits: VerifiedUnit[] = [];
        const matched = new Set<number>();
        let signatureCharacters = 0;
        for (const { kind, units: nativeUnits } of nativeLists) {
            for (const [name] of nativeUnits) {
                let sourceIndex = sourceMap.get(unitKey({ kind, name }));
                const temporary = kind === 'scene' && name === 'preview' && typeof bridge.previewSourceFile === 'string';
                if (temporary) {
                    const path = canonicalPathForComparison(bridge.previewSourceFile!);
                    const match = pathMap.get(path);
                    if (!match || match.count !== 1 || (sourceMap.has(unitKey({ kind: 'scene', name: 'preview' })) && sourceUnits[match.index].name !== 'preview')) return unavailable('Temporary preview source is ambiguous with authored scene units.');
                    sourceIndex = match.index;
                }
                if (sourceIndex === undefined) return unavailable(`No verified project backing exists for ${kind} ${name}.`);
                const unit = { kind, name }, commands = nativeRead.call(scene as SceneManager, unit);
                if (!commands || !Object.isFrozen(commands) || sourceProof.read(unit) !== commands) return unavailable('Native authored unit is mutable or unavailable.');
                const signature = narrativeUnitSignature(commands);
                signatureCharacters += signature.length;
                if (signatureCharacters > 16 * 1024 * 1024) return unavailable('Debug source comparison exceeds its aggregate limit.');
                if (signature !== sourceSignatures[sourceIndex]) return unavailable(`Native ${kind} ${name} differs from current project source.`);
                const descriptor = describeNarrativeBacking(context(unit), project, temporary ? bridge.previewSourceFile : undefined);
                if (descriptor && descriptor.file.length > 32_768) return unavailable('Source backing path exceeds the debugger limit.');
                if (!descriptor) return unavailable(`Source backing is unavailable for ${kind} ${name}.`);
                const source = sourceUnits[sourceIndex];
                verifiedUnits.push(Object.freeze({ backing: descriptor, native: Object.freeze(unit), signature, source: Object.freeze({ kind: source.kind, name: source.name }) }));
                matched.add(sourceIndex); backing.set(unitKey(unit), descriptor); units.push({ commands, kind, name });
                if (temporary) sourceUnitsByTarget.set(unitKey(unit), sourceUnits[sourceIndex]);
            }
        }
        if (matched.size !== sourceUnits.length) return unavailable('Some project units are missing from the immutable runtime catalog.');
        const index = buildDebugSourceTargets(units);
        if (index.status !== 'ready') return unavailable(index.diagnostics[0]?.message ?? 'Source targets are unavailable.');
        const current = () => {
            if (retired) return false;
            try { if (!cheap() || !owns() || retired || !cheap()) dispose(); } catch { dispose(); }
            return !retired;
        };
        const verify = () => {
            if (!current()) return false;
            try { if (!inspect()) dispose(); } catch { dispose(); }
            return !retired;
        };
        if (!verify()) return unavailable('Source ownership expired before publication.');
        const bindings = Object.freeze(index.targets.map(target => {
            const key = unitKey(target.unit), source = sourceUnitsByTarget.get(key);
            return Object.freeze({ backing: backing.get(key)!, current, sourceTargetKey: source ? debugSourceTargetKey(source, target.selector) : target.key, target });
        }));
        return Object.freeze({ bindings, current, dispose, index, issues: Object.freeze([]), status: 'ready', units: Object.freeze(verifiedUnits), verify });
    } catch (error) {
        dispose();
        let message = 'Debug source bindings are unavailable.';
        try {
            const descriptor = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'message') : undefined;
            if (typeof descriptor?.value === 'string') message = descriptor.value;
        } catch { /* Failure metadata cannot revive a retired source owner. */ }
        return unavailable(message);
    }
}

function context(unit: NarrativeUnit): ExecutionContext {
    return { executionScene: '', generation: 0, occurrence: 0, provenance: { frames: [], iterations: [], origin: { address: { path: [], unit }, kind: 'authored' } } };
}
function unitKey(unit: NarrativeUnit): string { return `[${JSON.stringify(unit.kind)},${JSON.stringify(unit.name)}]`; }
