import type { Engine, Serializable } from '@zeffuro/zerith-core';

import { captureNativeExecutionRunIdentity, captureNativeReproducerSave, registerEngineDisposal } from '@zeffuro/zerith-core';

import type { NarrativeTraceEntry } from './narrativeDebugSession';

import { useProjectStore } from '../store/storeBootstrap';
import { useEditorStore } from '../store/useEditorStore';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { usePlaytestStore } from '../store/usePlaytestStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { canonicalPathForComparison } from '../utils/pathComparison';
import { getAuthorTestSession } from './authorTestSession';
import { debugExecutionEpoch } from './debugExecutionScope';
import { captureDebugGraph } from './debugSourceBindingGuards';
import { captureDebugSourceBindings } from './debugSourceBindings';
import { cloneNarrativeData, narrativeDataSignature } from './narrativeDebugModel';
import { capturePreviewLocalization } from './previewLocalization';
import { getPreviewSourceGate, subscribePreviewSourceGate } from './previewSourceGate';
import { captureReadFields } from './readAnalyticsOwnership';
import { isTauriRuntime } from './runtime/runtimeEnvironment';
import { sceneDocumentKey } from './sceneDocuments/reader';

export const NARRATIVE_REPRODUCER_LIMIT = 8 * 1024 * 1024;
const marker = 'zerith.narrativeReproducer';
const maxEvidenceBytes = 1024 * 1024;
const encoder = new TextEncoder();
const outdated = 'Preview changed. Try again in the matching project and scene.';
const cleanPreview = 'A live preview with saved, validated project source is required.';
const exactShape = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));

type Evidence = { actions: readonly unknown[]; trace: readonly unknown[] };
type Operation = { abort: AbortController; releases: (() => void)[] };
type Proof = { environment: string; source: string };

export function createNarrativeReproducerSession(engine: Engine) {
    let active: Operation | undefined;
    let closed = false;
    const release = (operation: Operation) => {
        operation.abort.abort();
        for (const unsubscribe of operation.releases.splice(0)) unsubscribe();
    };
    const cancel = () => {
        const previous = active;
        active = undefined;
        if (previous) release(previous);
    };
    const begin = () => {
        cancel();
        if (closed) throw new Error(outdated);
        const operation: Operation = { abort: new AbortController(), releases: [] };
        active = operation;
        return operation;
    };
    const owns = (operation: Operation) => !closed && active === operation && !operation.abort.signal.aborted;
    const finish = (operation: Operation) => { if (active === operation) active = undefined; release(operation); };

    return {
        cancel,
        copy: async (trace: readonly NarrativeTraceEntry[], write: (text: string) => Promise<void>) => {
            const operation = begin();
            try {
                const witness = bindReproducerPreview(engine, operation, () => owns(operation));
                const presentation = engine.flow.currentPresentationContext;
                const current = () => witness.current() && witness.sameRun() && engine.flow.currentPresentationContext === presentation;
                const save = captureNativeReproducerSave(engine, current);
                const evidence = captureEvidence(engine, trace);
                const proof = await witness.proof();
                requireCurrent(current);
                const text = JSON.stringify(cloneNarrativeData({ evidence, proof, save, type: marker, version: 1 }, 300_000, true));
                checkTextSize(text, NARRATIVE_REPRODUCER_LIMIT);
                requireCurrent(current);
                await write(text);
                requireCurrent(witness.current);
            } finally { finish(operation); }
        },
        dispose: () => { closed = true; cancel(); },
        restore: async (text: string) => {
            const operation = begin();
            try {
                const { proof: expected, save } = parseNarrativeReproducer(text);
                const witness = bindReproducerPreview(engine, operation, () => owns(operation));
                const proof = await witness.proof();
                requireCurrent(() => witness.current() && witness.sameRun());
                if (proof.source !== expected.source) throw new Error('Preview snapshot project source or preview scene does not match.');
                if (proof.environment !== expected.environment) throw new Error('Preview snapshot locale or preview environment does not match.');
                await engine.restoreReproducerSave(save, { owns: witness.current, signal: operation.abort.signal });
                requireCurrent(witness.current);
                useEditorStore.getState().setPlaybackPaused(engine.flow.isPaused);
            } finally { finish(operation); }
        },
    };
}

export function parseNarrativeReproducer(text: string): { proof: Proof; save: Record<string, unknown> } {
    checkTextSize(text, NARRATIVE_REPRODUCER_LIMIT);
    let parsed: unknown;
    try { parsed = JSON.parse(text); }
    catch { throw new Error('Paste valid preview snapshot JSON.'); }
    const data = cloneNarrativeData(parsed, 300_000);
    if (!record(data) || !exactShape(data, ['evidence', 'proof', 'save', 'type', 'version']) || data.type !== marker || data.version !== 1
        || !record(data.proof) || !exactShape(data.proof, ['environment', 'source']) || !digest(data.proof.environment) || !digest(data.proof.source)
        || !record(data.save) || data.save.saveSchemaVersion !== 3 || !record(data.evidence)
        || !exactShape(data.evidence, ['actions', 'trace']) || !evidenceRows(data.evidence.actions, 128) || !evidenceRows(data.evidence.trace, 120)) {
        throw new Error('This data is not a supported preview snapshot.');
    }
    checkTextSize(JSON.stringify(data.evidence), maxEvidenceBytes, 'Preview snapshot evidence');
    return { proof: { environment: data.proof.environment, source: data.proof.source }, save: data.save };
}

function bindReproducerPreview(engine: Engine, operation: Operation, owns: () => boolean) {
    const gate = getPreviewSourceGate();
    const editor = useEditorStore.getState(), playtest = usePlaytestStore.getState(), project = useProjectStore.getState();
    const bridge = useEngineBridgeStore.getState(), workbench = useWorkbenchStore.getState();
    if (gate.blocked || bridge.engine !== engine || !project.projectPath || project.dirtyFiles.size > 0 || playtest.request
        || workbench.tabs.some(tab => tab.dirty || tab.jsonEditorDraft)) throw new Error(cleanPreview);
    const projectFields = captureReadFields(project, ['characters', 'dirtyFiles', 'items', 'locales', 'localePaths', 'manifest', 'sceneNamespaces']);
    const editorFields = captureReadFields(editor, ['pauseTrigger', 'playTrigger', 'previewLocale', 'resumeTrigger', 'stepTrigger', 'stopTrigger']);
    const workbenchFields = captureReadFields(workbench, ['tabs']);
    const playtestFields = captureReadFields(playtest, ['request']);
    const bridgeFields = captureReadFields(bridge, ['engine', 'previewSourceFile']);
    const nativeRun = captureNativeExecutionRunIdentity(engine.flow), scope = debugExecutionEpoch(engine);
    const observable = () => owns() && getPreviewSourceGate().epoch === gate.epoch && !getPreviewSourceGate().blocked && project.dirtyFiles.size === 0 && projectFields(useProjectStore.getState())
        && editorFields(useEditorStore.getState()) && workbenchFields(useWorkbenchStore.getState()) && playtestFields(usePlaytestStore.getState())
        && bridgeFields(useEngineBridgeStore.getState()) && debugExecutionEpoch(engine) === scope;
    const abort = () => operation.abort.abort();
    function subscribe<T>(store: { subscribe(listener: (next: T, previous: T) => void): () => void }, fields: (state: T) => boolean): () => void {
        return store.subscribe((next, previous) => { if (!fields(next) || !fields(previous)) abort(); });
    }
    engine.events.on('state:persistent_changed', abort);
    operation.releases.push(() => engine.events.off('state:persistent_changed', abort), subscribePreviewSourceGate(abort), registerEngineDisposal(engine, abort),
        subscribe(useProjectStore, projectFields), subscribe(useEditorStore, editorFields), subscribe(useWorkbenchStore, workbenchFields),
        subscribe(usePlaytestStore, playtestFields), subscribe(useEngineBridgeStore, bridgeFields));
    const batch = captureDebugSourceBindings(engine, observable);
    operation.releases.push(batch.dispose);
    const localization = capturePreviewLocalization(engine);
    if (!batch.units || !batch.verify() || !localization) throw new Error(cleanPreview);
    const persistent = engine.stateManager.persistentState;
    const persistentCurrent = captureDebugGraph(persistent);
    const projectDataCurrent = captureDebugGraph({ characters: project.characters, items: project.items, locales: project.locales, sceneNamespaces: project.sceneNamespaces });
    const itemDefinitions = Object.getOwnPropertyDescriptor(engine.items, 'definitions')?.value as unknown;
    if (!(itemDefinitions instanceof Map)) throw new Error(cleanPreview);
    const nativeItems = [...Map.prototype.entries.call(itemDefinitions)] as [string, unknown][];
    const itemDataCurrent = captureDebugGraph(nativeItems);
    const itemsCurrent = () => Object.getOwnPropertyDescriptor(engine.items, 'definitions')?.value === itemDefinitions
        && itemDefinitions.size === nativeItems.length && nativeItems.every(([key, item]) => Map.prototype.get.call(itemDefinitions, key) === item) && itemDataCurrent();
    const current = () => {
        try {
            if (observable() && batch.verify() && localization.current() && engine.stateManager.persistentState === persistent && persistentCurrent()
                && itemsCurrent() && projectDataCurrent() && observable() && batch.current()) return true;
        } catch { /* Expired or malformed preview owners fail closed. */ }
        abort();
        return false;
    };
    const units = batch.units.map(({ backing, native, signature, source }) => {
        const file = relativeProjectFile(project.projectPath!, backing.file);
        if (!file) throw new Error('Preview snapshot source must be inside the open project.');
        const text = backing.format === 'zerith' ? project.sceneDocuments[sceneDocumentKey(backing.file)]?.text : undefined;
        return { container: backing.container, file, native, prefix: backing.prefix, signature, source, text };
    }).toSorted((left, right) => compare(left.native.kind, right.native.kind) || compare(left.native.name, right.native.name));
    const nativeManifest = engine.manifest;
    const { characters, ...manifest } = project.manifest!;
    const { characters: installedCharacters, ...installedManifest } = nativeManifest;
    const expectedItems = Object.entries(project.items).map(([id, item]) => {
        const definition = { ...item, type: item.type === 'profile' ? 'profile' : 'evidence' };
        return [id, { ...definition, id }];
    });
    if (narrativeDataSignature(manifest, 200_000) !== narrativeDataSignature(installedManifest, 200_000)
        || narrativeDataSignature(project.characters, 200_000) !== narrativeDataSignature(installedCharacters, 200_000)
        || narrativeDataSignature(expectedItems, 200_000) !== narrativeDataSignature(nativeItems, 200_000)) throw new Error('Preview project definitions are stale. Reopen or restart the preview.');
    const config = Object.fromEntries(Object.entries(engine.config).filter(([key]) => key !== 'onSceneNavigation' && key !== 'storage'));
    const source = narrativeDataSignature({ characters, manifest, resolvedCharacters: project.characters, units }, 200_000);
    const environment = narrativeDataSignature({ config, items: nativeItems, nativePreview: isTauriRuntime(), persistent }, 200_000);
    const proof = () => Promise.all([sha256(source), sha256(`${environment.length}:${environment}${localization.signature}`)])
        .then(([source, environment]) => ({ environment, source }));
    return { current, proof, sameRun: () => nativeRun?.() === true };
}

function captureEvidence(engine: Engine, trace: readonly NarrativeTraceEntry[]): Evidence {
    const actions = getAuthorTestSession(engine).getSnapshot().actions.map(action => {
        const { source: { backing }, ...details } = action;
        return { ...details, ...(backing && { source: { container: backing.container, format: backing.format, prefix: backing.prefix, unit: backing.unit } }) };
    });
    const redact = (item: Serializable): Serializable => {
        if (typeof item === 'string' && /^(?:[a-z]:[\\/]|file:|[\\/])/iu.test(item)) return '[local path]';
        if (Array.isArray(item)) return item.map(value => redact(value));
        if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([key, value]) => [key, redact(value)]));
        return item;
    };
    const evidence = { actions: redact(cloneNarrativeData(actions, 100_000, true)) as Serializable[], trace: redact(cloneNarrativeData(trace.slice(-120), 100_000, true)) as Serializable[] };
    checkTextSize(JSON.stringify(evidence), maxEvidenceBytes, 'Preview snapshot evidence');
    return evidence;
}

function checkTextSize(text: string, limit: number, subject = 'Preview snapshot'): void {
    if (text.length > limit || encoder.encode(text).length > limit) throw new Error(`${subject} exceeds its size limit.`);
}

function compare(left: string, right: string): number { return left < right ? -1 : (left > right ? 1 : 0); }
function digest(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value); }
function evidenceRows(value: unknown, maximum: number): boolean { return Array.isArray(value) && value.length <= maximum && value.every(record); }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function relativeProjectFile(root: string, path: string): string | undefined {
    const base = canonicalPathForComparison(root, false).replace(/\/$/u, '');
    const file = canonicalPathForComparison(path, false);
    if (file.startsWith(`${base}/`)) return file.slice(base.length + 1);
    if (isTauriRuntime() && /^(?:[a-z]:\/|\/\/)/iu.test(root.replaceAll('\\', '/'))
        && file.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return file.slice(base.length + 1);
}
function requireCurrent(current: () => boolean): void { if (!current()) throw new Error(outdated); }
async function sha256(text: string): Promise<string> {
    checkTextSize(text, 32 * 1024 * 1024, 'Preview proof');
    if (!globalThis.crypto?.subtle) throw new Error('This preview cannot verify a snapshot.');
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(text));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
