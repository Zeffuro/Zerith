import type { BaseCommand, CommandProvenance } from '../types';
import type { OwnedResource, OwnedVersion } from './ownedContent';
import type { OwnedQueueEntry, OwnedQueueInput } from './ownedQueue';

import { canonicalContinuationJson, isBoundedContinuationJson } from '../managers/flowContinuation';
import { snapshotBoundedJsonData } from '../utils/boundedJsonData';
import { deepClone } from '../utils/deepClone';
import { validateCommandBudgets } from './commandBudgets';
import { authoredProvenance, snapshotProvenance, unknownProvenance } from './commandProvenance';
import { OwnedContentCatalog, snapshotOwnedCommands } from './ownedContent';
import { readSourceCommand } from './provenanceCatalog';
import { unitKey } from './provenancePacket';

type EntryRecord = { catalog: OwnedContentCatalog; commands: number; resource: OwnedResource; work: number };
const entries = new WeakMap<OwnedQueueEntry, EntryRecord>();

export function admittedQueueEntries(catalog: OwnedContentCatalog, input: readonly OwnedQueueInput[]): OwnedQueueEntry[] {
    if (!isBoundedContinuationJson(input)) throw new Error('Owned queue input exceeds aggregate JSON limits.');
    const detached = input.map(entry => ({ command: deepClone(entry.command), dependencies: [...entry.dependencies], provenance: deepClone(entry.provenance) }));
    const commands = snapshotOwnedCommands(detached.map(entry => entry.command));
    return detached.map((entry, index) => {
        if (entry.dependencies.some(version => !catalog.ownsCurrent(version))) throw new Error('Queue unit dependency is foreign or was replaced.');
        return register(catalog, commands[index], snapshotProvenance(entry.provenance), entry.dependencies);
    });
}

export function childOwnedEntries(catalog: OwnedContentCatalog, commands: readonly BaseCommand[], provenance: readonly CommandProvenance[], owner?: OwnedQueueEntry): OwnedQueueEntry[] {
    const work = { spent: 0 };
    if (!isBoundedContinuationJson({ commands, provenance }, work) || !validateCommandBudgets(commands, work)) throw new Error('Dynamic owned command input exceeds aggregate limits.');
    const parent = owner && entries.get(owner)?.catalog === catalog ? owner : undefined;
    return commands.map((command, index) => {
        const supplied = parent && provenance[index] && isBoundedContinuationJson(provenance[index]) ? snapshotProvenance(provenance[index]) : unknownProvenance('external-injection');
        if (parent && supplied.origin.kind === 'authored') {
            const address = supplied.origin.address;
            const current = catalog.version(address.unit);
            const candidates = [...parent.dependencies, ...(current ? [current] : [])].filter(version => catalog.versionKey(version) === unitKey(address.unit));
            for (const version of candidates) {
                try {
                    const script = catalog.readVersion(version);
                    const source = readSourceCommand(new Map([[unitKey(address.unit), { identity: '', script, unit: address.unit }]]), address, () => {});
                    if (source === command) return register(catalog, command, supplied, [...parent.dependencies, version]);
                } catch { /* An old unit may lack the newly selected macro path. */ }
            }
        }
        let owned = snapshotOwnedCommands([command])[0];
        if (parent && supplied.origin.kind === 'generated' && supplied.origin.reason === 'while-continuation' && parent.command.type === 'while') {
            const maximum = Number.isFinite(parent.command.maxIterations) ? Math.max(1, Number(parent.command.maxIterations)) : 10_000;
            const expected: { maxIterations: number } & BaseCommand = { ...parent.command, maxIterations: maximum - 1 };
            const keys = Object.keys(expected);
            if (expected.maxIterations > 0 && keys.length === Object.keys(command).length && keys.every(key => { const descriptor = Object.getOwnPropertyDescriptor(command, key); return descriptor && Object.hasOwn(descriptor, 'value') && descriptor.value === expected[key]; })) owned = Object.freeze(expected);
        }
        const kept = parent && supplied.origin.kind === 'generated' ? supplied : unknownProvenance(parent ? 'unowned-command-source' : 'external-injection');
        return register(catalog, owned, kept, parent?.dependencies ?? []);
    });
}

export function ownedEntryRecord(entry: OwnedQueueEntry, catalog: OwnedContentCatalog): EntryRecord {
    const record = entries.get(entry);
    if (record?.catalog !== catalog) throw new Error('Owned command entry is foreign.');
    return record;
}

export function rootOwnedEntry(catalog: OwnedContentCatalog, version: OwnedVersion, index: number): OwnedQueueEntry {
    const command = catalog.readVersion(version)[index];
    const unit = catalog.unit(version);
    if (!command || !Number.isSafeInteger(index) || index < 0) throw new Error('Owned root index is invalid.');
    return register(catalog, command, authoredProvenance(unit.kind, unit.name, [index]), [version]);
}

export function verifiedOwnedEntry(catalog: OwnedContentCatalog, command: BaseCommand, provenance: CommandProvenance, dependencies: readonly OwnedVersion[]): OwnedQueueEntry {
    if (!isBoundedContinuationJson({ command, provenance })) throw new Error('Imported owned entry exceeds limits.');
    for (const version of dependencies) catalog.versionKey(version);
    const supplied = snapshotProvenance(provenance);
    const origin = supplied.origin;
    const address = origin.kind === 'authored' ? origin.address : (origin.kind === 'generated' ? origin.owner : undefined);
    let source: BaseCommand | undefined;
    if (address) {
        for (const version of dependencies.filter(version => catalog.versionKey(version) === unitKey(address.unit))) {
            try { source = readSourceCommand(new Map([[unitKey(address.unit), { identity: '', script: catalog.readVersion(version), unit: address.unit }]]), address, () => {}); break; } catch { /* A retained unit may have a different path. */ }
        }
    }
    if (origin.kind === 'authored' && source && canonicalContinuationJson(source) === canonicalContinuationJson(command)) return register(catalog, source, supplied, dependencies);
    let owned = snapshotOwnedCommands([command])[0];
    if (origin.kind === 'generated' && origin.reason === 'while-continuation' && source?.type === 'while') {
        const iteration = supplied.iterations.at(-1)?.index;
        const maximum = Number.isFinite(source.maxIterations) ? Math.max(1, Number(source.maxIterations)) : 10_000;
        if (iteration !== undefined) {
            const expected = { ...source, maxIterations: maximum - iteration - 1 };
            if (expected.maxIterations > 0 && canonicalContinuationJson(expected) === canonicalContinuationJson(command)) owned = Object.freeze(expected);
        }
    }
    return register(catalog, owned, supplied, dependencies);
}


function register(catalog: OwnedContentCatalog, command: BaseCommand, provenance: CommandProvenance, dependencies: readonly OwnedVersion[]): OwnedQueueEntry {
    const value = { command, provenance };
    const measured = snapshotBoundedJsonData(value, { bytes: 8 * 1024 * 1024, nodes: 400_000 });
    const control = { spent: 0 };
    const executable = validateCommandBudgets([command], control);
    if (!executable) throw new Error('Owned executable command budget exceeded.');
    const entry = Object.freeze({ command, dependencies: Object.freeze([...new Set(dependencies)]), provenance });
    entries.set(entry, Object.freeze({ catalog, commands: executable.commandCount,
        resource: Object.freeze({ bytes: measured.logicalBytes, token: Object.freeze({}) }), work: measured.nodes + control.spent }));
    return entry;
}
