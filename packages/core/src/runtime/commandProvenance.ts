import type { IFlowManager } from '../interfaces/managers';
import type { AuthoredAddress, BaseCommand, CommandInvocation, CommandProvenance, ExecutionContext, ExecutionIteration } from '../types';

const maximumAncestry = 64;
const maximumPath = 256;

export function authoredProvenance(kind: 'macro' | 'scene', name: string, path: readonly (number | string)[]): CommandProvenance {
    if (path.length > maximumPath) return unknownProvenance('provenance-limit');
    return freeze({ frames: [], iterations: [], origin: { address: address(kind, name, path), kind: 'authored' } });
}

export function childProvenance(context: ExecutionContext, collection: readonly (number | string)[], index: number, iterations = context.provenance.iterations): CommandProvenance {
    const origin = context.provenance.origin;
    const owner = origin.kind === 'authored' ? origin.address : (origin.kind === 'generated' && origin.reason === 'while-continuation' ? origin.owner : undefined);
    if (!owner || owner.path.length + collection.length + 1 > maximumPath) return unknownProvenance('unavailable-parent');
    return freeze({ frames: context.provenance.frames, iterations,
        origin: { address: address(owner.unit.kind, owner.unit.name, [...owner.path, ...collection, index]), kind: 'authored' } });
}

export function generatedInvocation(context: ExecutionContext | undefined, reason: string): CommandInvocation | undefined {
    return context ? { owner: context, provenance: generatedProvenance(context, reason) } : undefined;
}

export function generatedProvenance(context: ExecutionContext, reason: string, iterations = context.provenance.iterations): CommandProvenance {
    const owner = ownerAddress(context);
    return freeze({ frames: context.provenance.frames, iterations, origin: { kind: 'generated', ...(owner ? { owner } : {}), reason } });
}

export function injectChildren(flow: IFlowManager, commands: BaseCommand[], context: ExecutionContext | undefined, collection: readonly (number | string)[]): void {
    if (!context) { flow.injectCommands(commands); return; }
    flow.injectCommands(commands, { entries: commands.map((_command, index) => childProvenance(context, collection, index)), owner: context });
}

export function loopIterations(context: ExecutionContext, index: number, value?: number): readonly ExecutionIteration[] {
    const owner = ownerAddress(context);
    const origin = context.provenance.origin;
    const previous = origin.kind === 'generated' && origin.reason === 'while-continuation'
        ? context.provenance.iterations.slice(0, -1) : context.provenance.iterations;
    const frame = owner?.unit.kind === 'macro' ? context.provenance.frames.at(-1)?.id : undefined;
    return [...previous, { ...(frame === undefined ? {} : { frame }), index, ...(owner ? { owner } : {}), ...(value === undefined ? {} : { value }) }];
}

export function macroProvenance(context: ExecutionContext, macro: string, index: number): CommandProvenance {
    const origin = context.provenance.origin;
    const callsite = origin.kind === 'authored' ? origin.address : undefined;
    return freeze({ frames: [...context.provenance.frames, { ...(callsite ? { callsite } : {}), id: context.occurrence, macro }], iterations: context.provenance.iterations,
        origin: { address: address('macro', macro, [index]), kind: 'authored' } });
}

export async function runGeneratedCommand(flow: IFlowManager, command: BaseCommand, context: ExecutionContext | undefined, reason: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    const invocation = generatedInvocation(context, reason);
    if (signal) await flow.runCommand(command, { ...(invocation ?? { provenance: unknownProvenance(reason) }), signal });
    else await (invocation ? flow.runCommand(command, invocation) : flow.runCommand(command));
}

export function snapshotProvenance(value: CommandProvenance): CommandProvenance {
    try {
        if (value.frames.length > maximumAncestry || value.iterations.length > maximumAncestry) return unknownProvenance('provenance-limit');
        const origin = value.origin;
        let copied: CommandProvenance['origin'];
        if (origin.kind === 'authored') copied = { address: copyAddress(origin.address), kind: 'authored' };
        else if (origin.kind === 'generated') copied = { kind: 'generated', ...(origin.owner ? { owner: copyAddress(origin.owner) } : {}), reason: boundedName(origin.reason) };
        else copied = { kind: 'unknown', reason: boundedName(origin.reason) };
        return freeze({ frames: value.frames.map(frame => {
            if (!Number.isSafeInteger(frame.id) || frame.id < 0) throw new Error('Invalid frame.');
            return { ...(frame.callsite ? { callsite: copyAddress(frame.callsite) } : {}), id: frame.id, macro: boundedName(frame.macro) };
        }), iterations: value.iterations.map(iteration => {
            if ((iteration.frame !== undefined && (!Number.isSafeInteger(iteration.frame) || iteration.frame <= 0))
                || !Number.isSafeInteger(iteration.index) || iteration.index < 0 || (iteration.value !== undefined && !Number.isFinite(iteration.value))) throw new Error('Invalid iteration.');
            return { ...(iteration.frame === undefined ? {} : { frame: iteration.frame }), index: iteration.index, ...(iteration.owner ? { owner: copyAddress(iteration.owner) } : {}), ...(iteration.value === undefined ? {} : { value: iteration.value }) };
        }), origin: copied });
    } catch { return unknownProvenance('invalid-provenance'); }
}

export function unknownProvenance(reason: string): CommandProvenance {
    return freeze({ frames: [], iterations: [], origin: { kind: 'unknown', reason } });
}

function address(kind: 'macro' | 'scene', name: string, path: readonly (number | string)[]): AuthoredAddress {
    return Object.freeze({ path: Object.freeze([...path]), unit: Object.freeze({ kind, name }) });
}

function boundedName(value: string): string {
    if (typeof value !== 'string' || value.length > 4096) throw new Error('Invalid provenance name.');
    return value;
}

function copyAddress(value: AuthoredAddress): AuthoredAddress {
    if (!['macro', 'scene'].includes(value.unit.kind) || !Array.isArray(value.path) || value.path.length > maximumPath
        || value.path.some(part => typeof part === 'string' ? part.length > 256 : !Number.isSafeInteger(part) || part < 0)) throw new Error('Invalid provenance address.');
    return address(value.unit.kind, boundedName(value.unit.name), value.path);
}

function freeze(value: CommandProvenance): CommandProvenance {
    if (value.frames.length > maximumAncestry || value.iterations.length > maximumAncestry) return unknownProvenance('provenance-limit');
    const frames = Object.freeze(value.frames.map(frame => Object.freeze({ ...frame })));
    const iterations = Object.freeze(value.iterations.map(iteration => Object.freeze({ ...iteration })));
    return Object.freeze({ frames, iterations, origin: Object.freeze({ ...value.origin }) });
}

function ownerAddress(context: ExecutionContext): AuthoredAddress | undefined {
    const origin = context.provenance.origin;
    if (origin.kind === 'authored') return origin.address;
    return origin.kind === 'generated' ? origin.owner : undefined;
}
