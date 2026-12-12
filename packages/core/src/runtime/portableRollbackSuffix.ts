import type { StoryAudioSnapshot } from '../managers/audio/StoryAudioSnapshot';
import type { FlowContinuation } from '../managers/flowContinuation';
import type { BaseCommand, CommandProvenance } from '../types';
import type { HistoricalCheckpointSourcesInput, SharedHistoricalContinuation } from './historicalCheckpointSources';
import type { NarrativeCheckpointPayload } from './narrativeCheckpointPayload';
import type { ProvenancePacket } from './provenancePacket';
import type { RuntimeCheckpointMetadata } from './runtimeCheckpointHistory';

import { parseStoryAudioSnapshot } from '../managers/audio/StoryAudioSnapshot';
import { hasNativeContinuationTraversal } from '../managers/flowContinuation';
import { measureBoundedOwnedJsonData, snapshotBoundedJsonData } from '../utils/boundedJsonData';
import { validateCommandBudgets } from './commandBudgets';
import { snapshotNarrativePayload } from './narrativeCheckpointPayload';

export type MaterializedRollbackFrame = { continuation: FlowContinuation; metadata: RuntimeCheckpointMetadata; payload: NarrativeCheckpointPayload; resources: { audio: StoryAudioSnapshot }; scene: string };
export type PortableRollbackFrame = { continuation: SharedHistoricalContinuation; metadata: RuntimeCheckpointMetadata; payload: NarrativeCheckpointPayload; resources: { audio: StoryAudioSnapshot }; source: number };
export type PortableRollbackSuffix = { frames: PortableRollbackFrame[]; sources: HistoricalCheckpointSourcesInput['sources']; units: ProvenancePacket['units']; version: 1 };
const limits = { bytes: 8 * 1024 * 1024, depth: 68, nodes: 1_000_000 };
const pointLimits = { bytes: 4 * 1024 * 1024, depth: 64, nodes: 200_000 };
const nativeJsonParse = JSON.parse;
const ownDescriptor = Object.getOwnPropertyDescriptor;
const ownKeys = Reflect.ownKeys;
const getPrototypeOf = Object.getPrototypeOf;
const sameValue = Object.is;
const hasOwn = Object.hasOwn;
const definePropertyBinding = ownDescriptor(Object, 'defineProperty');
const ownKeysBinding = ownDescriptor(Reflect, 'ownKeys');
const objectPrototype = Object.prototype;
const arrayPrototype = Array.prototype;
const arrayConstructor = Object.getOwnPropertyDescriptor(Array, Symbol.species);
const arrayIteratorPrototype = Object.getPrototypeOf([][Symbol.iterator]()) as object;
const arrayIteratorNext = Object.getOwnPropertyDescriptor(arrayIteratorPrototype, 'next');
const objectProperties = prototypeProperties(objectPrototype);
const arrayProperties = prototypeProperties(arrayPrototype);
type ParsedSuffix = { historical: HistoricalCheckpointSourcesInput; suffix: PortableRollbackSuffix };
type SourceAdmission = { profile: SourceProfile; source: PortableRollbackSuffix['sources'][number] };
type SourceProfile = { bytes: number; commands: number; nodes: number; work: number };

export function decodeStoredSaveSlot(json: string): { canReadMetadataOnly(): boolean; hasRollback: boolean; readRollback(): PortableRollbackSuffix | undefined; slot: Record<string, unknown>; } | undefined {
    const decode = JSON.parse;
    const privateSlot = decode === nativeJsonParse && typeof json === 'string';
    const slot: unknown = privateSlot ? nativeJsonParse(json) : Reflect.apply(decode, JSON, [json]);
    if (typeof slot !== 'object' || slot === null) return;
    const data = slot as Record<string, unknown>;
    const detached = privateSlot && canMeasurePrivateSuffix();
    if (!privateSlot || !Object.hasOwn(data, 'rollback')) {
        return {
            canReadMetadataOnly: () => privateSlot && hasOriginalJsonPrototypes(),
            get hasRollback() { return Object.hasOwn(data, 'rollback'); },
            readRollback: () => data.rollback === undefined ? undefined : parsePortableRollbackSuffix(data.rollback)?.suffix,
            slot: data,
        };
    }
    // Native JSON decoding without a reviver gives the slot its own rollback tree.
    const rollback = data.rollback;
    delete data.rollback;
    return {
        canReadMetadataOnly: hasOriginalJsonPrototypes,
        hasRollback: true,
        readRollback: () => {
            try {
                const canReuse = detached && canMeasurePrivateSuffix();
                if (canReuse) measureBoundedOwnedJsonData(rollback, limits);
                const value = canReuse ? rollback : snapshotBoundedJsonData(rollback, limits).data;
                return normalizePortableRollbackSuffix(value, canReuse)?.suffix;
            } catch { return; }
        },
        slot: data,
    };
}

export function packPortableRollbackSuffix(input: readonly MaterializedRollbackFrame[]): PortableRollbackSuffix | undefined {
    try {
        if (!Array.isArray(input)) return;
        let canReuse = hasOriginalJsonPrototypes();
        const length = Object.getOwnPropertyDescriptor(input, 'length')?.value as number;
        if (!Number.isSafeInteger(length) || length <= 0) return;
        const points: MaterializedRollbackFrame[] = [];
        const sources: SourceAdmission[] = [];
        for (let index = Math.max(0, length - 16); index < length; index++) {
            const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
            if (!descriptor || !Object.hasOwn(descriptor, 'value')) return;
            const point = snapshotBoundedJsonData(descriptor.value, limits).data;
            canReuse = canReuse && hasOriginalJsonPrototypes();
            if (!record(point) || !keys(point, ['continuation', 'metadata', 'payload', 'resources', 'scene']) || !scene(point.scene)) return;
            const state = frameState(point, point.scene, canReuse);
            canReuse = canReuse && hasOriginalJsonPrototypes();
            const continuation = checkedMaterializedContinuation(point.continuation, point.scene, sources, canReuse);
            if (state.metadata.scene !== point.scene.slice(0, 512)) return;
            points.push({ ...state, continuation, scene: point.scene });
        }
        while (points.length > 0) {
            const privatePool = canReuse && hasOriginalJsonPrototypes();
            const pooled = pool(points, privatePool);
            try { return boundOwnedSuffix(pooled, privatePool); }
            catch { points.shift(); }
        }
    } catch { return; }
}

export function parsePortableRollbackSuffix(input: unknown): ParsedSuffix | undefined {
    try {
        const canReuse = canMeasurePrivateSuffix();
        return normalizePortableRollbackSuffix(snapshotBoundedJsonData(input, limits).data, canReuse);
    } catch { return; }
}

function address(value: unknown, units: Set<string>): boolean {
    return record(value) && keys(value, ['path', 'unit']) && unit(value.unit) && units.has(`${value.unit.kind}:${value.unit.name}`) && Array.isArray(value.path) && value.path.length > 0 && value.path.length <= 256
        && value.path.every(part => typeof part === 'string' ? part.length > 0 && part.length <= 256 : cursor(part));
}

function boundOwnedSuffix(suffix: PortableRollbackSuffix, canReuse: boolean): PortableRollbackSuffix {
    if (!canReuse || !hasOriginalJsonPrototypes()) return snapshotBoundedJsonData(suffix, limits).data as unknown as PortableRollbackSuffix;
    measureBoundedOwnedJsonData(suffix, limits);
    return suffix;
}

function canMeasurePrivateSuffix(): boolean {
    return hasNativeContinuationTraversal() && hasOriginalJsonPrototypes()
        && sameDescriptor(definePropertyBinding, ownDescriptor(Object, 'defineProperty'))
        && sameDescriptor(ownKeysBinding, ownDescriptor(Reflect, 'ownKeys'));
}

function checkedMaterializedContinuation(input: unknown, scene: string, sources: SourceAdmission[], canReuse: boolean): FlowContinuation {
    if (!record(input) || !keys(input, ['injectedCommands', 'nextIndex', 'provenance', 'replay', 'runtimeScript', 'sourceFingerprint'], ['injectedCommands', 'nextIndex', 'runtimeScript', 'sourceFingerprint'])
        || !runtime(input.runtimeScript) || typeof input.sourceFingerprint !== 'string' || !input.sourceFingerprint) throw new Error('Invalid rollback continuation.');
    const { runtimeScript, sourceFingerprint, ...tail } = input;
    const source = { runtimeScript: runtimeScript, scene, sourceFingerprint };
    const privateSource = canReuse && hasOriginalJsonPrototypes();
    let admission = sources.find(entry => entry.source.scene === scene && entry.source.sourceFingerprint === sourceFingerprint && same(entry.source.runtimeScript, runtimeScript, privateSource));
    if (!admission) { admission = { profile: profileSource(source, privateSource), source }; sources.push(admission); }
    checkedSharedContinuation(tail, source, admission.profile);
    return input as unknown as FlowContinuation;
}

function checkedSharedContinuation(input: unknown, source: PortableRollbackSuffix['sources'][number], profile: SourceProfile, canReuse = false): void {
    const snapshot = canReuse ? undefined : snapshotBoundedJsonData(input, pointLimits);
    const measured = snapshot ?? measureBoundedOwnedJsonData(input, pointLimits);
    const value = snapshot ? snapshot.data : input;
    // Merging nonempty object bodies shares one root and replaces two braces with a comma.
    const nodes = measured.nodes + profile.nodes - 1;
    if (measured.logicalBytes + profile.bytes - 1 > pointLimits.bytes || nodes > pointLimits.nodes) throw new Error('Rollback point budget exceeded.');
    if (!record(value) || !keys(value, ['injectedCommands', 'nextIndex', 'provenance', 'replay'], ['injectedCommands', 'nextIndex'])
        || !Array.isArray(value.injectedCommands) || !value.injectedCommands.every(command) || !cursor(value.nextIndex) || value.nextIndex > source.runtimeScript.length
        || source.runtimeScript.length + value.injectedCommands.length > 50_000) throw new Error('Invalid rollback continuation.');
    const replay = value.replay;
    if (replay !== undefined && (!record(replay) || !keys(replay, ['command', 'kind']) || (replay.kind !== 'choice' && replay.kind !== 'dialogue') || !command(replay.command) || replay.command.type !== replay.kind)) throw new Error('Invalid rollback replay.');
    const commands = [...value.injectedCommands, ...(record(replay) ? [replay.command] : [])] as BaseCommand[];
    const control = validateCommandBudgets(commands, { spent: nodes + profile.work });
    if (!control || control.commandCount + profile.commands > 50_000) throw new Error('Rollback control budget exceeded.');
    if (value.provenance !== undefined && !packet(value.provenance, source.runtimeScript, value.injectedCommands, replay !== undefined)) throw new Error('Invalid rollback provenance.');
}

function command(value: unknown): value is BaseCommand { return record(value) && typeof value.type === 'string' && value.type.trim().length > 0 && value.type.length <= 128; }

function cursor(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }

function frameState(value: Record<string, unknown>, scene: string, canReuse = false): Pick<MaterializedRollbackFrame, 'metadata' | 'payload' | 'resources'> {
    const raw = { metadata: value.metadata, payload: value.payload, resources: value.resources, scene };
    const measure = canReuse ? measureBoundedOwnedJsonData : snapshotBoundedJsonData;
    measure(raw);
    if (!record(value.metadata) || !keys(value.metadata, ['lineId', 'scene', 'speaker', 'text'], ['scene'])
        || Object.values(value.metadata).some(field => typeof field !== 'string' || field.length > 512) || typeof value.metadata.scene !== 'string') throw new Error('Invalid rollback metadata.');
    measure(value.metadata, { bytes: 8192 });
    if (!record(value.resources) || !keys(value.resources, ['audio'])) throw new Error('Invalid rollback resources.');
    const audio = parseStoryAudioSnapshot(value.resources.audio), payload = snapshotNarrativePayload(value.payload);
    const state = { metadata: value.metadata, payload, resources: { audio } };
    const detached = snapshotBoundedJsonData({ ...state, scene }).data as unknown as Pick<MaterializedRollbackFrame, 'metadata' | 'payload' | 'resources'>;
    return { metadata: detached.metadata, payload: detached.payload, resources: detached.resources };
}

// Prototype hooks can observe the graphs passed through the normalizers.
function hasOriginalJsonPrototypes(): boolean {
    return getPrototypeOf(arrayPrototype) === objectPrototype
        && samePrototypeProperties(objectPrototype, objectProperties)
        && samePrototypeProperties(arrayPrototype, arrayProperties)
        && sameDescriptor(arrayIteratorNext, ownDescriptor(arrayIteratorPrototype, 'next'))
        && sameDescriptor(arrayConstructor, ownDescriptor(Array, Symbol.species));
}

function keys(value: object, allowed: readonly string[], required = allowed): boolean { return required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => allowed.includes(key)); }

function normalizePortableRollbackSuffix(value: unknown, privateGraph: boolean): ParsedSuffix | undefined {
    let canReuse = privateGraph && canMeasurePrivateSuffix();
    const stillPrivate = () => canReuse &&= canMeasurePrivateSuffix();
    if (!record(value) || !keys(value, ['frames', 'sources', 'units', 'version']) || value.version !== 1 || !Array.isArray(value.frames) || value.frames.length === 0 || value.frames.length > 16
        || !Array.isArray(value.sources) || value.sources.length === 0 || value.sources.length > 16 || !Array.isArray(value.units) || value.units.length > 512) return;
    if (!value.units.every(unitDescriptor)) return;
    const units = value.units;
    for (const source of value.sources) if (!record(source) || !keys(source, ['runtimeScript', 'scene', 'sourceFingerprint']) || !scene(source.scene)
        || typeof source.sourceFingerprint !== 'string' || !source.sourceFingerprint || !runtime(source.runtimeScript)) return;
    const sources = value.sources as unknown as PortableRollbackSuffix['sources'];
    stillPrivate();
    const profiles = sources.map(source => profileSource(source, stillPrivate()));
    stillPrivate();
    const frames: PortableRollbackFrame[] = [];
    for (const frame of value.frames) {
        if (!record(frame) || !keys(frame, ['continuation', 'metadata', 'payload', 'resources', 'source']) || !cursor(frame.source) || frame.source >= sources.length) return;
        const source = sources[frame.source];
        if (!record(frame.continuation) || !keys(frame.continuation, ['injectedCommands', 'nextIndex', 'provenance', 'replay'], ['injectedCommands', 'nextIndex'])) return;
        const shared = frame.continuation;
        let provenance: unknown;
        if (shared.provenance !== undefined) {
            if (!record(shared.provenance) || !Array.isArray(shared.provenance.units) || shared.provenance.units.some(index => !cursor(index) || index >= units.length)) return;
            provenance = { ...shared.provenance, units: shared.provenance.units.map(index => units[Number(index)]) };
        }
        checkedSharedContinuation({ ...shared, ...(provenance === undefined ? {} : { provenance }) }, source, profiles[frame.source], stillPrivate());
        const state = frameState(frame, source.scene, stillPrivate());
        if (state.metadata.scene !== source.scene.slice(0, 512)) return;
        frames.push({ ...state, continuation: shared as unknown as SharedHistoricalContinuation, source: frame.source });
    }
    const suffix = boundOwnedSuffix({ frames, sources, units, version: 1 }, stillPrivate());
    return { historical: { frames: suffix.frames.map(frame => ({ continuation: frame.continuation, source: frame.source })), sources: suffix.sources, units: suffix.units }, suffix };
}

function packet(value: unknown, runtimeScript: { kind: string }[], injected: unknown[], replay: boolean): boolean {
    if (!record(value) || !keys(value, ['injected', 'occurrence', 'replay', 'runtime', 'units', 'version'], ['injected', 'occurrence', 'runtime', 'units', 'version']) || value.version !== 1 || !cursor(value.occurrence)
        || !Array.isArray(value.units) || value.units.length > 32 || !value.units.every(unitDescriptor) || !Array.isArray(value.runtime) || value.runtime.length !== runtimeScript.length
        || !Array.isArray(value.injected) || value.injected.length !== injected.length || (value.replay !== undefined) !== replay) return false;
    const units = new Set<string>();
    for (const descriptor of value.units) {
        const key = `${descriptor.unit.kind}:${descriptor.unit.name}`;
        if (units.has(key)) return false;
        units.add(key);
    }
    return value.runtime.every((entry, index) => entry === 'original' ? runtimeScript[index].kind === 'original' : provenance(entry, units))
        && value.injected.every(entry => provenance(entry, units)) && (value.replay === undefined || provenance(value.replay, units));
}

function pool(points: readonly MaterializedRollbackFrame[], canReuse: boolean): PortableRollbackSuffix {
    const suffix: PortableRollbackSuffix = { frames: [], sources: [], units: [], version: 1 };
    for (const point of points) {
        const { provenance, runtimeScript, sourceFingerprint, ...continuation } = point.continuation;
        let source = suffix.sources.findIndex(entry => entry.scene === point.scene && entry.sourceFingerprint === sourceFingerprint && same(entry.runtimeScript, runtimeScript, canReuse));
        if (source < 0) { source = suffix.sources.length; suffix.sources.push({ runtimeScript, scene: point.scene, sourceFingerprint }); }
        const unitIndexes = provenance?.units.map(unit => {
            let index = suffix.units.findIndex(entry => entry.identity === unit.identity && entry.unit.kind === unit.unit.kind && entry.unit.name === unit.unit.name);
            if (index < 0) { index = suffix.units.length; suffix.units.push(unit); }
            return index;
        });
        suffix.frames.push({ continuation: { ...continuation, ...(provenance ? { provenance: { ...provenance, units: unitIndexes! } } : {}) }, metadata: point.metadata, payload: point.payload, resources: point.resources, source });
    }
    return suffix;
}

function profileSource(source: PortableRollbackSuffix['sources'][number], canReuse = false): SourceProfile {
    const measure = canReuse ? measureBoundedOwnedJsonData : snapshotBoundedJsonData;
    const measured = measure({ runtimeScript: source.runtimeScript, sourceFingerprint: source.sourceFingerprint }, pointLimits);
    const work = { spent: 0 }, control = validateCommandBudgets(source.runtimeScript.map(entry => entry.command), work);
    if (!control || measured.nodes + work.spent > pointLimits.nodes) throw new Error('Rollback source control budget exceeded.');
    return { bytes: measured.logicalBytes, commands: control.commandCount, nodes: measured.nodes, work: work.spent };
}

function prototypeProperties(prototype: object) {
    return Reflect.ownKeys(prototype).map(key => ({ descriptor: Object.getOwnPropertyDescriptor(prototype, key), key }));
}
function provenance(value: unknown, units: Set<string>): value is CommandProvenance {
    if (!record(value) || !keys(value, ['frames', 'iterations', 'origin']) || !Array.isArray(value.frames) || value.frames.length > 64 || !Array.isArray(value.iterations) || value.iterations.length > 64 || !record(value.origin)) return false;
    const origin = value.origin;
    if (origin.kind === 'authored') { if (!keys(origin, ['address', 'kind']) || !address(origin.address, units)) return false; }
    else if (origin.kind === 'generated') { if (!keys(origin, ['kind', 'owner', 'reason'], ['kind', 'reason']) || !reason(origin.reason) || (origin.owner !== undefined && !address(origin.owner, units))) return false; }
    else if (origin.kind !== 'unknown' || !keys(origin, ['kind', 'reason']) || !reason(origin.reason)) return false;
    return value.frames.every(frame => record(frame) && keys(frame, ['callsite', 'id', 'macro'], ['id', 'macro']) && cursor(frame.id) && frame.id > 0 && typeof frame.macro === 'string'
        && frame.macro.length <= 4096 && units.has(`macro:${frame.macro}`) && (frame.callsite === undefined || address(frame.callsite, units)))
        && value.iterations.every(iteration => record(iteration) && keys(iteration, ['frame', 'index', 'owner', 'value'], ['index']) && cursor(iteration.index)
            && (iteration.frame === undefined || cursor(iteration.frame)) && (iteration.owner === undefined || address(iteration.owner, units)) && (iteration.value === undefined || typeof iteration.value === 'number'));
}
function reason(value: unknown): boolean { return typeof value === 'string' && value.length > 0 && value.length <= 4096; }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function runtime(value: unknown): value is FlowContinuation['runtimeScript'] { return Array.isArray(value) && value.length <= 50_000 && value.every(entry => record(entry) && keys(entry, ['command', 'kind', 'originalIndex'], ['command', 'kind']) && command(entry.command) && (entry.kind === 'injected' ? !Object.hasOwn(entry, 'originalIndex') : entry.kind === 'original' && cursor(entry.originalIndex))); }
function same(a: unknown, b: unknown, canReuse: boolean): boolean {
    if (a === null || typeof a !== 'object') return a === b;
    if (!b || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const left = Object.keys(a), right = Object.keys(b);
    return left.length === right.length && left.every((key, index) => key === right[index] && (canReuse
        ? same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], true)
        : same(Object.getOwnPropertyDescriptor(a, key)!.value, Object.getOwnPropertyDescriptor(b, key)!.value, false)));
}
function sameDescriptor(left: PropertyDescriptor | undefined, right: PropertyDescriptor | undefined): boolean {
    if (!left || !right || left.configurable !== right.configurable || left.enumerable !== right.enumerable) return false;
    const data = hasOwn(left, 'value');
    if (data !== hasOwn(right, 'value')) return false;
    return data ? left.writable === right.writable && sameValue(left.value, right.value) : left.get === right.get && left.set === right.set;
}
function samePrototypeProperties(prototype: object, properties: ReturnType<typeof prototypeProperties>): boolean {
    if (ownKeys(prototype).length !== properties.length) return false;
    // eslint-disable-next-line unicorn/no-for-loop -- The iterator may itself have changed.
    for (let index = 0; index < properties.length; index++) {
        const { descriptor, key } = properties[index];
        if (!sameDescriptor(descriptor, ownDescriptor(prototype, key))) return false;
    }
    return true;
}
function scene(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 4096; }
function unit(value: unknown): value is { kind: 'macro' | 'scene'; name: string } { return record(value) && keys(value, ['kind', 'name']) && (value.kind === 'macro' || value.kind === 'scene') && typeof value.name === 'string' && value.name.length <= 4096; }
function unitDescriptor(value: unknown): value is ProvenancePacket['units'][number] { return record(value) && keys(value, ['identity', 'unit']) && typeof value.identity === 'string' && value.identity.length > 0 && unit(value.unit); }
