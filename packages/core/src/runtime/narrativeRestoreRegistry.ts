import type { EvidenceItem } from '../managers/EvidenceManager';
import type { HistoryEntry } from '../managers/HistoryManager';
import type { Serializable, SystemState } from '../types';
import type { JointModelGuard } from './jointRestoreRegistry';
import type { NarrativeCheckpointPayload } from './narrativeCheckpointPayload';

import { isPreparedStoryAudioCurrent } from '../managers/audio/StoryAudioCheckpoint';
import { captureBuiltinCheckpointSupport, isBuiltinCheckpointSupportCurrent } from './builtinCheckpointSupport';
import { captureEngineRestoreOwner, isEngineRestoreOwnerCurrent, retireEngineRestorePresentations } from './engineRestoreOwnership';
import { snapshotNarrativePayload } from './narrativeCheckpointPayload';
import { PRIMARY_NARRATIVE_LIMITS } from './narrativeRestoreData';
import { snapshotNarrativeData } from './narrativeRestoreData';

export type NarrativeHistoryAdapter = { adopt: (entries: HistoryEntry[]) => void; capture: () => JointModelGuard; limit: () => number; read: () => HistoryEntry[]; stage: (entries: HistoryEntry[]) => HistoryEntry[] };
export type NarrativeItemAdapter = {
    adopt: (items: Map<string, EvidenceItem>) => void;
    capture: () => JointModelGuard;
    legacy: (ids: readonly string[]) => { current: () => boolean; diagnostics: string[]; items: EvidenceItem[] };
    membership: (ids: readonly string[]) => boolean;
    read: () => EvidenceItem[];
    stage: (items: EvidenceItem[]) => Map<string, EvidenceItem>;
};
export type NarrativeManagers = { flow: object; history: object; items: object; scene: object; state: object };
export type NarrativeStateAdapter = { adopt: (stage: NarrativeStateStage) => void; capture: (includeSystem?: boolean) => JointModelGuard; read: () => NarrativeStateStage };
export type NarrativeStateStage = { state: Record<string, Serializable>; system: SystemState };

type Group = {
    engine?: object;
    expectedAudio?: object;
    guards: readonly JointModelGuard[];
    history: NarrativeHistoryAdapter;
    items: NarrativeItemAdapter;
    managers: NarrativeManagers;
    preparedAudio?: object;
    state: NarrativeStateAdapter;
    support?: object;
};
type Prepared = Group & {
    diagnostics: readonly string[];
    historyStage: HistoryEntry[];
    ids: readonly string[];
    itemStage: Map<string, EvidenceItem>;
    legacyCurrent: () => boolean;
    stateStage: NarrativeStateStage;
};
const states = new WeakMap<object, NarrativeStateAdapter>();
const histories = new WeakMap<object, NarrativeHistoryAdapter>();
const items = new WeakMap<object, NarrativeItemAdapter>();
const evidence = new WeakSet<object>();
const groups = new WeakMap<object, Prepared>();
const captured = new WeakSet<Group>();
const legacyProofs = new WeakMap<object, { current: () => boolean; group: Group }>();

export function adoptNarrativeParticipants(token: object): void {
    const group = groups.get(token)!;
    group.state.adopt(group.stateStage); group.items.adopt(group.itemStage); group.history.adopt(group.historyStage);
}

export function capturedNarrativeParticipantsCurrent(group: Group): boolean { return group.guards.every(guard => guard.current()) && (!group.preparedAudio || isPreparedStoryAudioCurrent(group.preparedAudio, group.expectedAudio)) && (!group.support || isBuiltinCheckpointSupportCurrent(group.support)) && (!group.engine || isEngineRestoreOwnerCurrent(group.engine)); }

export function captureNarrativeParticipants(managers: NarrativeManagers, engine?: object, preparedAudio?: object, expectedAudio?: object, support?: object): Group {
    const adapters = narrativeAdapters(managers);
    const guards = Object.freeze([adapters.state.capture(), adapters.items.capture(), adapters.history.capture()].map(guard => Object.freeze(guard)));
    const group = Object.freeze({ ...(engine ? { engine } : {}), ...(preparedAudio ? { preparedAudio } : {}), ...(expectedAudio ? { expectedAudio } : {}), ...(support ? { support } : {}), ...adapters, guards, managers: Object.freeze({ ...managers }) });
    captured.add(group); return group;
}

export function captureNarrativePlaythrough(managers: NarrativeManagers): () => boolean {
    const { history, items, state } = narrativeAdapters(managers);
    const guards = [state.capture(false), items.capture(), history.capture()];
    return () => guards.every(guard => guard.current());
}

export function captureNarrativeSnapshot(managers: NarrativeManagers, engine: object, primary = false) {
    const owner = captureEngineRestoreOwner(engine);
    const group = captureNarrativeParticipants(managers, owner, undefined, undefined, captureBuiltinCheckpointSupport(managers.flow));
    const payload = snapshotNarrativePayload({ ...group.state.read(), history: group.history.read(), items: group.items.read(), version: 1 }, primary ? PRIMARY_NARRATIVE_LIMITS : {}, primary ? Math.max(200, group.history.limit()) : 200);
    const current = () => capturedNarrativeParticipantsCurrent(group);
    if (!current()) throw new Error('Narrative capture owner changed.');
    return { current, payload };
}

export function markNarrativeEvidence(owner: object): void { if (!items.has(owner)) throw new Error('Item participant is missing.'); evidence.add(owner); }

export function narrativeParticipantDiagnostics(token: object): readonly string[] { const group = groups.get(token); if (!group) throw new Error('Narrative restore capability is foreign.'); return group.diagnostics; }

export function narrativeParticipantsAudioCurrent(token: object): boolean { const group = groups.get(token); return !!group && (!group.preparedAudio || isPreparedStoryAudioCurrent(group.preparedAudio, group.expectedAudio)); }

export function narrativeParticipantsCurrent(token: object, identity = false): boolean {
    const group = groups.get(token);
    return !!group && group.guards.every(guard => identity ? guard.identity() : guard.current()) && (identity || group.legacyCurrent()) && group.items.membership(group.ids);
}

export function narrativeParticipantsMatch(token: object, scene: object, flow: object): boolean { const group = groups.get(token); return !!group && group.managers.scene === scene && group.managers.flow === flow; }
export function narrativeParticipantsOwnerCurrent(token: object): boolean { const group = groups.get(token); return !!group && (!group.support || isBuiltinCheckpointSupportCurrent(group.support)) && (!group.engine || isEngineRestoreOwnerCurrent(group.engine)); }
export function narrativeParticipantsRetire(token: object): void { const group = groups.get(token)!; if (group.engine) retireEngineRestorePresentations(group.engine); }
export function prepareNarrativeLegacyInventory(group: Group, ids: readonly string[]): { diagnostics: string[]; items: EvidenceItem[]; proof: object } {
    if (!captured.has(group)) throw new Error('Narrative participant group is foreign.');
    const data = group.items.legacy(ids);
    const proof = Object.freeze({}); legacyProofs.set(proof, { current: data.current, group });
    return { diagnostics: data.diagnostics, items: data.items, proof };
}

export function prepareNarrativeParticipants(group: Group, payload: NarrativeCheckpointPayload, diagnostics: readonly string[], legacyProof?: object): object {
    if (!captured.has(group)) throw new Error('Narrative participant group is foreign.');
    const proof = legacyProof && legacyProofs.get(legacyProof);
    if (legacyProof && (!proof || proof.group !== group)) throw new Error('Legacy inventory proof is foreign.');
    const legacyCurrent = proof ? proof.current : () => true;
    payload = snapshotNarrativePayload(payload, PRIMARY_NARRATIVE_LIMITS, Math.max(200, group.history.limit()));
    const historyStage = group.history.stage(payload.history);
    const ids = payload.items.map(item => item.id);
    const itemStage = group.items.stage(payload.items);
    const stateStage = snapshotNarrativeData({ state: payload.state, system: { ...payload.system, history: historyStage, items: ids } });
    const token = Object.freeze({}); groups.set(token, { ...group, diagnostics: Object.freeze([...diagnostics]), historyStage, ids: Object.freeze(ids), itemStage, legacyCurrent, stateStage }); return token;
}
export function registerNarrativeHistory(owner: object, adapter: NarrativeHistoryAdapter): void { if (histories.has(owner)) throw new Error('History participant exists.'); histories.set(owner, Object.freeze(adapter)); }

export function registerNarrativeItems(owner: object, adapter: NarrativeItemAdapter): void { if (items.has(owner)) throw new Error('Item participant exists.'); items.set(owner, Object.freeze(adapter)); }

export function registerNarrativeState(owner: object, adapter: NarrativeStateAdapter): void { if (states.has(owner)) throw new Error('State participant exists.'); states.set(owner, Object.freeze(adapter)); }

function narrativeAdapters(managers: NarrativeManagers) {
    const history = histories.get(managers.history), inventory = items.get(managers.items), state = states.get(managers.state);
    if (!state || !history || !inventory || !evidence.has(managers.items)) throw new Error('These managers do not support owned narrative restoration.');
    return { history, items: inventory, state };
}
