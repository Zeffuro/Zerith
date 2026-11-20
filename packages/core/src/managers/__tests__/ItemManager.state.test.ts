import { describe, expect, it, vi } from 'vitest';

import { EvidenceManager } from '../EvidenceManager';
import { ItemManager } from '../ItemManager';

function fixture() {
    const manager = new ItemManager();
    manager.loadDefinitions({ letter: { description: 'A letter', name: 'Letter', opened: false } });
    manager.add('letter');
    return manager;
}

describe('full item payload snapshots', () => {
    it('refuses caller-mutated item identity instead of changing inventory membership', () => {
        const manager = fixture();
        manager.loadDefinitions({ letter: { description: 'Letter', name: 'Letter' }, other: { description: 'Other', name: 'Other' } });
        manager.get('letter')!.id = 'other';
        expect(() => manager.captureState()).toThrow('inventory membership');
        expect(manager.serialize()).toEqual(['letter']);
    });
    it('never exposes the prepared graph through overridable subtype validators', () => {
        class RetainingValidator extends ItemManager {
            retained?: object;
            protected override isValidStateItem(item: import('../ItemManager').ItemDefinition): boolean {
                this.retained = item;
                return true;
            }
        }
        const manager = new RetainingValidator();
        manager.loadDefinitions({ letter: { description: 'A letter', name: 'Letter' } });
        manager.add('letter');
        manager.update('letter', { nested: { value: 1 } });
        const prepared = manager.prepareStateRestore(manager.captureState());
        expect(() => Object.defineProperty(manager.retained, 'name', { value: 17 })).toThrow();
        const nested = Object.getOwnPropertyDescriptor(manager.retained, 'nested')!.value as object;
        expect(() => Object.defineProperty(nested, 'value', { value: 9 })).toThrow();
        manager.commitStateRestore(prepared);
        expect(manager.get('letter')).toMatchObject({ name: 'Letter', nested: { value: 1 } });
        manager.update('letter', { name: 'Still mutable' });
        expect(manager.get('letter')?.name).toBe('Still mutable');
    });
    it('checks current definition membership again before committing prepared state', () => {
        class MutableDefinitions extends ItemManager {
            retire(id: string) { this.definitions.delete(id); }
        }
        const manager = new MutableDefinitions();
        manager.loadDefinitions({ letter: { description: 'A letter', name: 'Letter' } });
        manager.add('letter');
        const original = manager.get('letter');
        const prepared = manager.prepareStateRestore(manager.captureState());
        manager.retire('letter');
        expect(() => manager.commitStateRestore(prepared)).toThrow('definitions changed');
        expect(manager.get('letter')).toBe(original);
    });

    it('validates evidence subtype before adopting an untrusted payload', () => {
        const manager = new EvidenceManager();
        manager.loadDefinitions({ letter: { description: 'A letter', name: 'Letter', type: 'evidence' } });
        manager.add('letter');
        const original = manager.get('letter');
        for (const type of [undefined, 'plugin', 0]) {
            expect(() => manager.prepareStateRestore([{ description: '', id: 'letter', name: '', type }])).toThrow('subtype');
            expect(manager.get('letter')).toBe(original);
        }
        const prepared = manager.prepareStateRestore([{ description: '', id: 'letter', name: '', type: 'profile' }]);
        manager.commitStateRestore(prepared);
        expect(manager.getProfiles()).toHaveLength(1);
    });
    it('preserves special own keys while updating without inherited setters', () => {
        const manager = fixture();
        manager.update('letter', JSON.parse('{"__proto__":{"kept":true},"constructor":"own"}') as Record<string, unknown>);
        const item = manager.get('letter')!;
        expect(Object.getPrototypeOf(item)).toBe(Object.prototype);
        expect(Object.hasOwn(item, '__proto__')).toBe(true);
        expect(item.__proto__).toEqual({ kept: true });
        expect(item.constructor).toBe('own');
    });

    it('restores changed item fields and membership without aliasing caller snapshots', () => {
        const manager = fixture();
        manager.update('letter', { details: { count: 2 }, opened: true });
        const snapshot = manager.captureState();
        const prepared = manager.prepareStateRestore(snapshot);
        (snapshot[0].details as { count: number }).count = 9;
        manager.clear();
        manager.commitStateRestore(prepared);
        expect(manager.get('letter')).toMatchObject({ details: { count: 2 }, opened: true });
        expect(() => manager.commitStateRestore(prepared)).toThrow();
        expect(manager.serialize()).toEqual(['letter']);
    });

    it('omits undefined optional object fields while preserving valid own special item identities', () => {
        const manager = fixture();
        manager.update('letter', { imageUrl: undefined });
        expect(Object.hasOwn(manager.captureState()[0], 'imageUrl')).toBe(false);
        const definitions = JSON.parse('{"__proto__":{"name":"Special","description":"Own identity"}}') as Record<string, { description: string; name: string }>;
        manager.loadDefinitions(definitions); manager.clear(); manager.add('__proto__');
        const prepared = manager.prepareStateRestore(manager.captureState());
        manager.clear(); manager.commitStateRestore(prepared);
        expect(manager.get('__proto__')?.id).toBe('__proto__');
    });

    it('rejects foreign, forged and definition-retired preparations before mutation', () => {
        const manager = fixture();
        const other = fixture();
        const prepared = manager.prepareStateRestore(manager.captureState());
        expect(() => other.commitStateRestore(prepared)).toThrow('foreign');
        expect(() => manager.commitStateRestore({})).toThrow('foreign');
        manager.loadDefinitions({ letter: { description: 'New source', name: 'New name' } });
        expect(() => manager.commitStateRestore(prepared)).toThrow('definitions changed');
        expect(manager.get('letter')?.name).toBe('Letter');
    });

    it('validates every item before adopting a replacement and keeps old items on failure', () => {
        const manager = fixture();
        const original = manager.get('letter');
        for (const input of [JSON.parse('null') as unknown, [original, original], [{ ...original, id: 'missing' }], [{ ...original, name: 0 }], [{ ...original, metadata: Number.NaN }]]) {
            expect(() => manager.prepareStateRestore(input)).toThrow();
            expect(manager.get('letter')).toBe(original);
        }
    });

    it('does not execute accessors or toJSON and enforces finite JSON limits', () => {
        const manager = fixture();
        const getter = vi.fn();
        const item = Object.defineProperty({ description: 'A letter', id: 'letter', name: 'Letter' }, 'payload', { enumerable: true, get: getter });
        expect(() => manager.prepareStateRestore([item])).toThrow('data properties');
        expect(getter).not.toHaveBeenCalled();
        expect(() => manager.prepareStateRestore([{ description: '', id: 'letter', name: '', payload: 'x'.repeat(1024 * 1024) }])).toThrow('byte budget');
    });

    it('keeps command-shaped metadata opaque instead of interpreting it as executable code', () => {
        const manager = fixture();
        manager.update('letter', { payload: { body: [{ arbitrary: true }], step: 0, type: 'for' } });
        const prepared = manager.prepareStateRestore(manager.captureState());
        manager.clear(); manager.commitStateRestore(prepared);
        expect(manager.get('letter')?.payload).toEqual({ body: [{ arbitrary: true }], step: 0, type: 'for' });
    });

    it('refuses identity changes and accessor updates atomically', () => {
        const manager = fixture();
        expect(() => manager.update('letter', { id: 'other', opened: true })).toThrow('identity');
        const getter = vi.fn();
        const patch = Object.defineProperty({ opened: true }, 'late', { enumerable: true, get: getter });
        expect(() => manager.update('letter', patch)).toThrow('data properties');
        expect(manager.get('letter')?.opened).toBe(false);
        expect(getter).not.toHaveBeenCalled();
    });

    it('refuses blocked target fields before publishing any earlier patch fields', () => {
        const manager = fixture();
        Object.defineProperty(manager.get('letter'), 'locked', { configurable: false, enumerable: true, value: 1 });
        expect(() => manager.update('letter', { locked: 2, opened: true })).toThrow('cannot be updated');
        expect(manager.get('letter')?.opened).toBe(false);
        Object.preventExtensions(manager.get('letter'));
        expect(() => manager.update('letter', { added: 1, opened: true })).toThrow('cannot be updated');
        expect(manager.get('letter')?.opened).toBe(false);
    });
});
