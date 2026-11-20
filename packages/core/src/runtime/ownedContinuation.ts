import type { FlowContinuation, PresentationReplay } from '../managers/flowContinuation';
import type { AuthoredAddress, CommandProvenance, RuntimeEntry } from '../types';
import type { OwnedResource, OwnedVersion } from './ownedContent';
import type { ProvenancePacket, ProvenanceUnit } from './provenancePacket';

import { canonicalContinuationJson, isBoundedContinuationJson, isCursor, parseFlowContinuation } from '../managers/flowContinuation';
import { SchemaRegistry } from '../schemas';
import { deepClone } from '../utils/deepClone';
import { validateCommandBudgets } from './commandBudgets';
import { snapshotProvenance, unknownProvenance } from './commandProvenance';
import { sameContinuationJson } from './continuationContent';
import { freezeOwned, OwnedContentCatalog, validateOwnedCommandSchemas } from './ownedContent';
import { ownedEntryRecord, rootOwnedEntry, verifiedOwnedEntry } from './ownedEntry';
import { OwnedCommandQueue, ownedQueueEntries } from './ownedQueue';
import { readOwnedScene } from './ownedSceneLayout';
import { parseProvenancePacket } from './provenancePacket';
import { validateParsedProvenancePacket, validateProvenancePacket } from './provenanceValidation';

export type NativeOwnedCheckpoint = { admit: (occurrence: number) => OwnedContinuation; current: () => boolean; index: number; scene: string };
export type OwnedContinuation = Readonly<object>;
export type OwnedContinuationRecord = {
    catalog: OwnedContentCatalog;
    cursor: number;
    layout: RuntimeEntry[];
    layoutDependencies: OwnedVersion[];
    layoutEntries: readonly import('./ownedQueue').OwnedQueueEntry[];
    layoutResource: OwnedResource;
    occurrence: number;
    origins: ProvenancePacket['runtime'];
    profile: { commands: number; work: number };
    queue: OwnedCommandQueue;
    queueResources: readonly OwnedVersion[];
    replay?: PresentationReplay;
    replayDependencies: OwnedVersion[];
    replayEntry?: import('./ownedQueue').OwnedQueueEntry;
    replayOrigin?: CommandProvenance;
    replayResource?: OwnedResource;
    scene: string;
};
export type OwnedContinuationSnapshot = { queueOwner: OwnedVersion } & Omit<OwnedContinuationRecord, 'queue' | 'queueResources'>;
const deleteWeakMap = Reflect.get(WeakMap.prototype, 'delete');
const nativeSeeds = new WeakMap<OwnedVersion, { cursor: OwnedVersion; scope: OwnedVersion; state: OwnedContinuationSnapshot }>();
const admissions = new WeakMap<OwnedContinuation, OwnedContinuationRecord>();

export function admitLiveOwnedContinuation(sceneSnapshot: OwnedVersion, queue: OwnedCommandQueue, presentation: import('./ownedQueue').OwnedQueueEntry, occurrence: number): OwnedContinuation {
    const scene = readOwnedScene(sceneSnapshot);
    const catalog = scene.layout.catalog;
    const entry = ownedEntryRecord(presentation, catalog);
    if (queue.catalog !== catalog || !Number.isSafeInteger(occurrence) || occurrence < 0
        || !['choice', 'dialogue'].includes(presentation.command.type)) throw new Error('Owned live continuation capabilities are incompatible.');
    const replay: PresentationReplay = Object.freeze({ command: presentation.command, kind: presentation.command.type as 'choice' | 'dialogue' });
    const record: OwnedContinuationRecord = { catalog, cursor: scene.index, layout: scene.layout.runtime, layoutDependencies: [...scene.layout.dependencies], layoutEntries: scene.layout.entries, layoutResource: scene.layout.resource,
        occurrence, origins: scene.layout.origins, profile: scene.layout.profile, queue, queueResources: Object.freeze(queue.resources().map(value => value.token)), replay,
        replayDependencies: [...presentation.dependencies], replayEntry: presentation, replayOrigin: presentation.provenance, replayResource: entry.resource, scene: scene.layout.scene };
    Object.freeze(record.layoutDependencies); Object.freeze(record.replayDependencies); Object.freeze(record);
    const token = Object.freeze({}); admissions.set(token, record); return token;
}

export function admitOwnedContinuation(catalog: OwnedContentCatalog, scene: string, input: FlowContinuation, discard: (reason: string) => void = () => {}): OwnedContinuation {
    const epoch = catalog.epoch;
    const revision = SchemaRegistry.revision;
    const parsed = parseFlowContinuation(snapshotInput(input), discard);
    if (!parsed) throw new Error('Owned continuation primary data is invalid.');
    const source = catalog.read({ kind: 'scene', name: scene });
    if (!source || parsed.sourceFingerprint !== catalog.fingerprint(scene)) throw new Error('Owned continuation content does not match.');
    const originals = parsed.runtimeScript.filter(entry => entry.kind === 'original');
    if (originals.length !== source.length || originals.some((entry, index) => entry.originalIndex !== index
        || canonicalContinuationJson(entry.command) !== canonicalContinuationJson(source[index]))) throw new Error('Owned continuation original layout is invalid.');
    const packet = validateProvenancePacket(parsed, scene, unit => catalog.read(unit), discard);
    const token = buildAdmission(catalog, scene, parsed, packet);
    if (epoch !== catalog.epoch || revision !== SchemaRegistry.revision) throw new Error('Ownership changed during continuation admission.');
    return token;
}

export function admitOwnedContinuationBatch(catalog: OwnedContentCatalog, points: readonly { continuation: FlowContinuation; scene: string; source: object }[]): OwnedContinuation[] {
    if (points.length > 16) throw new Error('Historical batch exceeds the frame limit.');
    const epoch = catalog.epoch, revision = SchemaRegistry.revision;
    const references = new Map<object, { admission: OwnedContinuation; fingerprint?: string; immutable: boolean; runtime?: RuntimeEntry[]; scene: string }>();
    return points.map(point => {
        const input = point.continuation, scene = point.scene, source = point.source;
        const immutable = frozenContinuation(input);
        const fingerprint = immutable ? input.sourceFingerprint : undefined, runtime = immutable ? input.runtimeScript : undefined;
        const previous = references.get(source);
        const reference = immutable && previous && previous.immutable && previous.scene === scene
            && previous.runtime === runtime && previous.fingerprint === fingerprint ? ownedContinuationRecord(previous.admission) : undefined;
        let admission: OwnedContinuation | undefined;
        if (reference) {
            const primary = input;
            const work = { spent: 0 };
            const commands = [...primary.runtimeScript.map(entry => entry.command), ...primary.injectedCommands, ...(primary.replay ? [primary.replay.command] : [])];
            if (isCursor(primary.nextIndex) && primary.nextIndex <= reference.layout.length && primary.runtimeScript.length + primary.injectedCommands.length <= 50_000
                && isBoundedContinuationJson(primary, work) && validateCommandBudgets(commands, work)) {
                const dynamic = parseFlowContinuation({ injectedCommands: primary.injectedCommands, nextIndex: 0, ...(primary.replay ? { replay: primary.replay } : {}), runtimeScript: [], sourceFingerprint: 'historical-dynamic' });
                if (!dynamic) throw new Error('Historical dynamic commands failed fresh validation.');
                const packet = parseProvenancePacket(primary.provenance, primary);
                if (packet) {
                    const parsed = { ...primary, injectedCommands: dynamic.injectedCommands, ...(dynamic.replay ? { replay: dynamic.replay } : {}), provenance: packet };
                    let verified: ProvenancePacket | undefined;
                    try { verified = validateParsedProvenancePacket(parsed, scene, unit => catalog.read(unit), work); } catch { /* Invalid optional ancestry uses the original admission fallback. */ }
                    if (verified && sameContinuationJson(verified.runtime, reference.origins, { spent: 0 })) admission = buildAdmission(catalog, scene, parsed, verified, reference);
                }
            }
        }
        admission ??= admitOwnedContinuation(catalog, scene, input);
        if (previous && (!reference || ownedContinuationRecord(admission).layout !== reference.layout)) shareOwnedContinuationLayout(admission, previous.admission);
        if (!previous) references.set(source, { admission, fingerprint, immutable, runtime, scene });
        if (epoch !== catalog.epoch || revision !== SchemaRegistry.revision) throw new Error('Historical batch ownership changed during fresh validation.');
        return admission;
    });
}

export function captureNativeOwnedCheckpoint(admission: OwnedContinuation, cursor: OwnedVersion): OwnedVersion {
    const record = ownedContinuationRecord(admission);
    const scope = record.catalog.captureScope(record.scene, [...record.layoutDependencies, ...record.queue.dependencies(cursor), ...record.replayDependencies]);
    const { queue: _queue, queueResources: _resources, ...snapshot } = record;
    void _queue; void _resources;
    const state = Object.freeze({ ...snapshot, queueOwner: record.queue.owner });
    const token = Object.freeze({}); nativeSeeds.set(token, { cursor, scope, state }); return token;
}

export function createNativeOwnedCheckpoint(seed: OwnedVersion): NativeOwnedCheckpoint {
    const { epoch, index, scene } = nativeCheckpointHeader(seed);
    const current = () => { const value = nativeSeeds.get(seed); return value !== undefined && value.state.catalog.epoch === epoch && value.state.catalog.isCurrent(value.scope); };
    return Object.freeze({
        admit: (occurrence: number) => {
            if (!current()) throw new Error('Native checkpoint content changed.');
            const { cursor, state: record } = nativeSeeds.get(seed)!;
            const catalog = record.catalog, revision = SchemaRegistry.revision;
            const entries = ownedQueueEntries(cursor, record.queueOwner);
            validateOwnedCommandSchemas([...record.layoutEntries.map(entry => entry.command), ...entries.map(entry => entry.command), ...(record.replay ? [record.replay.command] : [])]);
            if (!current() || revision !== SchemaRegistry.revision) throw new Error('Native checkpoint changed during fresh validation.');
            const maximum = Math.max(occurrence, record.occurrence);
            if (!Number.isSafeInteger(maximum) || maximum >= Number.MAX_SAFE_INTEGER) throw new Error('Native checkpoint occurrence space is exhausted.');
            const { queueOwner: _owner, ...snapshot } = record; void _owner;
            const queue = OwnedCommandQueue.fork(catalog, cursor, record.queueOwner);
            const next: OwnedContinuationRecord = { ...snapshot, occurrence: maximum, queue, queueResources: Object.freeze(queue.resources().map(value => value.token)) };
            const token = Object.freeze({}); admissions.set(token, Object.freeze(next)); return token;
        }, current, index, scene,
    });
}

export function materializeOwnedContinuation(record: OwnedContinuationSnapshot, cursor: OwnedVersion, scope: OwnedVersion): FlowContinuation {
    if (!record.catalog.isCurrent(scope)) throw new Error('Checkpoint content was replaced.');
    const epoch = record.catalog.epoch;
    const revision = SchemaRegistry.revision;
    const queue = ownedQueueEntries(cursor, record.queueOwner);
    const primary: FlowContinuation = { injectedCommands: queue.map(entry => entry.command), nextIndex: record.cursor,
        ...(record.replay ? { replay: record.replay } : {}), runtimeScript: record.layout, sourceFingerprint: record.catalog.fingerprint(record.scene) };
    const sources = [...record.origins.filter(origin => origin !== 'original'), ...queue.map(entry => entry.provenance), ...(record.replayOrigin ? [record.replayOrigin] : [])];
    const units = collectUnits(sources);
    if (record.origins.includes('original')) units.set(JSON.stringify(['scene', record.scene]), { kind: 'scene', name: record.scene });
    const packet: ProvenancePacket = { injected: queue.map(entry => entry.provenance), occurrence: record.occurrence,
        ...(record.replayOrigin ? { replay: record.replayOrigin } : {}), runtime: record.origins,
        units: [...units.values()].map(unit => ({ identity: unit.kind === 'scene' && unit.name === record.scene ? '$primary-originals' : canonicalContinuationJson(record.catalog.read(unit)), unit })), version: 1 };
    const parsed = parseFlowContinuation({ ...primary, provenance: packet });
    if (!parsed) throw new Error('Checkpoint primary data no longer validates.');
    const provenance = validateProvenancePacket(parsed, record.scene, unit => record.catalog.read(unit), () => {});
    if (!record.catalog.isCurrent(scope) || epoch !== record.catalog.epoch || revision !== SchemaRegistry.revision) throw new Error('Ownership changed during checkpoint validation.');
    const clean = { ...parsed }; delete clean.provenance;
    return provenance ? { ...clean, provenance } : clean;
}

export function ownedContinuationRecord(admission: OwnedContinuation): OwnedContinuationRecord {
    const record = admissions.get(admission);
    if (!record) throw new Error('Owned continuation admission is foreign.');
    return record;
}

export function queueForOwnedContinuation(admission: OwnedContinuation): OwnedCommandQueue { return ownedContinuationRecord(admission).queue; }

export function retireNativeOwnedCheckpoint(seed: OwnedVersion): void { deleteWeakMap.call(nativeSeeds, seed); }

export function shareOwnedContinuationLayout(admission: OwnedContinuation, previous: OwnedContinuation): void {
    const record = ownedContinuationRecord(admission), reference = ownedContinuationRecord(previous);
    if (record.catalog !== reference.catalog || record.scene !== reference.scene) return;
    const work = { spent: 0 };
    if (!sameContinuationJson(record.layout, reference.layout, work) || !sameContinuationJson(record.origins, reference.origins, work)) return;
    admissions.set(admission, Object.freeze({ ...record, layout: reference.layout, layoutDependencies: reference.layoutDependencies, layoutEntries: reference.layoutEntries,
        layoutResource: reference.layoutResource, origins: reference.origins, profile: reference.profile }));
}

function buildAdmission(catalog: OwnedContentCatalog, scene: string, parsed: FlowContinuation, packet?: ProvenancePacket, reference?: OwnedContinuationRecord): OwnedContinuation {
    const owned = freezeOwned(parsed);
    const origins = packet?.runtime ?? owned.runtimeScript.map(entry => entry.kind === 'original' ? 'original' as const : unknownProvenance('continuation-restore'));
    const rootVersion = catalog.version({ kind: 'scene', name: scene })!;
    const layoutEntries = reference?.layoutEntries ?? owned.runtimeScript.map((entry, index) => entry.kind === 'original' ? rootOwnedEntry(catalog, rootVersion, entry.originalIndex)
        : verifiedOwnedEntry(catalog, entry.command, origins[index] === 'original' ? unknownProvenance('continuation-restore') : origins[index], origins[index] === 'original' ? [] : dependencies(catalog, origins[index])));
    const layout = reference?.layout ?? freezeOwned(owned.runtimeScript.map((entry, index) => ({ ...entry, command: layoutEntries[index].command })));
    const queue = new OwnedCommandQueue(catalog);
    queue.prependOwned(owned.injectedCommands.map((command, index) => {
        const provenance = packet?.injected[index] ?? unknownProvenance('continuation-restore');
        return verifiedOwnedEntry(catalog, command, provenance, dependencies(catalog, provenance));
    }));
    const replayOrigin = owned.replay ? snapshotProvenance(packet?.replay ?? unknownProvenance('continuation-restore')) : undefined;
    const replayEntry = owned.replay && replayOrigin ? verifiedOwnedEntry(catalog, owned.replay.command, replayOrigin, dependencies(catalog, replayOrigin)) : undefined;
    const replay = owned.replay && replayEntry ? Object.freeze({ command: replayEntry.command, kind: owned.replay.kind }) : undefined;
    const layoutDependencies = reference?.layoutDependencies ?? [...new Set([catalog.version({ kind: 'scene', name: scene })!, ...origins.flatMap(origin => origin === 'original' ? [] : dependencies(catalog, origin))])];
    const profile = reference?.profile ?? { commands: 0, work: 0 };
    if (!reference) for (const entry of layoutEntries) { const value = ownedEntryRecord(entry, catalog); profile.commands += value.commands; profile.work += value.work; }
    const record: OwnedContinuationRecord = { catalog, cursor: owned.nextIndex, layout, layoutDependencies, layoutEntries: Object.freeze(layoutEntries), layoutResource: reference?.layoutResource ?? resource({ layout, origins }), occurrence: packet?.occurrence ?? 0,
        origins: freezeOwned(origins),
        profile: Object.freeze(profile), queue, queueResources: Object.freeze(queue.resources().map(value => value.token)), ...(replay ? { replay } : {}), replayDependencies: replayOrigin ? dependencies(catalog, replayOrigin) : [],
        ...(replayOrigin && replayEntry ? { replayEntry, replayOrigin: replayEntry.provenance, replayResource: ownedEntryRecord(replayEntry, catalog).resource } : {}), scene };
    catalog.captureScope(scene, [...layoutDependencies, ...queue.dependencies(), ...record.replayDependencies]);
    const token = Object.freeze({});
    Object.freeze(record.layoutDependencies); Object.freeze(record.replayDependencies); Object.freeze(record);
    admissions.set(token, record);
    return token;
}

function collectUnits(entries: readonly CommandProvenance[]): Map<string, ProvenanceUnit> {
    const result = new Map<string, ProvenanceUnit>();
    const add = (address?: AuthoredAddress) => { if (address) result.set(JSON.stringify([address.unit.kind, address.unit.name]), { ...address.unit }); };
    for (const entry of entries) {
        if (entry.origin.kind === 'authored') add(entry.origin.address);
        else if (entry.origin.kind === 'generated') add(entry.origin.owner);
        for (const frame of entry.frames) { add(frame.callsite); result.set(JSON.stringify(['macro', frame.macro]), { kind: 'macro', name: frame.macro }); }
        for (const iteration of entry.iterations) add(iteration.owner);
    }
    return result;
}

function dependencies(catalog: OwnedContentCatalog, provenance: CommandProvenance): OwnedVersion[] {
    return [...collectUnits([provenance]).values()].map(unit => { const version = catalog.version(unit); if (!version) throw new Error('Owned authored dependency is missing.'); return version; });
}

function frozenContinuation(value: unknown): boolean {
    let nodes = 0;
    const active = new Set<object>();
    const visit = (entry: unknown, depth: number): boolean => {
        if (++nodes > 200_000 || depth > 64) return false;
        if (entry === null || typeof entry === 'string' || typeof entry === 'boolean') return true;
        if (typeof entry === 'number') return Number.isFinite(entry);
        if (!entry || typeof entry !== 'object' || active.has(entry) || !Object.isFrozen(entry)) return false;
        const array = Array.isArray(entry);
        if (Object.getPrototypeOf(entry) !== (array ? Array.prototype : Object.prototype)) return false;
        const keys = Reflect.ownKeys(entry);
        if (keys.length > 200_000 - nodes) return false;
        let elements = 0;
        active.add(entry);
        for (const key of keys) {
            if (array && key === 'length') continue;
            if (typeof key !== 'string') return false;
            const descriptor = Object.getOwnPropertyDescriptor(entry, key);
            if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable
                || (array && (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= entry.length)) || !visit(descriptor.value, depth + 1)) return false;
            elements++;
        }
        active.delete(entry);
        return !array || elements === entry.length;
    };
    return visit(value, 0);
}

function nativeCheckpointHeader(seed: OwnedVersion): { epoch: number; index: number; scene: string } {
    const value = nativeSeeds.get(seed);
    if (!value) throw new Error('Native checkpoint source is foreign.');
    return { epoch: value.state.catalog.epoch, index: value.state.cursor, scene: value.state.scene };
}

function resource(value: unknown): OwnedResource { return Object.freeze({ bytes: new TextEncoder().encode(JSON.stringify(value)).length, token: Object.freeze({}) }); }

function snapshotInput(input: FlowContinuation): unknown {
    const optional = Object.getOwnPropertyDescriptor(input, 'provenance');
    const primary = Object.create(Object.getPrototypeOf(input) as object) as Record<string, unknown>;
    for (const key of Reflect.ownKeys(input)) if (key !== 'provenance') Object.defineProperty(primary, key, Object.getOwnPropertyDescriptor(input, key)!);
    if (!isBoundedContinuationJson(primary)) throw new Error('Owned continuation primary JSON is invalid.');
    const copy = deepClone(primary);
    if (optional && (!Object.hasOwn(optional, 'value') || optional.value !== undefined)) {
        let valid = false;
        try { valid = Object.hasOwn(optional, 'value') && isBoundedContinuationJson(input); } catch { /* Optional metadata keeps its primary fallback. */ }
        copy.provenance = valid ? deepClone(optional.value) : { version: 0 };
    }
    return freezeOwned(copy);
}
