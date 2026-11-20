import { describe, expect, it, vi } from 'vitest';

import type { AuthoredReadReference } from '../ReadProgressManager';

import { AUTHORED_READ_STORAGE_SUFFIX, serializeAuthoredReadProgress } from '../../runtime/authoredReadProgressCodec';
import { normalizeAuthoredReadReference } from '../../runtime/authoredReadReference';
import { READ_PROGRESS_STORAGE_KEY, ReadProgressManager } from '../ReadProgressManager';

const key = READ_PROGRESS_STORAGE_KEY + AUTHORED_READ_STORAGE_SUFFIX;
const reference = (lineId = 'same', name = 'A', kind = 'scene'): AuthoredReadReference => normalizeAuthoredReadReference({ lineId, unit: { kind, name } })!;
function memory() {
    const data = new Map<string, string>();
    const storage = { getItem: vi.fn((key: string) => data.get(key)), removeItem: vi.fn(), setItem: vi.fn((key: string, value: string) => { data.set(key, value); }) };
    return { data, storage };
}

describe('separate authored read persistence', () => {
    it('never promotes or dual-writes legacy evidence, even for a currently unique ID', () => {
        const h = memory(), legacy = JSON.stringify({ lines: [['A', 'same']], version: 1 });
        h.data.set(READ_PROGRESS_STORAGE_KEY, legacy); h.data.set('zerith_save_1', 'slot'); h.data.set('player_preferences', 'preferences');
        const manager = new ReadProgressManager(h.storage);
        expect(manager.hasRead('same', 'A')).toBe(true); expect(manager.hasReadAuthored(reference())).toBe(false);
        manager.markReadAuthored(reference('new'));
        expect(manager.getAll()).toEqual([{ lineId: 'same', namespace: 'A' }]);
        expect(h.data.get(READ_PROGRESS_STORAGE_KEY)).toBe(legacy);
        expect(h.data.get('zerith_save_1')).toBe('slot'); expect(h.data.get('player_preferences')).toBe('preferences');
        expect(h.storage.setItem.mock.calls.map(([key]) => key)).toEqual([key]); expect(h.storage.removeItem).not.toHaveBeenCalled();
    });

    it('keeps exact unit kinds/names and immutable reference snapshots independent', () => {
        const h = memory(), manager = new ReadProgressManager(h.storage);
        const references = [reference(), reference('same', 'A', 'macro'), reference('same', ' A '), reference('same', 'x'.repeat(4096)), reference('same', '__proto__'), reference('same', 'constructor')];
        for (const reference of references) manager.markReadAuthored(reference);
        expect(new ReadProgressManager(h.storage).getAllAuthored()).toEqual(references);
        const all = manager.getAllAuthored(); all.splice(0);
        expect(manager.getAllAuthored()).toEqual(references);
    });

    it('isolates an authored-key-only host override while preserving provider and legacy scope', () => {
        const h = memory();
        const first = new ReadProgressManager(h.storage, undefined, 'legacy', { authoredStorageKey: 'project:A' });
        const second = new ReadProgressManager(h.storage, undefined, 'legacy', { authoredStorageKey: 'project:B' });
        first.markRead('old', 'A'); first.markReadAuthored(reference());
        expect(second.hasRead('old', 'A')).toBe(true); expect(second.hasReadAuthored(reference())).toBe(false);
        second.markReadAuthored(reference('other'));
        expect(first.hasReadAuthored(reference('other'))).toBe(false);
        expect(() => new ReadProgressManager(h.storage, undefined, 'legacy', { authoredStorageKey: '' })).toThrow();
    });

    it('ignores inherited host overrides and rejects own accessors without invoking them', () => {
        const getter = vi.fn(() => 'inherited'), h = memory();
        const options = Object.create({ get authoredStorageKey() { return getter(); } }) as { authoredStorageKey?: string };
        const manager = new ReadProgressManager(h.storage, undefined, 'legacy', options);
        manager.markReadAuthored(reference()); expect(h.data.has('legacy:authored-v2')).toBe(true); expect(getter).not.toHaveBeenCalled();
        Object.defineProperty(options, 'authoredStorageKey', { get: getter });
        expect(() => new ReadProgressManager(h.storage, undefined, 'legacy', options)).toThrow(); expect(getter).not.toHaveBeenCalled();
    });

    it('merges sequential multi-instance writes without replacing earlier read markers', () => {
        const h = memory(), first = new ReadProgressManager(h.storage), second = new ReadProgressManager(h.storage);
        first.markReadAuthored(reference('one')); second.markReadAuthored(reference('two')); first.markReadAuthored(reference('three'));
        expect(new ReadProgressManager(h.storage).getAllAuthored().map(value => value.lineId)).toEqual(['one', 'two', 'three']);
        expect(h.storage.setItem).toHaveBeenCalledTimes(3);
    });

    it('does not overwrite another instance admitted reentrantly during a stale provider read', () => {
        const h = memory(), first = new ReadProgressManager(h.storage), second = new ReadProgressManager(h.storage);
        h.storage.getItem.mockImplementationOnce(key => {
            const captured = h.data.get(key); second.markReadAuthored(reference('newer')); return captured;
        });
        first.markReadAuthored(reference('older'));
        expect(new ReadProgressManager(h.storage).getAllAuthored()).toEqual([reference('newer')]);
        expect(h.storage.setItem).toHaveBeenCalledTimes(1);
    });

    it('keeps reentrant operations for a different authored bucket independent', () => {
        const h = memory();
        const first = new ReadProgressManager(h.storage, undefined, 'legacy', { authoredStorageKey: 'first' });
        const second = new ReadProgressManager(h.storage, undefined, 'legacy', { authoredStorageKey: 'second' });
        h.storage.getItem.mockImplementationOnce(() => { second.markReadAuthored(reference('other')); return; });
        first.markReadAuthored(reference('own'));
        expect(first.getAllAuthored()).toEqual([reference('own')]); expect(second.getAllAuthored()).toEqual([reference('other')]);
    });

    it.each(['{', '{"version":1,"lines":[]}', '{"version":3,"lines":[]}', '{"version":2,"lines":[["scene","A","x"],["scene","A","x"]]}', 'x'.repeat(4 * 1024 * 1024 + 1)])('preserves corrupt, unsupported or oversized bytes and keeps owned session evidence: case %#', raw => {
        const h = memory(), warn = vi.fn(); h.data.set(key, raw);
        const manager = new ReadProgressManager(h.storage, warn);
        manager.markReadAuthored(reference('session')); expect(manager.hasReadAuthored(reference('session'))).toBe(true);
        manager.markReadAuthored(reference('next')); expect(warn).toHaveBeenCalledTimes(1);
        expect(h.data.get(key)).toBe(raw); expect(h.storage.setItem).not.toHaveBeenCalled();
    });

    it.each(['QuotaExceededError', 'SecurityError'])('retains owned evidence after %s and retries later without losing previous bytes', name => {
        const h = memory(), warn = vi.fn(), manager = new ReadProgressManager(h.storage, warn);
        h.data.set(key, serializeAuthoredReadProgress([reference('old')]));
        const previous = h.data.get(key);
        h.storage.setItem.mockImplementationOnce(() => { throw new DOMException('Unavailable', name); });
        manager.markReadAuthored(reference('one')); expect(h.data.get(key)).toBe(previous);
        expect(manager.hasReadAuthored(reference('one'))).toBe(true); expect(warn).toHaveBeenCalledOnce();
        manager.markReadAuthored(reference('one'));
        expect(new ReadProgressManager(h.storage).getAllAuthored()).toEqual([reference('old'), reference('one')]);
    });

    it('contains warning failure while preserving owned session evidence and blocked storage bytes', () => {
        const h = memory(); h.data.set(key, 'unsupported');
        const manager = new ReadProgressManager(h.storage, () => { throw new Error('Diagnostic failed.'); });
        expect(() => manager.markReadAuthored(reference())).not.toThrow(); expect(manager.hasReadAuthored(reference())).toBe(true);
        expect(h.data.get(key)).toBe('unsupported');
    });

    it('refuses stale/throwing owners before storage and at every memory-only proof boundary', () => {
        const h = memory(), manager = new ReadProgressManager(h.storage); h.storage.getItem.mockClear();
        manager.markReadAuthored(reference(), () => false); manager.markReadAuthored(reference(), () => { throw new Error('retired'); });
        expect(manager.hasReadAuthored(reference(), () => false)).toBe(false); expect(manager.getAllAuthored(() => false)).toEqual([]);
        expect(h.storage.getItem).not.toHaveBeenCalled(); expect(h.storage.setItem).not.toHaveBeenCalled();
        for (let failure = 1; failure <= 16; failure++) {
            const standalone = new ReadProgressManager(); let calls = 0;
            standalone.markReadAuthored(reference(), () => ++calls !== failure);
            expect(standalone.getAllAuthored()).toEqual(calls >= failure ? [] : [reference()]);
        }
    });

    it('does not resurrect a read lookup or mark after a storage read retires the source', () => {
        const h = memory(), manager = new ReadProgressManager(h.storage); h.data.set(key, serializeAuthoredReadProgress([reference()]));
        let owns = true;
        h.storage.getItem.mockImplementationOnce(key => { owns = false; return h.data.get(key); });
        expect(manager.hasReadAuthored(reference(), () => owns)).toBe(false);
        owns = true;
        h.storage.getItem.mockImplementationOnce(key => { owns = false; return h.data.get(key); });
        manager.markReadAuthored(reference('cancelled'), () => owns);
        expect(h.storage.setItem).not.toHaveBeenCalled(); expect(manager.getAllAuthored()).toEqual([reference()]);
    });

    it.each(['write', 'warn'])('does not publish cancelled evidence after a failing %s callback', boundary => {
        const h = memory(); let owns = true;
        const warn = vi.fn(() => { if (boundary === 'warn') owns = false; });
        const manager = new ReadProgressManager(h.storage, warn);
        h.storage.setItem.mockImplementationOnce(() => { if (boundary === 'write') owns = false; throw new DOMException('full', 'QuotaExceededError'); });
        manager.markReadAuthored(reference('cancelled'), () => owns);
        expect(manager.getAllAuthored()).toEqual([]); expect(h.data.has(key)).toBe(false);
        expect(warn).toHaveBeenCalledTimes(boundary === 'warn' ? 1 : 0);
    });

    it('does not commit stale session memory or undo a provider write that completed before retirement', () => {
        const h = memory(), manager = new ReadProgressManager(h.storage); let owns = true;
        h.storage.setItem.mockImplementationOnce((key, raw) => { h.data.set(key, raw); owns = false; });
        manager.markReadAuthored(reference('completed-provider-write'), () => owns);
        expect(h.data.has(key)).toBe(true); expect(h.storage.removeItem).not.toHaveBeenCalled();
        expect(manager.getAllAuthored(() => owns)).toEqual([]);
        h.data.delete(key); owns = true;
        expect(manager.getAllAuthored()).toEqual([]);
    });

    it('captures reference data before external reads can mutate the caller object', () => {
        const h = memory(), manager = new ReadProgressManager(h.storage);
        const input = { lineId: 'original', unit: { kind: 'scene', name: ' A ' } };
        h.storage.getItem.mockImplementationOnce(() => { input.lineId = 'other'; input.unit.name = 'B'; return; });
        manager.markReadAuthored(input as AuthoredReadReference);
        expect(manager.getAllAuthored()).toEqual([reference('original', ' A ')]);
    });

    it('retires an outer operation when a read callback reenters a newer mark', () => {
        const h = memory(), manager = new ReadProgressManager(h.storage);
        h.storage.getItem.mockImplementationOnce(() => { manager.markReadAuthored(reference('newer')); return; });
        manager.markReadAuthored(reference('older'));
        expect(manager.getAllAuthored()).toEqual([reference('newer')]); expect(h.storage.setItem).toHaveBeenCalledTimes(1);
    });

    it('rejects outer proxy normalization after a meta trap admits a newer read operation', () => {
        const h = memory(), manager = new ReadProgressManager(h.storage);
        let reentered = false;
        const input = new Proxy({ lineId: 'older', unit: { kind: 'scene', name: 'A' } }, { getOwnPropertyDescriptor(target, key) {
            if (!reentered) { reentered = true; manager.markReadAuthored(reference('newer')); }
            return Reflect.getOwnPropertyDescriptor(target, key);
        } });
        manager.markReadAuthored(input as AuthoredReadReference);
        expect(manager.getAllAuthored()).toEqual([reference('newer')]); expect(h.storage.setItem).toHaveBeenCalledTimes(1);
    });

    it('bounds reentrant warnings while retaining only the current newer session mark', () => {
        const h = memory(); h.data.set(key, 'bad');
        const warn = vi.fn(() => { manager.markReadAuthored(reference('newer')); });
        const manager = new ReadProgressManager(h.storage, warn);
        manager.markReadAuthored(reference('older'));
        expect(warn).toHaveBeenCalledTimes(1); expect(manager.getAllAuthored()).toEqual([reference('newer')]); expect(h.data.get(key)).toBe('bad');
    });

    it('refuses provider/progress method replacement and accessors without invoking inherited getters', () => {
        const h = memory(), manager = new ReadProgressManager(h.storage);
        const original = h.storage.getItem;
        h.storage.setItem.mockImplementationOnce(() => { h.storage.getItem = vi.fn(); throw new Error('failed'); });
        manager.markReadAuthored(reference('stale')); h.storage.getItem = original;
        expect(manager.getAllAuthored()).toEqual([]);
        h.storage.getItem.mockImplementationOnce(() => { Object.defineProperty(manager, 'hasReadAuthored', { configurable: true, value: () => true }); return; });
        manager.markReadAuthored(reference('replaced')); Reflect.deleteProperty(manager, 'hasReadAuthored');
        expect(manager.getAllAuthored()).toEqual([]);
        const getter = vi.fn(() => original); Object.defineProperty(h.storage, 'getItem', { configurable: true, get: getter });
        manager.markReadAuthored(reference('accessor')); expect(getter).not.toHaveBeenCalled();
    });

    it('preserves both persistent bytes and prior session evidence when a merge exceeds the v2 byte bound', () => {
        const first = Array.from({ length: 540 }, (_, index) => reference(String(index), `first:${'x'.repeat(4000)}`)), h = memory(), warn = vi.fn();
        const second = Array.from({ length: 540 }, (_, index) => reference(String(index), `other:${'x'.repeat(4000)}`));
        h.data.set(key, serializeAuthoredReadProgress(first));
        const manager = new ReadProgressManager(h.storage, warn); expect(manager.getAllAuthored()).toEqual(first);
        const previous = serializeAuthoredReadProgress(second); h.data.set(key, previous);
        manager.markReadAuthored(reference('session'));
        expect(manager.getAllAuthored()).toEqual([...first, reference('session')]);
        expect(h.data.get(key)).toBe(previous); expect(h.storage.setItem).not.toHaveBeenCalled(); expect(warn).toHaveBeenCalledOnce();
    });
});
