import type { BaseCommand, RuntimeEntry, Script } from '../types';

import { validateCommandBudgets } from '../runtime/commandBudgets';
import { sameContinuationJson } from '../runtime/continuationContent';
import { parseProvenancePacket, type ProvenancePacket } from '../runtime/provenancePacket';
import { SchemaRegistry } from '../schemas';

export type FlowContinuation = {
    injectedCommands: BaseCommand[];
    provenance?: ProvenancePacket;
    replay?: PresentationReplay;
} & SceneContinuation;
export type PreparedSceneRestore = {
    index: number;
    provenance?: ProvenancePacket;
    runtimeScript: RuntimeEntry[];
    sceneName: string;
    sourceFingerprint: string;
};
export type PresentationReplay = { command: BaseCommand; kind: 'choice' | 'dialogue' };
export type SceneContinuation = {
    nextIndex: number;
    runtimeScript: RuntimeEntry[];
    sourceFingerprint: string;
};

const MAX_COMMANDS = 50_000;
const MAX_DEPTH = 64;
const MAX_NODES = 200_000;
const MAX_BYTES = 4 * 1024 * 1024;

export type ContinuationWorkBudget = { proofSpent?: number; spent: number };
export type OwnedLayoutProofs = WeakMap<object, { depth: number; descendants: number } | undefined>;

const nativeArray = Array;
const nativeNumber = Number;
const nativeObject = Object;
const nativeSet = Set;
const nativeWeakMap = WeakMap;
const ownDescriptor = Object.getOwnPropertyDescriptor.bind(Object);
const arrayIterator = Object.getPrototypeOf([][Symbol.iterator]()) as object;
const traversalBindings = ([
    [Array, ['isArray', Symbol.species]],
    [Array.prototype, ['constructor', 'every', 'filter', 'some', Symbol.iterator]],
    [arrayIterator, ['next']],
    [Number, ['isFinite']],
    [Object, ['getOwnPropertyDescriptor', 'getOwnPropertyNames', 'getOwnPropertySymbols', 'getPrototypeOf', 'hasOwn', 'keys', 'values']],
    [Set.prototype, ['add', 'delete', 'has']],
    [WeakMap.prototype, ['get', 'has', 'set']],
] as const).flatMap(([owner, keys]) => keys.map(key => {
    const descriptor = ownDescriptor(owner, key)!;
    return { getter: ownDescriptor(descriptor, 'get')?.value as unknown, key, owner, value: ownDescriptor(descriptor, 'value')?.value as unknown };
}));

export function canonicalContinuationJson(value: unknown): string {
    return JSON.stringify(value, (_, entry: unknown) => isRecord(entry)
        ? Object.fromEntries(Object.entries(entry).toSorted(([a], [b]) => compareKeys(a, b)))
        : entry);
}

export function hasNativeContinuationTraversal(): boolean {
    if (Array !== nativeArray || Number !== nativeNumber || Object !== nativeObject || Set !== nativeSet || WeakMap !== nativeWeakMap) return false;
    // eslint-disable-next-line unicorn/no-for-loop -- Reading bindings must not invoke a replaced array method.
    for (let index = 0; index < traversalBindings.length; index++) {
        const { getter, key, owner, value } = traversalBindings[index];
        const current = ownDescriptor(owner, key);
        if (!current || ownDescriptor(current, 'value')?.value !== value || ownDescriptor(current, 'get')?.value !== getter) return false;
    }
    return true;
}

/** Bounds data only; executable roots have a separate known-command budget. */
export function isBoundedContinuationJson(value: unknown, work?: ContinuationWorkBudget, proofs?: OwnedLayoutProofs): boolean {
    const initial = work?.spent ?? 0;
    if (!Number.isSafeInteger(initial) || initial < 0 || initial > MAX_NODES) return false;
    let nodes = 0;
    const ancestors = new Set<unknown>();
    const layouts = proofs && hasNativeContinuationTraversal() ? proofs : undefined;
    const visit = (entry: unknown, depth: number): boolean => {
        if (++nodes + initial > MAX_NODES || depth > MAX_DEPTH) return false;
        if (entry === null || typeof entry === 'boolean') return true;
        if (typeof entry === 'number') return Number.isFinite(entry);
        if (typeof entry === 'string') return entry.length <= MAX_BYTES;
        if (typeof entry !== 'object' || ancestors.has(entry)) return false;
        const layoutProofs = depth === 1 || depth === 2 ? layouts : undefined;
        const proof = layoutProofs?.get(entry);
        if (proof?.depth === depth && proof.descendants <= MAX_NODES - nodes - initial) {
            nodes += proof.descendants;
            return true;
        }
        if (!Array.isArray(entry) && (!isRecord(entry) || Object.getPrototypeOf(entry) !== Object.prototype)) return false;
        if (Object.getOwnPropertySymbols(entry).length > 0) return false;
        const keys = Object.keys(entry);
        if (Array.isArray(entry) && keys.length !== entry.length) return false;
        if (Object.getOwnPropertyNames(entry).length !== keys.length + (Array.isArray(entry) ? 1 : 0)) return false;
        if (keys.some(key => !Object.hasOwn(Object.getOwnPropertyDescriptor(entry, key) ?? {}, 'value'))) return false;
        const values = Array.isArray(entry) ? entry : Object.values(entry).filter(child => child !== undefined);
        if (values.length > MAX_NODES - nodes - initial) return false;
        const start = nodes;
        ancestors.add(entry);
        const valid = values.every(child => visit(child, depth + 1));
        ancestors.delete(entry);
        if (valid && layoutProofs?.has(entry)) layoutProofs.set(entry, { depth, descendants: nodes - start });
        return valid;
    };
    const valid = visit(value, 0) && new TextEncoder().encode(JSON.stringify(value)).length <= MAX_BYTES;
    if (work) work.spent += nodes;
    return valid;
}

export function isCursor(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function parseFlowContinuation(value: unknown, discard: (reason: string) => void = () => {}, work?: ContinuationWorkBudget, proofs?: OwnedLayoutProofs): FlowContinuation | undefined {
    let budget: ContinuationWorkBudget | undefined;
    // Callback audits have a separate budget so admitted data/control geometry stays stable.
    const proof = { spent: work?.proofSpent ?? 0 };
    if (!Number.isSafeInteger(proof.spent) || proof.spent < 0 || proof.spent > MAX_NODES) return;
    try {
        if (!isRecord(value)) return;
        const optional = Object.getOwnPropertyDescriptor(value, 'provenance');
        let primary = value;
        if (optional) {
            primary = Object.create(Object.getPrototypeOf(value) as null | object) as Record<string, unknown>;
            for (const key of Reflect.ownKeys(value)) if (key !== 'provenance') Object.defineProperty(primary, key, Object.getOwnPropertyDescriptor(value, key)!);
        }
        const initialWork = work?.spent ?? 0;
        budget = { spent: initialWork };
        let combined = false;
        if (optional && Object.hasOwn(optional, 'value') && optional.value !== undefined) {
            try { combined = isBoundedContinuationJson(value, budget, proofs); } catch { combined = false; }
        }
        if (!combined) {
            budget = { spent: initialWork };
            if (!isBoundedContinuationJson(primary, budget, proofs)) return;
        }
        const { injectedCommands, nextIndex, replay, runtimeScript, sourceFingerprint } = primary;
        if (!Array.isArray(runtimeScript) || !Array.isArray(injectedCommands)
            || runtimeScript.length + injectedCommands.length > MAX_COMMANDS
            || !isCursor(nextIndex) || nextIndex > runtimeScript.length
            || typeof sourceFingerprint !== 'string' || sourceFingerprint.length === 0) return;
        const replayCommand = isRecord(replay) ? Object.getOwnPropertyDescriptor(replay, 'command')?.value as unknown : undefined;
        const replayKind = isRecord(replay) ? Object.getOwnPropertyDescriptor(replay, 'kind')?.value as unknown : undefined;
        const commands = [...runtimeScript.map(entry => isRecord(entry) ? entry.command : undefined), ...(injectedCommands as unknown[]),
            ...(isRecord(replay) ? [replayCommand] : [])];
        if (!validateCommandBudgets(commands as BaseCommand[], budget)) {
            if (!combined || !optional) return;
            combined = false;
            budget = { spent: initialWork };
            if (!isBoundedContinuationJson(primary, budget, proofs) || !validateCommandBudgets(commands as BaseCommand[], budget)) return;
        }
        const json = JSON.stringify({ injectedCommands, nextIndex, ...(replay ? { replay } : {}), runtimeScript, sourceFingerprint });
        const parsed = JSON.parse(json) as FlowContinuation;
        const optionalJson = combined && optional ? JSON.stringify(optional.value) : undefined;
        const optionalSnapshot: unknown = optionalJson === undefined ? undefined : JSON.parse(optionalJson);
        const revision = SchemaRegistry.revision;
        const schema = SchemaRegistry.getCommandSchema();
        if (!runtimeScript.every(entry => isRuntimeEntry(entry, schema)) || !injectedCommands.every(command => isCommand(command, schema))) return;
        if (replay !== undefined && (!isRecord(replay) || (replayKind !== 'choice' && replayKind !== 'dialogue')
            || !isRecord(replayCommand) || Object.getOwnPropertyDescriptor(replayCommand, 'type')?.value !== replayKind || !isCommand(replayCommand, schema))) return;
        if (optional && (!Object.hasOwn(optional, 'value') || optional.value !== undefined)) {
            if (combined && !sameContinuationJson({ provenance: optionalSnapshot }, optionalPacket(value), proof)) {
                combined = false;
                budget = { spent: initialWork };
                const commands = [...parsed.runtimeScript.map(entry => entry.command), ...parsed.injectedCommands, ...(parsed.replay ? [parsed.replay.command] : [])];
                if (!isBoundedContinuationJson(parsed, budget) || !validateCommandBudgets(commands, budget)) return;
            }
            const metadata = combined ? parseProvenancePacket(optionalSnapshot, parsed) : undefined;
            if (metadata) parsed.provenance = metadata;
            else {
                try { discard('Optional runtime provenance is malformed or exceeds the combined continuation budget; using unknown origins.'); } catch { /* Diagnostics cannot invalidate the primary save. */ }
            }
        }
        if (SchemaRegistry.revision !== revision || !sameContinuationJson(primaryPacket(parsed), primaryPacket(value), proof)) return;
        return parsed;
    } catch {
        return;
    } finally { if (work) { if (budget) work.spent = budget.spent; work.proofSpent = proof.spent; } }
}

export function sourceFingerprint(script: Script, templates: [string, Script][]): string {
    return canonicalContinuationJson([script, templates.toSorted(([a], [b]) => compareKeys(a, b))]);
}

function compareKeys(a: string, b: string): number {
    return a < b ? -1 : (a > b ? 1 : 0);
}

function isCommand(value: unknown, schema: ReturnType<typeof SchemaRegistry.getCommandSchema>): value is BaseCommand {
    const type = isRecord(value) ? Object.getOwnPropertyDescriptor(value, 'type')?.value as unknown : undefined;
    if (typeof type !== 'string' || type.trim().length === 0 || type.length > 128) return false;
    if (!schema.safeParse(value).success) return false;
    return true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRuntimeEntry(value: unknown, schema: ReturnType<typeof SchemaRegistry.getCommandSchema>): value is RuntimeEntry {
    return isRecord(value) && (value.kind === 'injected' || (value.kind === 'original' && isCursor(value.originalIndex))) && isCommand(value.command, schema);
}

function optionalPacket(value: Record<string, unknown>): Record<string, unknown> {
    const packet = {};
    const descriptor = Object.getOwnPropertyDescriptor(value, 'provenance');
    if (descriptor) Object.defineProperty(packet, 'provenance', descriptor);
    return packet;
}


function primaryPacket(value: Record<string, unknown>): Record<string, unknown> {
    const packet = {};
    for (const key of ['injectedCommands', 'nextIndex', 'replay', 'runtimeScript', 'sourceFingerprint']) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (descriptor) Object.defineProperty(packet, key, descriptor);
    }
    return packet;
}
