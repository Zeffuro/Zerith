import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPlayerStorage } from '../playerStorage';

describe('per-game player storage', () => {
    afterEach(() => vi.unstubAllGlobals());
    it('isolates games by stable id and preserves the old unscoped data', () => {
        const entries = new Map([['zerith_save_1', 'old save']]);
        vi.stubGlobal('localStorage', {
            getItem: (key: string) => entries.get(key),
            removeItem: (key: string) => entries.delete(key),
            setItem: (key: string, value: string) => entries.set(key, value),
        });
        const first = createPlayerStorage({ id: 'station', title: 'Late Train' });
        const second = createPlayerStorage({ id: 'inn', title: 'Late Train' });
        first.setItem('zerith_save_1', 'station save');
        second.setItem('player_preferences', 'inn settings');
        expect(second.getItem('zerith_save_1')).toBeUndefined();
        expect(first.getItem('player_preferences')).toBeUndefined();
        expect(createPlayerStorage({ id: 'station', title: 'Last Train' })?.getItem('zerith_save_1')).toBe('station save');
        first.removeItem('zerith_save_1');
        expect(entries.get('zerith_save_1')).toBe('old save');
        expect(second.getItem('player_preferences')).toBe('inn settings');
    });
    it('uses the explicit provider unchanged for custom save storage', () => {
        const configured = { getItem: () => 'saved', removeItem: () => {}, setItem: () => {} };
        expect(createPlayerStorage({ title: 'Late Train' }, configured)).toBe(configured);
    });
    it('replaces a plain browser slot with a compressed save under the same game key', () => {
        const key = 'zerith:web:late%20train:zerith_save_1';
        const previous = '{"saveSchemaVersion":3}';
        const entries = new Map([[key, previous]]);
        const setItem = vi.fn((name: string, value: string) => {
            if (value.length > 1024) throw new DOMException('Storage is full.', 'QuotaExceededError');
            entries.set(name, value);
        });
        vi.stubGlobal('localStorage', {
            getItem: (name: string) => entries.get(name),
            removeItem: (name: string) => entries.delete(name),
            setItem,
        });

        const storage = createPlayerStorage({ id: 'late train', title: 'Late Train' });
        const save = JSON.stringify({ rollback: { frames: Array.from({ length: 500 }, () => 'Le café 🚆') }, saveSchemaVersion: 3 });
        expect(storage.getItem('zerith_save_1')).toBe(previous);
        storage.setItem('zerith_save_1', save);
        const stored = entries.get(key);
        expect(stored).toMatch(/^zerith:zlib:1:/u);
        expect(setItem.mock.calls).toEqual([[key, save], [key, stored]]);
        expect(createPlayerStorage({ id: 'late train', title: 'Last Train' }).getItem('zerith_save_1')).toBe(save);
        expect(createPlayerStorage({ id: 'other train' }).getItem('zerith_save_1')).toBeUndefined();
    });
    it('keeps playable session storage when the browser denies storage access', () => {
        vi.stubGlobal('localStorage', Reflect.get({}, 'localStorage'));
        const storage = createPlayerStorage({ title: 'Late Train' });
        storage.setItem('zerith_save_1', 'saved');
        expect(storage.getItem('zerith_save_1')).toBe('saved');
    });
});

