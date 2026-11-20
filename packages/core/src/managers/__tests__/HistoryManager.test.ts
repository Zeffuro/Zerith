import { describe, expect, it, vi } from 'vitest';

import { HistoryManager, type HistoryReadState } from '../HistoryManager';

describe('backlog read identity', () => {
    it('retains prior-read state independently of later caller mutations and serialization', () => {
        const history = new HistoryManager();
        const readState = { lineId: 'opening', namespace: 'intro', wasRead: false };
        history.push('Narrator', 'Opening', readState);
        readState.wasRead = true;
        const save = history.serialize();
        expect(save[0].readState).toEqual({ lineId: 'opening', namespace: 'intro', wasRead: false });
        save[0].readState!.wasRead = true;
        expect(history.getAll()[0].readState?.wasRead).toBe(false);
    });

    it('restores valid metadata without inventing read status for legacy or malformed entries', () => {
        const history = new HistoryManager();
        const readState = { lineId: 'line', namespace: 'scene', wasRead: true };
        history.deserialize([{ readState, speaker: 'A', text: 'Known', timestamp: 1 }, { speaker: '', text: 'Legacy', timestamp: 2 },
            { readState: { ...readState, lineId: '' }, speaker: 'B', text: 'Invalid', timestamp: 3 }]);
        readState.wasRead = false;
        expect(history.getAll().map(entry => entry.readState?.wasRead)).toEqual([true, undefined, undefined]);
    });

    it('does not execute malformed optional metadata accessors and retains existing history bounds', () => {
        const history = new HistoryManager(1);
        const getter = vi.fn(() => true);
        const readState = Object.defineProperty({ lineId: 'line', namespace: 'scene' }, 'wasRead', { enumerable: true, get: getter });
        history.push('', 'First');
        expect(history.getAll()[0].text).toBe('First');
        history.push('', 'Second', readState as unknown as HistoryReadState);
        expect(history.getAll()).toHaveLength(1);
        expect(history.getAll()[0].text).toBe('Second');
        expect(history.getAll()[0].readState).toBeUndefined();
        expect(getter).not.toHaveBeenCalled();
    });
});
