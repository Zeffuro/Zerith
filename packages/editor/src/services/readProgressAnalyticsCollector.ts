import type { Engine } from '@zeffuro/zerith-core';

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { DeclaredReadRoutesReport } from './declaredReadRoutes';
import type { ReadAnalyticsGroup, ReadAnalyticsReport } from './readProgressAnalytics';

import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { declaredRouteReadGroups, summarizeDeclaredReadRoutes } from './declaredReadRoutes';
import { getPreviewReadStatus } from './previewReadScope';
import { captureReadAnalyticsDeclarations } from './readAnalyticsDeclarations';
import { captureReadAnalyticsSources, captureReadFields, captureReadMethod, ownReadData } from './readAnalyticsOwnership';
import { analyzeReadProgress, cloneReadAnalyticsRequirement } from './readProgressAnalytics';

export type ReadAnalyticsSnapshot = Readonly<{
    authoredStatus: 'available' | 'disabled' | 'unavailable'; declaredRoutes: DeclaredReadRoutesReport; issues: readonly string[]; legacyStatus: 'available' | 'not-requested' | 'unavailable';
    preview: Readonly<{ sourceFile?: string; tracking: 'untracked' }>; report?: ReadAnalyticsReport; sourceBasis: 'current-writer-documents-and-project-projection'; sourceStatus: 'invalid' | 'pending' | 'ready' | 'unavailable';
}>;
const readBridge = useEngineBridgeStore.getState, readProject = useProjectStore.getState, readWorkbench = useWorkbenchStore.getState;
// Capture the native revision getter without schema evaluation.
const registryPrototype = Object.getPrototypeOf(SchemaRegistry) as object;
// eslint-disable-next-line @typescript-eslint/unbound-method -- Invoke only with the captured native singleton.
const revisionGetter = Object.getOwnPropertyDescriptor(registryPrototype, 'revision')!.get!;

export function createReadAnalyticsCollector() {
    let collecting = false, disposed = false, sequence = 0;
    let accepted: { current: () => boolean; snapshot: ReadAnalyticsSnapshot } | undefined;
    const listeners = new Set<() => void>();
    const refresh = (options: { groups?: readonly ReadAnalyticsGroup[]; includeLegacy?: boolean } = {}): ReadAnalyticsSnapshot | undefined => {
        const request = ++sequence;
        if (disposed || collecting) return;
        collecting = true;
        try {
            accepted = undefined;
            const bridge = readBridge(), project = readProject(), workbench = readWorkbench();
            const projectFields = captureReadFields(project, ['activeFile', 'macros', 'manifest', 'projectGeneration', 'projectPath', 'sceneDocuments', 'scenePaths', 'scenes', 'treeRevision']);
            const bridgeFields = captureReadFields(bridge, ['engine', 'previewSourceFile']), workbenchFields = captureReadFields(workbench, ['activeTabId', 'tabs']);
            const engine = ownReadData(bridge, 'engine') as Engine | undefined;
            const engineFields = engine ? captureReadFields(engine, ['_assetResolver', '_manifest', 'config', 'destroyed', 'readProgress', 'scenes']) : undefined;
            const scenes = engine && ownReadData(engine, 'scenes');
            const sceneFields = scenes && typeof scenes === 'object' ? captureReadFields(scenes, ['contentOwner', 'loadGeneration', 'ownedCatalog', 'runtimeScript']) : undefined;
            const revision = revisionGetter.call(SchemaRegistry) as number;
            const scope = engine && getPreviewReadStatus(engine);
            const methodGuards: (() => boolean)[] = [];
            let retired = false;
            const current = (callbacks = true) => {
                if (retired) return false;
                try {
                    if (disposed || sequence !== request || Object.getOwnPropertyDescriptor(useProjectStore, 'getState')?.value !== readProject
                        || Object.getOwnPropertyDescriptor(useEngineBridgeStore, 'getState')?.value !== readBridge || Object.getOwnPropertyDescriptor(useWorkbenchStore, 'getState')?.value !== readWorkbench
                        || Object.getPrototypeOf(SchemaRegistry) !== registryPrototype || !!Object.getOwnPropertyDescriptor(SchemaRegistry, 'revision') || Object.getOwnPropertyDescriptor(registryPrototype, 'revision')?.get !== revisionGetter || revisionGetter.call(SchemaRegistry) !== revision
                        || !projectFields(readProject()) || !bridgeFields(readBridge()) || !workbenchFields(readWorkbench())
                        || !!(engine && (ownReadData(engine, 'destroyed') === true || !engineFields!(engine) || (callbacks && getPreviewReadStatus(engine) !== scope)))
                        || !!(sceneFields && !sceneFields(scenes as object)) || (callbacks && methodGuards.some(check => !check()))
                        || !!(engine && (!engineFields!(engine) || (callbacks && getPreviewReadStatus(engine) !== scope)))
                        || !projectFields(readProject()) || !bridgeFields(readBridge()) || !workbenchFields(readWorkbench())) retired = true;
                } catch { retired = true; }
                return !retired;
            };
            if (!current()) return;
            const sources = captureReadAnalyticsSources(project, workbench.tabs, revision);
            const declarations = captureReadAnalyticsDeclarations(project.manifest);
            const fullCurrent = () => {
                if (!current()) return false;
                // Owner callbacks finish before nested data proofs; the final check invokes no callbacks.
                if (!sources.current() || !declarations.current() || !current(false)) { retired = true; return false; }
                return true;
            };
            if (!fullCurrent()) return;
            const issues = [...sources.issues];
            let authoredStatus: ReadAnalyticsSnapshot['authoredStatus'] = scope?.enabled ? 'unavailable' : (scope ? 'disabled' : 'unavailable');
            let legacyStatus: ReadAnalyticsSnapshot['legacyStatus'] = ownReadData(options, 'includeLegacy') === true ? 'unavailable' : 'not-requested';
            let report: ReadAnalyticsReport | undefined;
            try {
                const groups = [...snapshotGroups(ownReadData(options, 'groups')), ...(declarations.parsed.status === 'ready' ? declaredRouteReadGroups(declarations.parsed.value) : [])];
                if (groups.length > 256) throw new Error('Read groups and declared endings exceed the 256-group inspection limit.');
                let requirements = 0;
                for (const group of groups) if ((requirements += group.required.length) > 100_000) throw new Error('Read groups and declared endings exceed the 100,000-marker inspection limit.');
                if (!fullCurrent()) return;
                let authored: unknown, legacy: unknown;
                if (sources.status === 'ready') {
                    const progress = engine && ownReadData(engine, 'readProgress');
                    if (progress && typeof progress === 'object') {
                        if (scope?.enabled && scope.key) {
                            const method = captureReadMethod(progress, 'getAllAuthored');
                            if (method) methodGuards.push(method.current);
                            if (!fullCurrent()) return;
                            if (method?.current() && fullCurrent()) {
                                authored = method.call(() => fullCurrent() && method.current() && fullCurrent());
                                if (!method.current() || !fullCurrent()) return;
                                if (!Array.isArray(authored)) throw new TypeError('Authored read progress is unavailable.');
                                authoredStatus = 'available';
                            }
                        }
                        if (legacyStatus !== 'not-requested') {
                            const method = captureReadMethod(progress, 'getAll');
                            if (method) methodGuards.push(method.current);
                            if (!fullCurrent()) return;
                            if (method?.current() && fullCurrent()) {
                                legacy = method.call(() => fullCurrent() && method.current() && fullCurrent());
                                if (!method.current() || !fullCurrent()) return;
                                if (!Array.isArray(legacy)) throw new TypeError('Legacy read progress is unavailable.');
                                legacyStatus = 'available';
                            }
                        }
                    }
                    if ((authored !== undefined && !Array.isArray(authored)) || (legacy !== undefined && !Array.isArray(legacy))) throw new TypeError('Read progress returned an unavailable reference snapshot.');
                    report = analyzeReadProgress(sources.units, { ...(authored === undefined ? {} : { authored }), ...(legacy === undefined ? {} : { legacy }) }, groups, ['preview']);
                }
            } catch (error) { issues.push(error instanceof Error ? error.message : 'Read analytics is unavailable.'); report = undefined; }
            if (!fullCurrent()) return;
            const snapshot = freezeSnapshot({ authoredStatus, declaredRoutes: summarizeDeclaredReadRoutes(declarations.parsed, report), issues, legacyStatus, preview: { ...(typeof bridge.previewSourceFile === 'string' ? { sourceFile: bridge.previewSourceFile } : {}), tracking: 'untracked' },
                ...(report ? { report } : {}), sourceBasis: 'current-writer-documents-and-project-projection', sourceStatus: sources.status });
            if (!fullCurrent()) return;
            accepted = { current: fullCurrent, snapshot };
            const observers = [...listeners];
            for (const listener of observers) {
                if (!fullCurrent()) { accepted = undefined; return; }
                if (!listeners.has(listener)) continue;
                try { listener(); } catch { continue; }
            }
            if (!fullCurrent()) { accepted = undefined; return; }
            return snapshot;
        } finally { collecting = false; }
    };
    return {
        dispose: () => { disposed = true; sequence++; accepted = undefined; listeners.clear(); },
        getSnapshot: () => {
            const entry = accepted;
            if (!entry?.current()) { if (accepted === entry) accepted = undefined; return; }
            return accepted === entry ? entry.snapshot : undefined;
        },
        refresh,
        subscribe: (listener: () => void) => { if (!disposed) { if (listeners.size >= 512) throw new Error('Read analytics exceeds its observer limit.'); listeners.add(listener); } return () => { listeners.delete(listener); }; },
    };
}

function freezeSnapshot(value: ReadAnalyticsSnapshot): ReadAnalyticsSnapshot {
    const pending: object[] = [value], seen = new WeakSet<object>(); let work = 0;
    while (pending.length > 0) {
        const current = pending.pop()!; if (seen.has(current)) continue; seen.add(current);
        for (const key of Object.keys(current)) {
            if (++work > 1_000_000) throw new Error('Read analytics exceeds its report size limit.');
            const child: unknown = Reflect.get(current, key); if (child && typeof child === 'object') pending.push(child);
        }
        Object.freeze(current);
    }
    return value;
}

function snapshotGroups(value: unknown): ReadAnalyticsGroup[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 256) throw new TypeError('Read groups are unavailable or exceed their limit.');
    let requirements = 0;
    const budget = { characters: 0, properties: 0 };
    return Array.from({ length: value.length }, (_, index) => {
        const group = ownReadData(value, String(index)), required = ownReadData(group, 'required');
        if (!Array.isArray(required) || (requirements += required.length) > 100_000) throw new TypeError('Read group requirements are unavailable or exceed their limit.');
        const references = Array.from({ length: required.length }, (_, index) => {
            try {
                return cloneReadAnalyticsRequirement(ownReadData(required, String(index)), budget) ?? {};
            } catch (error) { if (error instanceof RangeError) throw error; return {}; }
        });
        return { id: ownReadData(group, 'id'), label: ownReadData(group, 'label'), required: references } as unknown as ReadAnalyticsGroup;
    });
}
