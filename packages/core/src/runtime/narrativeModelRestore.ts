import type { FlowContinuation } from '../managers/flowContinuation';
import type { PreparedJointModelRestore } from './jointModelRestore';
import type { NarrativeManagers } from './narrativeRestoreRegistry';

import { isPreparedStoryAudioCurrent } from '../managers/audio/StoryAudioCheckpoint';
import { normalizeHistoryEntry } from '../managers/HistoryManager';
import { captureBuiltinCheckpointSupport } from './builtinCheckpointSupport';
import { captureEngineRestoreOwner } from './engineRestoreOwnership';
import { attachJointNarrativeRestore, prepareJointCheckpointRestore, prepareJointModelRestore } from './jointModelRestore';
import { jointRestoreParticipants } from './jointRestoreRegistry';
import { snapshotNarrativePayload } from './narrativeCheckpointPayload';
import { ownNarrativeValue, PRIMARY_NARRATIVE_LIMITS, setNarrativeValue, snapshotNarrativeData } from './narrativeRestoreData';
import { capturedNarrativeParticipantsCurrent, captureNarrativeParticipants, prepareNarrativeLegacyInventory, prepareNarrativeParticipants } from './narrativeRestoreRegistry';

export async function prepareNarrativeCheckpointRestore(managers: NarrativeManagers, source: object, input: unknown, engine?: object, preparedAudio?: object): Promise<PreparedJointModelRestore> {
    const owner = engine ? captureEngineRestoreOwner(engine) : undefined;
    const expectedAudio = preparedAudio && engine ? ownNarrativeValue(engine, 'audio') : undefined;
    if (preparedAudio && engine && (!expectedAudio || typeof expectedAudio !== 'object')) throw new Error('Engine audio ownership is invalid.');
    if (preparedAudio && !isPreparedStoryAudioCurrent(preparedAudio, expectedAudio as object | undefined)) throw new Error('Prepared story audio is foreign or expired.');
    const scope = checkedManagers(managers, engine);
    const runtime = jointRestoreParticipants(scope.scene, scope.flow);
    const currentFlow = runtime.flow.capture(), currentScene = runtime.scene.capture();
    const group = captureNarrativeParticipants(scope, owner, preparedAudio, expectedAudio as object | undefined, engine ? captureBuiltinCheckpointSupport(scope.flow) : undefined);
    const payload = snapshotNarrativePayload(input);
    const cap = prepareNarrativeParticipants(group, payload, []);
    if (!currentScene.current() || !currentFlow.current() || !capturedNarrativeParticipantsCurrent(group)) throw new Error('Narrative checkpoint owner changed during preparation.');
    const plan = await prepareJointCheckpointRestore(scope.scene, scope.flow, source);
    if (!currentScene.current() || !currentFlow.current() || !capturedNarrativeParticipantsCurrent(group)) throw new Error('Narrative checkpoint owner changed during preload.');
    attachJointNarrativeRestore(plan, cap);
    return plan;
}

export async function prepareNarrativeSaveRestore(managers: NarrativeManagers, target: string, index: number, continuation: FlowContinuation | undefined, input: unknown, engine?: object, preparedAudio?: object, preparedModel?: PreparedJointModelRestore): Promise<PreparedJointModelRestore> {
    const owner = engine ? captureEngineRestoreOwner(engine) : undefined;
    const expectedAudio = preparedAudio && engine ? ownNarrativeValue(engine, 'audio') : undefined;
    if (preparedAudio && engine && (!expectedAudio || typeof expectedAudio !== 'object')) throw new Error('Engine audio ownership is invalid.');
    if (preparedAudio && !isPreparedStoryAudioCurrent(preparedAudio, expectedAudio as object | undefined)) throw new Error('Prepared story audio is foreign or expired.');
    const scope = checkedManagers(managers, engine);
    const runtime = jointRestoreParticipants(scope.scene, scope.flow);
    const currentFlow = runtime.flow.capture(), currentScene = runtime.scene.capture();
    const group = captureNarrativeParticipants(scope, owner, preparedAudio, expectedAudio as object | undefined, preparedAudio && engine ? captureBuiltinCheckpointSupport(scope.flow) : undefined);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Narrative save payload is invalid.');
    const explicitItems = Object.hasOwn(input, 'items');
    if (!explicitItems && 'items' in input) throw new TypeError('Narrative inventory must be an own property.');
    const copy = snapshotNarrativeData(input) as Record<string, unknown>;
    let system = ownNarrativeValue(copy, 'system');
    if (system === undefined || system === null) system = {};
    if (!system || typeof system !== 'object' || Array.isArray(system)) throw new TypeError('Narrative system state is invalid.');
    const systemData = system as Record<string, unknown>;
    for (const key of ['items', 'sprites', 'weather']) if (ownNarrativeValue(systemData, key) === undefined || ownNarrativeValue(systemData, key) === null) setNarrativeValue(systemData, key, key === 'items' ? [] : {});
    const history = ownNarrativeValue(copy, 'history') ?? ownNarrativeValue(systemData, 'history') ?? [];
    if (!Array.isArray(history)) throw new TypeError('Narrative history is invalid.');
    const limit = group.history.limit();
    const normalized = history.map(entry => normalizeHistoryEntry(entry)).filter(entry => entry !== undefined);
    const entries = limit === 0 ? [] : normalized.slice(-limit);
    let diagnostics: string[] = [], legacyProof: object | undefined;
    if (!explicitItems) {
        const ids = ownNarrativeValue(systemData, 'items');
        if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new TypeError('Legacy inventory identities are invalid.');
        const legacy = prepareNarrativeLegacyInventory(group, ids as string[]);
        setNarrativeValue(copy, 'items', legacy.items); diagnostics = legacy.diagnostics; legacyProof = legacy.proof;
    }
    setNarrativeValue(copy, 'history', entries); setNarrativeValue(copy, 'system', systemData);
    const payload = snapshotNarrativePayload(copy, PRIMARY_NARRATIVE_LIMITS, Math.max(200, limit));
    const cap = prepareNarrativeParticipants(group, payload, diagnostics, legacyProof);
    if (!currentScene.current() || !currentFlow.current() || !capturedNarrativeParticipantsCurrent(group)) throw new Error('Narrative save owner changed during normalization.');
    const plan = preparedModel ?? await prepareJointModelRestore(scope.scene, scope.flow, target, index, continuation);
    if (!currentScene.current() || !currentFlow.current() || !capturedNarrativeParticipantsCurrent(group)) throw new Error('Narrative save owner changed during preload.');
    attachJointNarrativeRestore(plan, cap);
    return plan;
}

function checkedManagers(input: NarrativeManagers, engine?: object): NarrativeManagers {
    const values: Record<string, object> = {};
    const rootKeys = { flow: 'flow', history: 'history', items: 'items', scene: 'scenes', state: 'stateManager' };
    for (const [key, field] of Object.entries(rootKeys)) {
        const value = ownNarrativeValue(input, key);
        if (!value || typeof value !== 'object' || (engine && ownNarrativeValue(engine, field) !== value)) throw new Error('Narrative manager ownership is invalid.');
        setNarrativeValue(values, key, value);
    }
    return values as NarrativeManagers;
}
