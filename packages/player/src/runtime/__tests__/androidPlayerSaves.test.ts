import { describe, expect, it } from 'vitest';

import { openAndroidPlayerSaves } from '../androidPlayerSaves';

type Reply = { error?: string; id: number; ok: boolean; value?: unknown };
type Request = { id: number; op: 'list' | 'read' | 'write'; slot?: number; value?: string };

function fixture() {
    const entries = new Map([['zerith_save_1', 'legacy 1'], ['zerith_save_2', 'legacy 2']]);
    const legacy = {
        getItem: (key: string) => entries.get(key),
        removeItem(key: string) { entries.delete(key); },
        setItem(key: string, value: string) { entries.set(key, value); },
    };
    const writes: Request[] = [];
    let onReply: ((event: MessageEvent<string>) => void) | undefined;
    const host = {
        addEventListener(_type: 'message', listener: (event: MessageEvent<string>) => void) { onReply = listener; },
        postMessage(message: string) {
            const request = JSON.parse(message) as Request;
            if (request.op === 'list') reply({ id: request.id, ok: true, value: [2] });
            else if (request.op === 'read') reply({ id: request.id, ok: true, value: 'native 2' });
            else writes.push(request);
        },
    };
    const reply = (data: Reply) => onReply?.(new MessageEvent('message', { data: JSON.stringify(data) }));
    const open = () => openAndroidPlayerSaves(legacy, { zerithAndroidSaves: host } as unknown as typeof globalThis);
    return { legacy, open, reply, writes };
}

describe('Android Player save slots', () => {
    it('keeps existing slots readable and prefers native slots with the same number', async () => {
        const { open } = fixture();
        const { storage } = (await open())!;
        expect(storage.getItem('zerith_save_1')).toBe('legacy 1');
        expect(storage.getItem('zerith_save_2')).toBe('native 2');
        storage.setItem('zerith_save_global', 'progress');
        expect(storage.getItem('zerith_save_global')).toBe('progress');
    });

    it('keeps the previous slot visible until the native write acknowledges the whole snapshot', async () => {
        const { legacy, open, reply, writes } = fixture();
        const { commitSave, storage } = (await open())!;
        const bytes = '{"rollback":{"frames":["café ☕"]}}';
        const result = commitSave(1, () => {
            storage.setItem('zerith_save_1', bytes);
            return { historyOmitted: false };
        });
        expect(writes).toEqual([{ id: 3, op: 'write', slot: 1, value: bytes }]);
        expect(storage.getItem('zerith_save_1')).toBe('legacy 1');
        await expect(commitSave(1, () => {})).rejects.toThrow('unavailable');
        reply({ id: 3, ok: true });
        await expect(result).resolves.toEqual({ historyOmitted: false });
        expect(storage.getItem('zerith_save_1')).toBe(bytes);
        expect(legacy.getItem('zerith_save_1')).toBe('legacy 1');
    });

    it('preserves the old slot through a failed replacement and accepts a retry', async () => {
        const { open, reply, writes } = fixture();
        const { commitSave, storage } = (await open())!;
        const save = () => storage.setItem('zerith_save_2', 'replacement');
        const failed = expect(commitSave(2, save)).rejects.toThrow('Could not save');
        reply({ error: 'Could not save', id: 3, ok: false });
        await failed;
        expect(storage.getItem('zerith_save_2')).toBe('native 2');
        const next = commitSave(2, save);
        reply({ id: 4, ok: true });
        await next;
        expect(storage.getItem('zerith_save_2')).toBe('replacement');
        expect(writes).toHaveLength(2);
    });

    it('sends no write when Core rejects the snapshot and leaves the ordinary browser path available', async () => {
        const { legacy, open, writes } = fixture();
        const { commitSave } = (await open())!;
        await expect(commitSave(1, () => { throw new Error('Snapshot invalid'); })).rejects.toThrow('Snapshot invalid');
        expect(writes).toEqual([]);
        await expect(openAndroidPlayerSaves(legacy, {} as typeof globalThis)).resolves.toBeUndefined();
    });
});
