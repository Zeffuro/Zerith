import { describe, expect, it, vi } from 'vitest';

import type { SaveState } from '../SaveManager';

import { writeSaveStorage } from '../saveStorage';

const quota = () => new DOMException('Storage is full.', 'QuotaExceededError');
function fixture() {
    const entries = new Map([['slot', 'accepted old slot']]);
    const attempts: string[] = [];
    const storage = { getItem: (key: string) => entries.get(key), removeItem: vi.fn(), setItem: vi.fn((key: string, value: string) => { attempts.push(value); entries.set(key, value); }) };
    const data = { continuation: { injectedCommands: [], nextIndex: 0, runtimeScript: [], sourceFingerprint: 'exact' }, index: 0, meta: { label: 'Keep', savedAt: 1, sceneName: 'A', slot: 1 },
        narrative: { audio: { bgm: { gain: 0.5, loop: true, paused: true, source: { kind: 'url', url: 'theme.ogg' }, start: 0 }, sfx: [], version: 1 }, items: [{ id: 'letter', opaque: { preserved: true } }], version: 1 },
        rollback: { frames: ['optional'], sources: ['exact'], units: [], version: 1 }, saveSchemaVersion: 3, sceneName: 'A', state: { value: '原文🙂' }, system: { dialogue: { speaker: 'A', text: 'Keep' }, items: ['letter'], sprites: {}, weather: {} } } as unknown as SaveState;
    return { attempts, data, entries, storage };
}

describe('quota-only optional rollback storage fallback', () => {
    it('retains every primary field and retries exactly once after a native quota refusal', () => {
        const h = fixture(), validate = vi.fn();
        h.storage.setItem.mockImplementationOnce((_key, value) => { h.attempts.push(value); throw quota(); });
        const before = JSON.stringify(h.data);
        expect(writeSaveStorage(h.storage, 'slot', h.data, validate)).toEqual({ historyOmitted: true });
        const primary = { ...h.data }; delete primary.rollback;
        expect(h.attempts).toEqual([before, JSON.stringify(primary)]);
        expect(h.entries.get('slot')).toBe(JSON.stringify(primary));
        expect(JSON.stringify(h.data)).toBe(before);
        expect(validate).toHaveBeenCalledTimes(2);
        expect(h.storage.removeItem).not.toHaveBeenCalled();
    });

    it('serializes before each final proof and never catches validation as a storage failure', () => {
        const h = fixture(), order: string[] = [];
        Object.defineProperty(h.data.state, 'toJSON', { value: () => { order.push('serialize'); return { original: true }; } });
        h.storage.setItem.mockImplementationOnce(() => { order.push('write'); throw quota(); });
        const validate = vi.fn(() => { order.push('validate'); if (order.length > 3) throw new Error('Owner changed.'); });
        expect(() => writeSaveStorage(h.storage, 'slot', h.data, validate)).toThrow('Owner changed.');
        expect(order).toEqual(['serialize', 'validate', 'write', 'serialize', 'validate']);
        expect(h.storage.setItem).toHaveBeenCalledTimes(1);
        expect(h.entries.get('slot')).toBe('accepted old slot');
    });

    it.each([new Error('Provider failed.'), Object.assign(new Error('Spoofed quota.'), { name: 'QuotaExceededError' }), new DOMException('Denied.', 'SecurityError')])('does not retry generic or nonquota errors: %s', error => {
        const h = fixture(), validate = vi.fn(); h.storage.setItem.mockImplementationOnce(() => { throw error; });
        expect(() => writeSaveStorage(h.storage, 'slot', h.data, validate)).toThrow(error);
        expect(h.storage.setItem).toHaveBeenCalledTimes(1); expect(validate).toHaveBeenCalledTimes(1);
        expect(h.entries.get('slot')).toBe('accepted old slot');
    });

    it('propagates a second quota refusal without damaging the previous slot or deleting data', () => {
        const h = fixture(), validate = vi.fn(); h.storage.setItem.mockImplementation(() => { throw quota(); });
        expect(() => writeSaveStorage(h.storage, 'slot', h.data, validate)).toThrow('Storage is full.');
        expect(h.storage.setItem).toHaveBeenCalledTimes(2); expect(validate).toHaveBeenCalledTimes(2);
        expect(h.entries.get('slot')).toBe('accepted old slot'); expect(h.storage.removeItem).not.toHaveBeenCalled();
    });

    it('does not retry a primary without rollback and preserves normal success', () => {
        const h = fixture(); delete h.data.rollback;
        expect(writeSaveStorage(h.storage, 'slot', h.data, vi.fn())).toEqual({ historyOmitted: false });
        h.storage.setItem.mockClear(); h.storage.setItem.mockImplementationOnce(() => { throw quota(); });
        expect(() => writeSaveStorage(h.storage, 'slot', h.data, vi.fn())).toThrow('Storage is full.');
        expect(h.storage.setItem).toHaveBeenCalledTimes(1);
    });

    it('does not write if serialization or the first final proof fails', () => {
        const h = fixture(); Reflect.set(h.data.state, 'cycle', h.data.state);
        expect(() => writeSaveStorage(h.storage, 'slot', h.data, vi.fn())).toThrow();
        Reflect.deleteProperty(h.data.state, 'cycle');
        expect(() => writeSaveStorage(h.storage, 'slot', h.data, () => { throw quota(); })).toThrow('Storage is full.');
        expect(h.storage.setItem).not.toHaveBeenCalled(); expect(h.entries.get('slot')).toBe('accepted old slot');
    });
});
