import type { ItemDefinition } from './ItemManager';

import { cloneBoundedJsonData } from '../utils/boundedJsonData';

export type PreparedItemState = Readonly<object>;
type Record = { definitions: object; items: ItemDefinition[]; owner: object };
const prepared = new WeakMap<PreparedItemState, Record>();

export function prepareItemState(owner: object, definitions: object, input: unknown, hasDefinition: (id: string) => boolean, validItem: (item: ItemDefinition) => boolean): PreparedItemState {
    const copy = cloneBoundedJsonData(input, { omitUndefined: true });
    if (!Array.isArray(copy)) throw new TypeError('Item snapshot must be an array.');
    const seen = new Set<string>();
    for (const value of copy) {
        if (!value || typeof value !== 'object' || Array.isArray(value) || !['id', 'name', 'description'].every(key => Object.hasOwn(value, key)) || typeof value.id !== 'string' || !value.id
            || typeof value.name !== 'string' || typeof value.description !== 'string'
            || (Object.hasOwn(value, 'imageUrl') && typeof value.imageUrl !== 'string')) throw new TypeError('Item snapshot contains an invalid item.');
        if (seen.has(value.id) || !hasDefinition(value.id)) throw new Error('Item snapshot contains a duplicate or unknown identity.');
        const validationView = cloneBoundedJsonData(value);
        freezeValidationView(validationView);
        if (!validItem(validationView as unknown as ItemDefinition)) throw new TypeError('Item snapshot contains an invalid item subtype.');
        seen.add(value.id);
    }
    const token = Object.freeze({});
    prepared.set(token, { definitions, items: copy as unknown as ItemDefinition[], owner });
    return token;
}

export function takePreparedItemState(owner: object, definitions: object, token: PreparedItemState, hasDefinition: (id: string) => boolean): ItemDefinition[] {
    const record = prepared.get(token);
    if (!record || record.owner !== owner || record.definitions !== definitions) throw new Error('Item snapshot is foreign or its definitions changed.');
    if (record.items.some(item => !hasDefinition(item.id))) throw new Error('Item snapshot definitions changed.');
    prepared.delete(token);
    return record.items;
}

function freezeValidationView(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    for (const child of Object.values(value)) freezeValidationView(child);
    Object.freeze(value);
}
