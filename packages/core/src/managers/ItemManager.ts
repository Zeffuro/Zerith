import type { EvidenceItem } from './EvidenceManager';

import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { narrativeDataCurrent, snapshotNarrativeData } from '../runtime/narrativeRestoreData';
import { registerNarrativeItems } from '../runtime/narrativeRestoreRegistry';
import { cloneBoundedJsonData } from '../utils/boundedJsonData';
import { type PreparedItemState, prepareItemState, takePreparedItemState } from './itemState';

export interface ItemDefinition {
    [key: string]: unknown;
    description: string;
    id: string;
    imageUrl?: string;
    name: string;
}

const itemMapEntries = Reflect.get(Map.prototype, 'entries');
const itemMapHas = Reflect.get(Map.prototype, 'has');
const itemMapGet = Reflect.get(Map.prototype, 'get');
const NarrativeMap = Map;

export class ItemManager<T extends ItemDefinition = ItemDefinition> {
    protected definitions: Map<string, T> = new Map();
    protected items: Map<string, T> = new Map();
    #definitionVersion: object = Object.freeze({});

    constructor() {
        registerNarrativeItems(this, {
            adopt: map => { this.items = map as unknown as Map<string, T>; },
            capture: () => {
                const fields = captureRestoreFields(this, ['definitions', 'items']);
                const version = this.#definitionVersion;
                const definitions = [...itemMapEntries.call(this.definitions)] as [string, T][];
                const tableCurrent = () => { const current = [...itemMapEntries.call(this.definitions)] as [string, T][]; return current.length === definitions.length && definitions.every(([id, value], index) => current[index][0] === id && current[index][1] === value); };
                const currentItems = () => [...itemMapEntries.call(this.items)] as [string, T][];
                const snapshot = snapshotNarrativeData(currentItems());
                if (snapshot.some(([id, item]) => item.id !== id)) throw new Error('Item identity does not match membership.');
                const identity = () => fields() && version === this.#definitionVersion && tableCurrent();
                return { current: () => identity() && narrativeDataCurrent(snapshot, currentItems()), identity };
            },
            legacy: ids => {
                const diagnostics: string[] = [], restored: EvidenceItem[] = [], selected: [string, unknown][] = [];
                for (const id of new Set(ids)) {
                    const definition = itemMapGet.call(this.definitions, id) as T | undefined;
                    if (!definition) { if (diagnostics.length < 64) diagnostics.push(`Unknown legacy inventory identity '${id.slice(0, 512)}' was omitted.`); continue; }
                    const copy = snapshotNarrativeData(definition); if (copy.id !== id) throw new Error('Legacy definition identity changed.'); selected.push([id, copy]); restored.push(copy as unknown as EvidenceItem);
                }
                return { current: () => selected.every(([id, expected]) => narrativeDataCurrent(expected, itemMapGet.call(this.definitions, id))), diagnostics, items: restored };
            },
            membership: ids => ids.every(id => itemMapHas.call(this.definitions, id)),
            read: () => snapshotNarrativeData(([...itemMapEntries.call(this.items)] as [string, T][]).map(([, item]) => item)) as unknown as EvidenceItem[],
            stage: input => {
                const values = snapshotNarrativeData(input);
                if (values.some(item => !item || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string' || typeof item.description !== 'string'
                    || (item.type !== 'evidence' && item.type !== 'profile') || !itemMapHas.call(this.definitions, item.id))) throw new Error('Narrative inventory definition or subtype is invalid.');
                return new NarrativeMap(values.map(item => [item.id, item]));
            },
        });
    }

    public add(id: string): boolean {
        const definition = this.definitions.get(id);
        if (!definition) {
            console.warn(`[ItemManager] Unknown item id: '${id}'`);
            return false;
        }
        this.items.set(id, { ...definition });
        return true;
    }

    public captureState(): T[] {
        const entries = [...this.items.entries()];
        const snapshot = cloneBoundedJsonData(entries.map(([, item]) => item), { omitUndefined: true }) as unknown as T[];
        if (snapshot.some((item, index) => item.id !== entries[index][0])) throw new Error('Item identity does not match its inventory membership.');
        return snapshot;
    }

    public clear() {
        this.items.clear();
    }

    public commitStateRestore(prepared: PreparedItemState): void {
        const items = takePreparedItemState(this, this.#definitionVersion, prepared, id => this.definitions.has(id));
        this.items = new Map(items.map(item => [item.id, item as T]));
    }

    public deserialize(ids: string[]) {
        this.items.clear();
        for (const id of ids) this.add(id);
    }

    public get(id: string): T | undefined {
        return this.items.get(id);
    }

    public getAll(): T[] {
        return [...this.items.values()];
    }

    public has(id: string): boolean {
        return this.items.has(id);
    }

    public loadDefinitions(defs: Record<string, Omit<T, 'id'>>) {
        this.#definitionVersion = Object.freeze({});
        this.definitions.clear();
        try {
            for (const [id, definition] of Object.entries(defs)) this.definitions.set(id, { ...definition, id } as T);
        } finally { this.#definitionVersion = Object.freeze({}); }
    }

    public prepareStateRestore(input: unknown): PreparedItemState {
        const version = this.#definitionVersion;
        const prepared = prepareItemState(this, version, input, id => this.definitions.has(id), item => this.isValidStateItem(item));
        if (this.#definitionVersion !== version) throw new Error('Item definitions changed during snapshot preparation.');
        return prepared;
    }

    public remove(id: string): boolean {
        return this.items.delete(id);
    }

    public serialize(): string[] {
        return [...this.items.keys()];
    }

    public update(id: string, changes: Partial<Omit<T, 'id'>>) {
        const item = this.items.get(id);
        if (item) {
            if (Object.hasOwn(changes, 'id')) throw new TypeError('Item identity cannot be changed.');
            const descriptors = Object.getOwnPropertyDescriptors(changes);
            if (Reflect.ownKeys(descriptors).some(key => !('value' in descriptors[key as keyof typeof descriptors]))) throw new TypeError('Item changes must contain data properties.');
            for (const key of Reflect.ownKeys(descriptors)) {
                if (!descriptors[key as keyof typeof descriptors].enumerable) continue;
                const current = Object.getOwnPropertyDescriptor(item, key);
                if (current?.configurable === false || (!current && !Object.isExtensible(item))) throw new TypeError('Item fields cannot be updated.');
            }
            for (const key of Reflect.ownKeys(descriptors)) {
                const descriptor = descriptors[key as keyof typeof descriptors];
                if (descriptor.enumerable) Object.defineProperty(item, key, { configurable: true, enumerable: true, value: descriptor.value, writable: true });
            }
        }
    }

    protected isValidStateItem(item: ItemDefinition): boolean {
        return typeof item.id === 'string' && item.id.length > 0;
    }
}
