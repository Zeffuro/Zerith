import { describe, expect, it, vi } from 'vitest';

import { READ_PROGRESS_STORAGE_KEY, ReadProgressManager } from '../ReadProgressManager';

function memory() {
    const data = new Map<string, string>();
    return { data, storage: { getItem: (key: string) => data.get(key), removeItem: (key: string) => { data.delete(key); }, setItem: (key: string, value: string) => { data.set(key, value); } } };
}

describe('global read progress', () => {
    it('persists scene-scoped stable IDs independently of slots and other games', () => {
        const first = memory();
        const other = memory();
        const progress = new ReadProgressManager(first.storage);
        progress.markRead('welcome', 'intro');
        progress.markRead('welcome', 'intro');
        first.data.set('zerith_save_1', '{}');
        first.data.delete('zerith_save_1');
        const restarted = new ReadProgressManager(first.storage);
        expect(restarted.hasRead('welcome', 'intro')).toBe(true);
        expect(restarted.hasRead('welcome', 'ending')).toBe(false);
        expect(new ReadProgressManager(other.storage).hasRead('welcome', 'intro')).toBe(false);
        const snapshot = progress.getAll();
        snapshot[0].lineId = 'changed';
        expect(progress.getAll()).toEqual([{ lineId: 'welcome', namespace: 'intro' }]);
    });

    it.each(['{', '{"version":2,"lines":[]}', '{"version":1,"lines":[["intro",null]]}', '{"version":1,"lines":[["intro",""]]}'])('preserves unsupported stored data while allowing current-session progress: %s', raw => {
        const { data, storage } = memory();
        data.set(READ_PROGRESS_STORAGE_KEY, raw);
        const warn = vi.fn();
        const progress = new ReadProgressManager(storage, warn);
        progress.markRead('new', 'intro');
        expect(progress.hasRead('new', 'intro')).toBe(true);
        expect(data.get(READ_PROGRESS_STORAGE_KEY)).toBe(raw);
        expect(warn).toHaveBeenCalledOnce();
    });

    it('retains in-memory progress and retries subsequent persistence after a write failure', () => {
        const { storage } = memory();
        const set = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('Quota'); });
        const progress = new ReadProgressManager(storage, vi.fn());
        progress.markRead('first', 'intro');
        expect(progress.hasRead('first', 'intro')).toBe(true);
        progress.markRead('second', 'intro');
        expect(set).toHaveBeenCalledTimes(2);
        expect(new ReadProgressManager(storage).getAll()).toHaveLength(2);
    });

    it('does not count blank or unbounded IDs and never aliases delimiter-like names', () => {
        const progress = new ReadProgressManager();
        progress.markRead(' ');
        progress.markRead('x'.repeat(513));
        progress.markRead('c', 'a:b');
        expect(progress.hasRead('b:c', 'a')).toBe(false);
        expect(progress.getAll()).toHaveLength(1);
    });

    it('isolates different game identities sharing one storage provider', () => {
        const { storage } = memory();
        new ReadProgressManager(storage, undefined, 'progress:first').markRead('same', 'intro');
        expect(new ReadProgressManager(storage, undefined, 'progress:first').hasRead('same', 'intro')).toBe(true);
        expect(new ReadProgressManager(storage, undefined, 'progress:second').hasRead('same', 'intro')).toBe(false);
    });

    it('merges sequential writes from two live game instances rather than overwriting seen lines', () => {
        const { storage } = memory();
        const first = new ReadProgressManager(storage);
        const second = new ReadProgressManager(storage);
        first.markRead('first', 'intro');
        second.markRead('second', 'intro');
        expect(first.hasRead('second', 'intro')).toBe(true);
        first.markRead('third', 'intro');
        expect(new ReadProgressManager(storage).getAll().map(entry => entry.lineId)).toEqual(['first', 'second', 'third']);
    });
});
