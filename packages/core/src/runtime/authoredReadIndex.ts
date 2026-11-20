import type { BaseCommand } from '../types';
import type { AuthoredReadReference } from './authoredReadReference';
import type { OwnedVersion } from './ownedContent';
import type { OwnedQueueEntry } from './ownedQueue';

import { commandChildKeys } from '../source/commandStructure';
import { normalizeAuthoredReadReference } from './authoredReadReference';
import { OwnedContentCatalog } from './ownedContent';
import { ownedEntryRecord } from './ownedEntry';

type Location = { command: BaseCommand; path: readonly (number | string)[] };
const indices = new WeakMap<OwnedVersion, { catalog: OwnedContentCatalog; locations?: Map<string, Location | undefined> }>();
const readVersion = Reflect.get(OwnedContentCatalog.prototype, 'readVersion');
const readUnit = Reflect.get(OwnedContentCatalog.prototype, 'unit');
const currentVersion = Reflect.get(OwnedContentCatalog.prototype, 'version');
const ownsVersion = Reflect.get(OwnedContentCatalog.prototype, 'ownsCurrent');

export function readIndexedAuthoredIdentity(catalog: OwnedContentCatalog, entry: OwnedQueueEntry): AuthoredReadReference | undefined {
    ownedEntryRecord(entry, catalog);
    const origin = entry.provenance.origin;
    if (origin.kind !== 'authored') return;
    const version = currentVersion.call(catalog, origin.address.unit);
    if (!version || !entry.dependencies.includes(version) || !ownsVersion.call(catalog, version)) return;
    const unit = readUnit.call(catalog, version);
    const reference = normalizeAuthoredReadReference({ lineId: own(entry.command, 'lineId'), unit });
    if (!reference) return;
    let record = indices.get(version);
    if (!record) { record = { catalog, locations: indexUnit(readVersion.call(catalog, version)) }; indices.set(version, record); }
    if (record.catalog !== catalog) return;
    const location = record.locations?.get(reference.lineId);
    if (!location || location.command !== entry.command || location.path.length !== origin.address.path.length
        || !location.path.every((part, index) => part === origin.address.path[index])) return;
    return reference;
}

function indexUnit(script: unknown): Map<string, Location | undefined> | undefined {
    const locations = new Map<string, Location | undefined>();
    const active = new Set<object>();
    let commands = 0;
    const visit = (array: unknown, path: readonly (number | string)[], depth: number): void => {
        if (!Array.isArray(array) || active.has(array) || depth > 64 || path.length > 256) throw new Error('Authored identity index is unavailable.');
        active.add(array);
        for (let index = 0; index < array.length; index++) {
            if (++commands > 100_000) throw new Error('Authored identity index exceeds its work limit.');
            const command = own(array, String(index));
            const location = [...path, index], type = own(command, 'type');
            if (typeof type !== 'string') throw new Error('Authored command type is unavailable.');
            if (type === 'dialogue') {
                const raw = own(command, 'lineId');
                const id = typeof raw === 'string' ? raw.trim() : '';
                if (id && id.length <= 512) locations.set(id, locations.has(id) ? undefined : { command: command as BaseCommand, path: Object.freeze(location) });
            }
            for (const key of commandChildKeys(type)) {
                const value = own(command, key);
                if (value !== undefined) visit(value, [...location, key], depth + 1);
            }
            if (type === 'choice') {
                const options = own(command, 'options');
                if (options !== undefined && !Array.isArray(options)) throw new Error('Authored choice options are unavailable.');
                if (Array.isArray(options)) for (let option = 0; option < options.length; option++) {
                    if (++commands > 100_000) throw new Error('Authored identity index exceeds its work limit.');
                    const children = own(own(options, String(option)), 'commands');
                    if (children !== undefined) visit(children, [...location, 'options', option, 'commands'], depth + 1);
                }
            }
        }
        active.delete(array);
    };
    try { visit(script, [], 0); return locations; } catch { return; }
}

function own(value: unknown, key: string): unknown {
    if (!value || typeof value !== 'object') return;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new Error('Authored identity index cannot read accessors.');
    return descriptor?.value;
}
