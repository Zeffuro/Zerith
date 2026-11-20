import type { ContinuationWorkBudget, FlowContinuation } from '../managers/flowContinuation';
import type { AuthoredAddress, BaseCommand, Script } from '../types';
import type { ProvenanceUnit } from './provenancePacket';

import { canonicalContinuationJson, parseFlowContinuation } from '../managers/flowContinuation';
import { SchemaRegistry } from '../schemas';
import { sameContinuationJson } from './continuationContent';
import { unitKey } from './provenancePacket';

export type SourceCatalog = Map<string, { identity: string; script: Script; unit: ProvenanceUnit }>;
export type SourceReader = (unit: ProvenanceUnit) => Script | undefined;

export const primaryIdentity = '$primary-originals';

export function readSourceCatalog(units: ProvenanceUnit[], read: SourceReader, work: ContinuationWorkBudget, primary: FlowContinuation, scene: string): SourceCatalog {
    if (units.length > 32) throw new Error('Too many provenance source units.');
    const revision = SchemaRegistry.revision;
    const catalog: SourceCatalog = new Map();
    for (const unit of units) {
        let script: Script;
        let identity: string;
        if (unit.kind === 'scene' && unit.name === scene) {
            script = [];
            for (const entry of primary.runtimeScript) {
                if (++work.spent > 200_000) throw new Error('Provenance original proof work exceeded.');
                if (entry.kind !== 'original') continue;
                if (entry.originalIndex !== script.length) throw new Error('Primary original indices are not ordered.');
                script.push(entry.command);
            }
            identity = primaryIdentity;
        } else {
            const source = read(unit);
            if (!Array.isArray(source)) throw new Error('Provenance source is unavailable.');
            const valid = parseFlowContinuation({ injectedCommands: source, nextIndex: 0, runtimeScript: [], sourceFingerprint: 'provenance-catalog' }, undefined, work);
            if (!valid) throw new Error('Provenance source is invalid or over budget.');
            script = valid.injectedCommands;
            identity = canonicalContinuationJson(script);
        }
        if (revision !== SchemaRegistry.revision) throw new Error('Provenance source validation changed.');
        catalog.set(unitKey(unit), { identity, script, unit: { ...unit } });
    }
    return catalog;
}

export function readSourceCommand(catalog: SourceCatalog, address: AuthoredAddress, spend: () => void): BaseCommand {
    const unit = catalog.get(unitKey(address.unit));
    if (!unit || address.path.length === 0) throw new Error('Provenance source unit is missing.');
    let commands: unknown = unit.script;
    let offset = 0;
    while (true) {
        spend();
        const index = address.path[offset++];
        if (!Array.isArray(commands) || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) throw new Error('Invalid authored command index.');
        const command: unknown = commands[index];
        if (!record(command) || typeof command.type !== 'string') throw new Error('The authored command no longer exists.');
        if (offset === address.path.length) return command as BaseCommand;
        const key = address.path[offset++];
        if (command.type === 'choice' && key === 'options') {
            const option = address.path[offset++];
            if (!Array.isArray(command.options) || typeof option !== 'number' || !Number.isSafeInteger(option) || option < 0 || address.path[offset++] !== 'commands') throw new Error('Invalid authored choice path.');
            const value: unknown = command.options[option];
            if (!record(value) || !Object.hasOwn(value, 'commands')) throw new Error('The authored choice body is missing.');
            commands = value.commands;
        } else {
            let children: string[] = [];
            if (command.type === 'block') children = ['commands'];
            else if (command.type === 'if') children = ['onTrue', 'onFalse'];
            else if (['for', 'while'].includes(command.type)) children = ['body'];
            if (typeof key !== 'string' || !children.includes(key) || !Object.hasOwn(command, key)) throw new Error('Provenance cannot traverse opaque command payloads.');
            commands = command[key];
        }
    }
}

export function verifySourceCatalog(catalog: SourceCatalog, read: SourceReader, work: ContinuationWorkBudget): void {
    for (const entry of catalog.values()) if (!sameContinuationJson(entry.script, read(entry.unit), work)) throw new Error('Provenance source changed during validation.');
}

function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
