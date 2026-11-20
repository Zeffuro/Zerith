import type { ContinuationWorkBudget, FlowContinuation } from '../managers/flowContinuation';
import type { AuthoredAddress, BaseCommand, CommandProvenance, ExecutionIteration } from '../types';
import type { SourceCatalog, SourceReader } from './provenanceCatalog';
import type { ProvenancePacket, ProvenanceUnit } from './provenancePacket';

import { canonicalContinuationJson, parseFlowContinuation } from '../managers/flowContinuation';
import { SchemaRegistry } from '../schemas';
import { deepClone } from '../utils/deepClone';
import { planForLoop } from '../utils/forLoopPlan';
import { primaryIdentity, readSourceCatalog, readSourceCommand, verifySourceCatalog } from './provenanceCatalog';
import { unitKey } from './provenancePacket';

type Reporter = (reason: string) => void;
type Sources = { injected: CommandProvenance[]; replay?: CommandProvenance; runtime: CommandProvenance[] };
export function captureProvenancePacket(primary: FlowContinuation, sources: Sources, occurrence: number, scene: string, read: SourceReader, discard: Reporter): ProvenancePacket | undefined {
    try {
        const revision = SchemaRegistry.revision;
        const work = { spent: 0 };
        const packet: ProvenancePacket = { ...sources, occurrence, runtime: sources.runtime.map((entry, index) => primary.runtimeScript[index]?.kind === 'original' ? 'original' : entry), units: [], version: 1 };
        const units = referencedUnits(packet, scene, () => spend(work));
        const currentScene = (unit: ProvenanceUnit) => unit.kind === 'scene' && unit.name === scene;
        const catalog = readSourceCatalog(units.filter(unit => !currentScene(unit)), read, work, primary, scene);
        packet.units = units.map(unit => ({ identity: currentScene(unit) ? primaryIdentity : catalog.get(unitKey(unit))!.identity, unit }));
        const parsed = parseFlowContinuation({ ...primary, provenance: packet }, discard, work);
        if (!parsed?.provenance || revision !== SchemaRegistry.revision) throw new Error('Combined provenance packet is unavailable or schemas changed.');
        for (const [key, value] of readSourceCatalog(units.filter(unit => currentScene(unit)), read, work, parsed, scene)) catalog.set(key, value);
        return validate(parsed, parsed.provenance, scene, catalog, read, work);
    } catch (error) { report(discard, `Runtime provenance capture discarded: ${String(error)}`); }
}

export function validateParsedProvenancePacket(primary: FlowContinuation, scene: string, read: SourceReader, work: ContinuationWorkBudget): ProvenancePacket {
    const packet = primary.provenance;
    if (!packet) throw new Error('Parsed provenance is unavailable.');
    const catalog = readSourceCatalog(packet.units.map(entry => entry.unit), read, work, primary, scene);
    return validate(primary, packet, scene, catalog, read, work);
}

export function validateProvenancePacket(primary: FlowContinuation, scene: string, read: SourceReader, discard: Reporter): ProvenancePacket | undefined {
    const packet = primary.provenance;
    if (!packet) return;
    try {
        const revision = SchemaRegistry.revision;
        const work = { spent: 0 };
        const owned = parseFlowContinuation(primary, discard, work);
        if (!owned?.provenance || revision !== SchemaRegistry.revision) throw new Error('Combined provenance restore budget exceeded or schemas changed.');
        return validateParsedProvenancePacket(owned, scene, read, work);
    } catch (error) { report(discard, `Runtime provenance restore discarded: ${String(error)}`); }
}

function checkGenerated(command: BaseCommand, provenance: CommandProvenance, owner: BaseCommand): void {
    const origin = provenance.origin;
    if (origin.kind !== 'generated') return;
    const iteration = provenance.iterations.at(-1);
    if (!iteration?.owner || canonicalContinuationJson(iteration.owner) !== canonicalContinuationJson(origin.owner)) throw new Error('Generated control has the wrong iteration owner.');
    if (origin.reason === 'for-iterator' && owner.type === 'for') {
        const expected = { key: owner.iterator ?? 'i', type: 'set', value: iteration.value };
        if (canonicalContinuationJson(command) === canonicalContinuationJson(expected)) return;
    }
    if (origin.reason === 'while-continuation' && owner.type === 'while') {
        const maximum = Number.isFinite(owner.maxIterations) ? Math.max(1, Number(owner.maxIterations)) : 10_000;
        const expected = { ...owner, maxIterations: maximum - iteration.index - 1 };
        if (expected.maxIterations > 0 && canonicalContinuationJson(command) === canonicalContinuationJson(expected)) return;
    }
    throw new Error('Generated control does not match its authored owner.');
}

function checkIterations(provenance: CommandProvenance, commandAt: (address: AuthoredAddress) => BaseCommand, values: Map<string, number[]>, work: ContinuationWorkBudget): void {
    const origin = provenance.origin;
    const target = origin.kind === 'authored' ? origin.address : (origin.kind === 'generated' ? origin.owner : undefined);
    const targets = [...provenance.frames.flatMap(frame => frame.callsite ? [frame.callsite] : []), ...(target ? [target] : [])];
    let previous: ExecutionIteration | undefined;
    let previousFrame = -1;
    for (const iteration of provenance.iterations) {
        spend(work);
        if (!iteration.owner) throw new Error('Loop provenance lacks an authored owner.');
        const frameIndex = iteration.frame === undefined ? -1 : provenance.frames.findIndex(frame => frame.id === iteration.frame && frame.macro === iteration.owner!.unit.name);
        if (iteration.owner.unit.kind === 'macro' ? frameIndex < 0 : iteration.frame !== undefined) throw new Error('Loop invocation frame is invalid.');
        if (frameIndex < previousFrame || (previous && frameIndex === previousFrame && !descendant(previous.owner!, iteration.owner))) throw new Error('Loop ancestry is not nested.');
        const control = origin.kind === 'generated' && target && sameAddress(target, iteration.owner);
        if (!control && !targets.some(address => descendant(iteration.owner!, address))) throw new Error('Loop owner is unrelated to the occurrence.');
        const command = commandAt(iteration.owner);
        if (command.type === 'for') {
            const key = canonicalContinuationJson(iteration.owner);
            let range = values.get(key);
            if (!range) {
                const plan = planForLoop({ from: command.from, step: command.step, to: command.to }, Array.isArray(command.body) ? command.body.length : 0, () => { spend(work); return true; });
                range = [];
                let value = plan.from;
                for (let index = 0; index < plan.iterations; index++) { spend(work); range.push(value); value += plan.step; }
                values.set(key, range);
            }
            if (iteration.index >= range.length || range[iteration.index] !== iteration.value) throw new Error('Saved for iteration is invalid.');
        } else if (command.type === 'while') {
            const maximum = Number.isFinite(command.maxIterations) ? Math.max(1, Number(command.maxIterations)) : 10_000;
            if (iteration.index >= maximum || iteration.value !== undefined) throw new Error('Saved while iteration is invalid.');
        } else throw new Error('The iteration owner is not a known loop.');
        previous = iteration; previousFrame = frameIndex;
    }
}

function descendant(owner: AuthoredAddress, child: AuthoredAddress): boolean {
    return unitKey(owner.unit) === unitKey(child.unit) && owner.path.every((part, index) => part === child.path[index]) && child.path[owner.path.length] === 'body';
}

function referencedUnits(packet: ProvenancePacket, scene: string, spend: () => void): ProvenanceUnit[] {
    const units = new Map<string, ProvenanceUnit>();
    const add = (address: AuthoredAddress | undefined) => { spend(); if (address) units.set(unitKey(address.unit), { ...address.unit }); };
    if (packet.runtime.includes('original')) units.set(unitKey({ kind: 'scene', name: scene }), { kind: 'scene', name: scene });
    for (const provenance of [...packet.runtime.filter(entry => entry !== 'original'), ...packet.injected, ...(packet.replay ? [packet.replay] : [])]) {
        const origin = provenance.origin;
        add(origin.kind === 'authored' ? origin.address : (origin.kind === 'generated' ? origin.owner : undefined));
        for (const frame of provenance.frames) { add(frame.callsite); units.set(unitKey({ kind: 'macro', name: frame.macro }), { kind: 'macro', name: frame.macro }); }
        for (const iteration of provenance.iterations) add(iteration.owner);
    }
    return [...units.values()];
}

function report(discard: Reporter, reason: string): void { try { discard(reason); } catch { /* Optional diagnostics must not block a valid save. */ } }
function sameAddress(left: AuthoredAddress, right: AuthoredAddress): boolean { return canonicalContinuationJson(left) === canonicalContinuationJson(right); }
function spend(work: ContinuationWorkBudget): void { if (++work.spent > 200_000) throw new Error('Provenance validation work exceeded.'); }
function validate(primary: FlowContinuation, packet: ProvenancePacket, scene: string, catalog: SourceCatalog, read: SourceReader, work: ContinuationWorkBudget): ProvenancePacket {
    const revision = SchemaRegistry.revision;
    const units = referencedUnits(packet, scene, () => spend(work));
    if (units.length !== packet.units.length || units.some(unit => !catalog.has(unitKey(unit)))) throw new Error('Provenance unit inventory does not match its entries.');
    for (const entry of packet.units) if (catalog.get(unitKey(entry.unit))?.identity !== entry.identity) throw new Error('Referenced authored content changed.');
    const frames = new Map<number, string>();
    const loopValues = new Map<string, number[]>();
    const commandAt = (address: AuthoredAddress) => readSourceCommand(catalog, address, () => spend(work));
    const check = (provenance: CommandProvenance, command: BaseCommand) => {
        spend(work);
        let parent = 0;
        for (const [index, frame] of provenance.frames.entries()) {
            if (frame.id <= parent || frame.id > packet.occurrence) throw new Error('Invalid or cyclic provenance frame ancestry.');
            const definition = canonicalContinuationJson([parent, frame]);
            if (frames.has(frame.id) && frames.get(frame.id) !== definition) throw new Error('A provenance frame has conflicting definitions.');
            frames.set(frame.id, definition);
            if (frame.callsite) {
                const call = commandAt(frame.callsite);
                if (call.type !== 'call' || call.name !== frame.macro
                    || (index === 0 ? frame.callsite.unit.kind !== 'scene' : frame.callsite.unit.kind !== 'macro' || frame.callsite.unit.name !== provenance.frames[index - 1].macro)) throw new Error('Invalid provenance macro call link.');
            } else if (index !== 0) throw new Error('A nested macro callsite is missing.');
            parent = frame.id;
        }
        const origin = provenance.origin;
        const owner = origin.kind === 'authored' ? origin.address : (origin.kind === 'generated' ? origin.owner : undefined);
        if (owner && (owner.unit.kind === 'macro' ? provenance.frames.at(-1)?.macro !== owner.unit.name : provenance.frames.length > 0)) throw new Error('Authored unit and macro ancestry disagree.');
        checkIterations(provenance, commandAt, loopValues, work);
        if (origin.kind === 'authored') {
            if (canonicalContinuationJson(commandAt(origin.address)) !== canonicalContinuationJson(command)) throw new Error('Authored command does not match the saved occurrence.');
        } else if (origin.kind === 'generated') {
            if (!origin.owner) throw new Error('A generated command has no verified owner.');
            checkGenerated(command, provenance, commandAt(origin.owner));
        }
    };
    for (const [index, entry] of primary.runtimeScript.entries()) {
        const provenance = packet.runtime[index];
        if (provenance === 'original') {
            if (entry.kind !== 'original') throw new Error('Original provenance marker is misaligned.');
            continue;
        }
        if (entry.kind === 'original') {
            const expected = { address: { path: [entry.originalIndex], unit: { kind: 'scene', name: scene } }, kind: 'authored' };
            if (canonicalContinuationJson(provenance.origin) !== canonicalContinuationJson(expected) || provenance.frames.length > 0 || provenance.iterations.length > 0) throw new Error('Runtime original provenance has the wrong scene index.');
        }
        check(provenance, entry.command);
    }
    for (const [index, command] of primary.injectedCommands.entries()) check(packet.injected[index], command);
    if (primary.replay && packet.replay) check(packet.replay, primary.replay.command);
    verifySourceCatalog(catalog, read, work);
    if (revision !== SchemaRegistry.revision) throw new Error('Command schemas changed during provenance validation.');
    return deepClone(packet);
}
