import { describe, expect, it, vi } from 'vitest';

import { acquireSceneSourceHistory, mapSceneSourceHistoryOffset } from '../sceneSourceHistory';

function dependencies() {
    return { canTravel: vi.fn<(direction: 'redo' | 'undo') => boolean>(() => true), owns: vi.fn(() => true), sync: vi.fn(), travel: vi.fn<(direction: 'redo' | 'undo') => Promise<void> | void>() };
}

function model() {
    return { canRedo: vi.fn(() => false), canUndo: vi.fn(() => false), isDisposed: vi.fn(() => false), redo: vi.fn<() => Promise<void> | void>(), undo: vi.fn<() => Promise<void> | void>() };
}

describe('authority-owned source model history', () => {
    it('routes native undo/redo and availability without mutating native history', () => {
        const source = model();
        const native = { ...source };
        const history = dependencies();
        const lease = acquireSceneSourceHistory(source, history);
        expect(source.canUndo()).toBe(true);
        expect(source.canRedo()).toBe(true);
        void source.undo(); void source.redo();
        expect(history.travel.mock.calls).toEqual([['undo'], ['redo']]);
        expect(history.canTravel.mock.calls).toEqual([['undo'], ['redo']]);
        expect(history.sync).toHaveBeenCalledTimes(2);
        for (const method of ['undo', 'redo', 'canUndo', 'canRedo'] as const) expect(native[method]).not.toHaveBeenCalled();
        lease.dispose();
        for (const method of ['undo', 'redo', 'canUndo', 'canRedo'] as const) expect(source[method]).toBe(native[method]);
    });

    it.each(['disposed', 'lifetime'] as const)('refuses %s ownership without falling back to native history', loss => {
        const source = model();
        const native = { ...source };
        const history = dependencies();
        const lease = acquireSceneSourceHistory(source, history);
        if (loss === 'disposed') source.isDisposed.mockReturnValue(true);
        else history.owns.mockReturnValue(false);
        expect(source.canUndo()).toBe(false);
        expect(source.canRedo()).toBe(false);
        void source.undo(); void source.redo();
        expect(history.travel).not.toHaveBeenCalled();
        expect(history.sync).not.toHaveBeenCalled();
        expect(native.undo).not.toHaveBeenCalled();
        expect(native.redo).not.toHaveBeenCalled();
        lease.dispose();
    });

    it('keeps authority redo available after synchronization clears native stacks', () => {
        const source = model();
        const history = dependencies();
        let text = 'edited';
        let future: string | undefined;
        history.canTravel.mockImplementation(direction => direction === 'redo' ? future !== undefined : text === 'edited');
        history.travel.mockImplementation(direction => {
            if (direction === 'undo') { future = text; text = 'original'; }
            else if (future) { text = future; future = undefined; }
        });
        const lease = acquireSceneSourceHistory(source, history);
        void source.undo();
        expect(text).toBe('original');
        expect(source.canRedo()).toBe(true);
        void source.redo();
        expect(text).toBe('edited');
        expect(source.canRedo()).toBe(false);
        lease.dispose();
    });

    it('supports out-of-order lease disposal without resurrecting a disposed adapter', () => {
        const source = model();
        const original = source.undo;
        const first = dependencies();
        const second = dependencies();
        const older = acquireSceneSourceHistory(source, first);
        const newer = acquireSceneSourceHistory(source, second);
        older.dispose(); older.dispose();
        void source.undo();
        expect(first.travel).not.toHaveBeenCalled();
        expect(second.travel).toHaveBeenCalledExactlyOnceWith('undo');
        newer.dispose(); newer.dispose();
        expect(source.undo).toBe(original);
    });

    it('resumes a still-live earlier lease when the newer lease releases', () => {
        const source = model();
        const first = dependencies();
        const second = dependencies();
        const older = acquireSceneSourceHistory(source, first);
        const newer = acquireSceneSourceHistory(source, second);
        newer.dispose();
        void source.undo();
        expect(first.travel).toHaveBeenCalledExactlyOnceWith('undo');
        expect(second.travel).not.toHaveBeenCalled();
        older.dispose();
    });

    it('preserves an external method replacement and never restores superseded wrappers', () => {
        const source = model();
        const originalRedo = source.redo;
        const old = dependencies();
        const first = acquireSceneSourceHistory(source, old);
        const replacement = vi.fn();
        source.undo = replacement;
        const current = dependencies();
        const second = acquireSceneSourceHistory(source, current);
        first.dispose();
        void source.redo();
        expect(current.travel).toHaveBeenCalledExactlyOnceWith('redo');
        expect(old.travel).not.toHaveBeenCalled();
        second.dispose();
        expect(source.undo).toBe(replacement);
        expect(source.redo).toBe(originalRedo);
    });

    it('does not overwrite external ownership during disposal', () => {
        const source = model();
        const lease = acquireSceneSourceHistory(source, dependencies());
        const replacement = vi.fn();
        source.undo = replacement;
        lease.dispose();
        expect(source.undo).toBe(replacement);
    });

    it('refuses calls through a captured wrapper after its lease is disposed', () => {
        const source = model();
        const native = source.undo;
        const history = dependencies();
        const lease = acquireSceneSourceHistory(source, history);
        const captured = source.undo;
        lease.dispose();
        void captured();
        expect(history.travel).not.toHaveBeenCalled();
        expect(native).not.toHaveBeenCalled();
    });

    it('synchronizes after a throwing travel and propagates its failure', () => {
        const source = model();
        const history = dependencies();
        history.travel.mockImplementation(() => { throw new Error('failed'); });
        const lease = acquireSceneSourceHistory(source, history);
        expect(() => source.undo()).toThrow('failed');
        expect(history.sync).toHaveBeenCalledOnce();
        lease.dispose();
    });

    it('synchronizes asynchronous travel only while its lease still owns the model', async () => {
        const source = model();
        const history = dependencies();
        let complete!: () => void;
        history.travel.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
        const lease = acquireSceneSourceHistory(source, history);
        const undo = source.undo();
        lease.dispose();
        complete();
        await undo;
        expect(history.sync).not.toHaveBeenCalled();
    });

    it('synchronizes after asynchronous failure while preserving its rejection', async () => {
        const source = model();
        const history = dependencies();
        history.travel.mockRejectedValue(new Error('failed'));
        const lease = acquireSceneSourceHistory(source, history);
        await expect(source.undo()).rejects.toThrow('failed');
        expect(history.sync).toHaveBeenCalledOnce();
        lease.dispose();
    });
});

describe('source history selection offsets', () => {
    it('preserves common prefix/suffix offsets and collapses replaced offsets to the new end', () => {
        const before = 'prefix OLD suffix';
        const after = 'prefix replacement suffix';
        expect(mapSceneSourceHistoryOffset(before, after, 2)).toBe(2);
        expect(mapSceneSourceHistoryOffset(before, after, 7)).toBe(18);
        expect(mapSceneSourceHistoryOffset(before, after, 9)).toBe(18);
        expect(mapSceneSourceHistoryOffset(before, after, 13)).toBe(21);
    });

    it('maps UTF-16 offsets across Unicode, CRLF, insertion and deletion', () => {
        const before = '🐈\r\nold\r\nend';
        const after = '🐈\r\nnew 🐈\r\nend';
        expect(mapSceneSourceHistoryOffset(before, after, 2)).toBe(2);
        expect(mapSceneSourceHistoryOffset(before, after, 5)).toBe(10);
        expect(mapSceneSourceHistoryOffset(before, after, before.length)).toBe(after.length);
        expect(mapSceneSourceHistoryOffset('a\r\nb', 'a\r\n🐈b', 3)).toBe(5);
        expect(mapSceneSourceHistoryOffset('a🐈b', 'ab', 2)).toBe(1);
    });

    it('clamps out-of-range offsets, handles empty files, and leaves equal source unchanged', () => {
        expect(mapSceneSourceHistoryOffset('old', 'new', -1)).toBe(0);
        expect(mapSceneSourceHistoryOffset('prefix old', 'prefix new', -1)).toBe(0);
        expect(mapSceneSourceHistoryOffset('old', '', 999)).toBe(0);
        expect(mapSceneSourceHistoryOffset('', 'new', 0)).toBe(3);
        expect(mapSceneSourceHistoryOffset('same', 'same', 2)).toBe(2);
        expect(mapSceneSourceHistoryOffset('same', 'same', Number.NaN)).toBe(0);
    });
});
