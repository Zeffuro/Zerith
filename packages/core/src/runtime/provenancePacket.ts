import type { FlowContinuation } from '../managers/flowContinuation';
import type { CommandProvenance } from '../types';

import { deepClone } from '../utils/deepClone';
import { authoredProvenance } from './commandProvenance';
export type ProvenancePacket = {
    injected: CommandProvenance[];
    occurrence: number;
    replay?: CommandProvenance;
    runtime: ('original' | CommandProvenance)[];
    units: { identity: string; unit: ProvenanceUnit }[];
    version: 1;
};
export type ProvenanceUnit = { kind: 'macro' | 'scene'; name: string };

export function parseProvenancePacket(value: unknown, primary: FlowContinuation): ProvenancePacket | undefined {
    if (!record(value) || !keys(value, ['injected', 'occurrence', 'replay', 'runtime', 'units', 'version']) || value.version !== 1
        || !cursor(value.occurrence) || !Array.isArray(value.units) || value.units.length > 32
        || !Array.isArray(value.runtime) || value.runtime.length !== primary.runtimeScript.length
        || !Array.isArray(value.injected) || value.injected.length !== primary.injectedCommands.length
        || (value.replay === undefined) !== (primary.replay === undefined)) return;
    const knownUnits = new Set<string>();
    for (const entry of value.units) {
        if (!record(entry) || !keys(entry, ['identity', 'unit']) || !unit(entry.unit) || typeof entry.identity !== 'string' || entry.identity.length === 0) return;
        const key = unitKey(entry.unit);
        if (knownUnits.has(key)) return;
        knownUnits.add(key);
    }
    if (value.runtime.some((entry, index) => entry === 'original' && primary.runtimeScript[index].kind !== 'original')) return;
    const entries: unknown[] = [...(value.runtime as unknown[]).filter(entry => entry !== 'original'), ...value.injected as unknown[], ...(value.replay === undefined ? [] : [value.replay])];
    if (!entries.every(entry => provenance(entry))) return;
    return deepClone(value) as ProvenancePacket;
}

export function runtimeProvenance(packet: ProvenancePacket, primary: Pick<FlowContinuation, 'runtimeScript'>, scene: string): CommandProvenance[] {
    return packet.runtime.map((entry, index) => {
        if (entry !== 'original') return entry;
        const original = primary.runtimeScript[index];
        if (original.kind !== 'original') throw new Error('Original provenance marker is misaligned.');
        return authoredProvenance('scene', scene, [original.originalIndex]);
    });
}

export function unitKey(value: ProvenanceUnit): string { return JSON.stringify([value.kind, value.name]); }
function address(value: unknown): boolean {
    return record(value) && keys(value, ['path', 'unit']) && unit(value.unit) && Array.isArray(value.path) && value.path.length > 0 && value.path.length <= 256
        && value.path.every(part => typeof part === 'string' ? part.length > 0 && part.length <= 256 : cursor(part));
}
function cursor(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }
function keys(value: Record<string, unknown>, allowed: string[]): boolean { return Object.keys(value).every(key => allowed.includes(key)); }
function provenance(value: unknown): boolean {
    if (!record(value) || !keys(value, ['frames', 'iterations', 'origin']) || !Array.isArray(value.frames) || value.frames.length > 64
        || !Array.isArray(value.iterations) || value.iterations.length > 64 || !record(value.origin)) return false;
    const origin = value.origin;
    if (origin.kind === 'authored') { if (!keys(origin, ['address', 'kind']) || !address(origin.address)) return false; }
    else if (origin.kind === 'generated') { if (!keys(origin, ['kind', 'owner', 'reason']) || !reason(origin.reason) || (origin.owner !== undefined && !address(origin.owner))) return false; }
    else if (origin.kind !== 'unknown' || !keys(origin, ['kind', 'reason']) || !reason(origin.reason)) return false;
    return value.frames.every(frame => record(frame) && keys(frame, ['callsite', 'id', 'macro']) && cursor(frame.id) && frame.id > 0
        && typeof frame.macro === 'string' && frame.macro.length <= 4096 && (frame.callsite === undefined || address(frame.callsite)))
        && value.iterations.every(iteration => record(iteration) && keys(iteration, ['frame', 'index', 'owner', 'value']) && cursor(iteration.index)
            && (iteration.owner === undefined || address(iteration.owner)) && (iteration.frame === undefined || cursor(iteration.frame))
            && (iteration.value === undefined || (typeof iteration.value === 'number' && Number.isFinite(iteration.value))));
}
function reason(value: unknown): boolean { return typeof value === 'string' && value.length > 0 && value.length <= 4096; }
function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function unit(value: unknown): value is ProvenanceUnit {
    return record(value) && keys(value, ['kind', 'name']) && (value.kind === 'macro' || value.kind === 'scene') && typeof value.name === 'string' && value.name.length <= 4096;
}
