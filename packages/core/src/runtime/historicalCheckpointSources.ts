import type { OwnedContentCatalog } from './ownedContent';
import type { OwnedVersion } from './ownedContent';

import { SchemaRegistry } from '../schemas';
import { jointRestoreParticipants } from './jointRestoreRegistry';
import { OwnedContentCatalog as Catalog } from './ownedContent';
import { stageOwnedContinuationBatch } from './ownedContinuation';
import { OwnedFlowState } from './ownedFlowState';

export type { HistoricalCheckpointSourcesInput, SharedHistoricalContinuation } from './ownedContinuation';

export type HistoricalCheckpointSources = Readonly<object>;
export type PreparedHistoricalSources = { current: () => boolean; handles: readonly OwnedVersion[]; state: OwnedFlowState };
type Record = { admit?: ReturnType<typeof stageOwnedContinuationBatch>; catalog?: OwnedContentCatalog; claimed: boolean; current: () => boolean; flow: object; requireExact: boolean; scene: object };
const records = new WeakMap<HistoricalCheckpointSources, Record>();
const buildHistoricalState = OwnedFlowState.historical.bind(OwnedFlowState);
const currentHistoricalHandle = Reflect.get(OwnedFlowState.prototype, 'currentCheckpoint');
const captureSources = Reflect.get(Catalog.prototype, 'captureRestoreSources');

export function claimHistoricalCheckpointSources(token: HistoricalCheckpointSources, scene: object, flow: object): void {
    const record = records.get(token);
    if (!record || record.claimed || record.scene !== scene || record.flow !== flow) throw new Error('Historical source capability is foreign or already attached.');
    record.claimed = true;
}

export function prepareHistoricalCheckpointSources(token: HistoricalCheckpointSources): PreparedHistoricalSources | undefined {
    const record = records.get(token);
    records.delete(token);
    if (!record?.claimed || !record.admit || !record.catalog || !record.current()) return;
    try {
        const admissions = record.admit(record.catalog, record.requireExact);
        const prepared = buildHistoricalState(record.catalog, admissions);
        const revision = SchemaRegistry.revision;
        return { ...prepared, current: () => record.current() && revision === SchemaRegistry.revision && prepared.handles.every(handle => currentHistoricalHandle.call(prepared.state, handle)) };
    } catch { return; }
}

export function stageHistoricalCheckpointSources(scene: object, flow: object, input: unknown, requireExact = false): HistoricalCheckpointSources {
    const adapters = jointRestoreParticipants(scene, flow);
    const flowGuard = adapters.flow.capture(), sceneGuard = adapters.scene.capture();
    const catalog = adapters.scene.catalog();
    const sources = catalog && captureSources.call(catalog);
    const current = () => adapters.scene.catalog() === catalog && !!sources?.current();
    let admit: ReturnType<typeof stageOwnedContinuationBatch> | undefined;
    try {
        admit = stageOwnedContinuationBatch(input);
        if (!catalog || !current()) throw new Error('Historical catalog is unavailable.');
        if (!sceneGuard.current() || !flowGuard.current() || !current()) admit = undefined;
    } catch { admit = undefined; }
    const token = Object.freeze({}); records.set(token, { admit, catalog, claimed: false, current, flow, requireExact, scene }); return token;
}
