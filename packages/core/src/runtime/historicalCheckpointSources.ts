import type { FlowContinuation } from '../managers/flowContinuation';
import type { OwnedContentCatalog } from './ownedContent';
import type { OwnedVersion } from './ownedContent';
import type { OwnedContinuation } from './ownedContinuation';
import type { ProvenancePacket } from './provenancePacket';

import { SchemaRegistry } from '../schemas';
import { snapshotBoundedJsonData } from '../utils/boundedJsonData';
import { jointRestoreParticipants } from './jointRestoreRegistry';
import { OwnedContentCatalog as Catalog, freezeOwned } from './ownedContent';
import { admitOwnedContinuationBatch } from './ownedContinuation';
import { OwnedFlowState } from './ownedFlowState';

export type HistoricalCheckpointSources = Readonly<object>;
export type HistoricalCheckpointSourcesInput = {
    frames: { continuation: SharedHistoricalContinuation; source: number }[];
    sources: { runtimeScript: FlowContinuation['runtimeScript']; scene: string; sourceFingerprint: string }[];
    units: ProvenancePacket['units'];
};
export type PreparedHistoricalSources = { current: () => boolean; handles: readonly OwnedVersion[]; state: OwnedFlowState };
export type SharedHistoricalContinuation = {
    provenance?: { units: number[] } & Omit<ProvenancePacket, 'units'>;
} & Omit<FlowContinuation, 'provenance' | 'runtimeScript' | 'sourceFingerprint'>;
type Record = { catalog?: OwnedContentCatalog; claimed: boolean; current: () => boolean; flow: object; input?: HistoricalCheckpointSourcesInput; scene: object };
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
    if (!record?.claimed || !record.input || !record.catalog || !record.current()) return;
    try {
        const admissions = admitSources(record.catalog, record.input);
        const prepared = buildHistoricalState(record.catalog, admissions);
        const revision = SchemaRegistry.revision;
        return { ...prepared, current: () => record.current() && revision === SchemaRegistry.revision && prepared.handles.every(handle => currentHistoricalHandle.call(prepared.state, handle)) };
    } catch { return; }
}

export function stageHistoricalCheckpointSources(scene: object, flow: object, input: unknown): HistoricalCheckpointSources {
    const adapters = jointRestoreParticipants(scene, flow);
    const flowGuard = adapters.flow.capture(), sceneGuard = adapters.scene.capture();
    const catalog = adapters.scene.catalog();
    const sources = catalog && captureSources.call(catalog);
    const current = () => adapters.scene.catalog() === catalog && !!sources?.current();
    let detached: HistoricalCheckpointSourcesInput | undefined;
    try {
        detached = checkedInput(input);
        if (!catalog || !current()) throw new Error('Historical catalog is unavailable.');
        if (!sceneGuard.current() || !flowGuard.current() || !current()) detached = undefined;
    } catch { detached = undefined; }
    const token = Object.freeze({}); records.set(token, { catalog, claimed: false, current, flow, input: detached, scene }); return token;
}

function admitSources(catalog: OwnedContentCatalog, input: HistoricalCheckpointSourcesInput): OwnedContinuation[] {
    return admitOwnedContinuationBatch(catalog, input.frames.map(frame => {
        const packet = frame.continuation.provenance, source = input.sources[frame.source];
        const continuation = freezeOwned({ ...frame.continuation, runtimeScript: source.runtimeScript, sourceFingerprint: source.sourceFingerprint,
            ...(packet ? { provenance: { ...packet, units: packet.units.map(index => input.units[index]) } } : {}) } as FlowContinuation);
        return { continuation, scene: source.scene, source };
    }));
}

function checkedInput(input: unknown): HistoricalCheckpointSourcesInput {
    const value = snapshotBoundedJsonData(input, { bytes: 8 * 1024 * 1024, depth: 68, nodes: 1_000_000, omitUndefined: true }).data;
    if (!object(value) || !keys(value, ['frames', 'sources', 'units']) || !Array.isArray(value.frames) || !Array.isArray(value.sources) || !Array.isArray(value.units)
        || value.frames.length > 16 || value.sources.length > 16 || value.units.length > 512) throw new Error('Historical source pool is invalid.');
    for (const source of value.sources) if (!object(source) || !keys(source, ['runtimeScript', 'scene', 'sourceFingerprint']) || typeof source.scene !== 'string'
        || source.scene.length === 0 || source.scene.length > 4096 || !Array.isArray(source.runtimeScript) || typeof source.sourceFingerprint !== 'string') throw new Error('Historical source descriptor is invalid.');
    const unitCount = value.units.length;
    for (const frame of value.frames) {
        if (!object(frame) || !keys(frame, ['continuation', 'source']) || !Number.isSafeInteger(frame.source) || Number(frame.source) < 0 || Number(frame.source) >= value.sources.length
            || !object(frame.continuation) || !keys(frame.continuation, ['injectedCommands', 'nextIndex', 'provenance', 'replay'])) throw new Error('Historical frame is invalid.');
        const packet = frame.continuation.provenance;
        if (packet !== undefined && (!object(packet) || !Array.isArray(packet.units) || packet.units.some(index => !Number.isSafeInteger(index) || Number(index) < 0 || Number(index) >= unitCount))) throw new Error('Historical provenance pool reference is invalid.');
    }
    return freezeOwned(value as unknown as HistoricalCheckpointSourcesInput);
}

function keys(value: object, allowed: readonly string[]): boolean { return Object.keys(value).every(key => allowed.includes(key)); }
function object(value: unknown): value is { [key: string]: unknown } { return value !== null && typeof value === 'object' && !Array.isArray(value); }
