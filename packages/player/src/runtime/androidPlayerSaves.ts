import type { EngineConfig, SaveResult } from '@zeffuro/zerith-core';

type CapturedSlot = { key: string; value?: string };
type CommitSave = (slot: number, save: () => SaveResult | void) => Promise<SaveResult | void>;
type Host = {
    addEventListener(type: 'message', listener: (event: MessageEvent<string>) => void): void;
    postMessage(message: string): void;
};
type Request = { op: 'list' } | { op: 'read'; slot: number } | { op: 'write'; slot: number; value: string };
type Storage = NonNullable<EngineConfig['storage']>;

const LAST_SLOT = 24;
const unavailable = 'Android save storage is unavailable.';

export async function openAndroidPlayerSaves(legacy: Storage, scope: typeof globalThis = globalThis): Promise<{
    commitSave: CommitSave;
    storage: Storage;
} | undefined> {
    const host = (scope as { zerithAndroidSaves?: Host } & typeof globalThis).zerithAndroidSaves;
    if (host === undefined) return;
    const request = createRequest(host);
    const slots = await request({ op: 'list' });
    if (!Array.isArray(slots) || slots.length > LAST_SLOT || !slots.every(validSlot) || new Set(slots).size !== slots.length) throw new Error(unavailable);

    const values = new Map<string, string>();
    for (const slot of slots) {
        const saved = await request({ op: 'read', slot });
        if (typeof saved !== 'string') throw new Error(unavailable);
        values.set(slotKey(slot), saved);
    }

    let saving = false;
    let capture: CapturedSlot | undefined;
    // Core builds the same snapshot synchronously. Publish it to the slot only after Android commits it.
    const commitSave: CommitSave = async (slot, save) => {
        if (!validSlot(slot) || saving) throw new Error('This Android save slot is unavailable.');
        const write: CapturedSlot = { key: slotKey(slot) };
        saving = true;
        capture = write;
        try {
            const result = save();
            capture = undefined;
            if (write.value === undefined) throw new Error('The save could not be captured.');
            await request({ op: 'write', slot, value: write.value });
            values.set(write.key, write.value);
            return result;
        } finally {
            capture = undefined;
            saving = false;
        }
    };
    return {
        commitSave,
        storage: {
            getItem: key => values.get(key) ?? legacy.getItem(key),
            removeItem(key) {
                if (isSlotKey(key)) throw new Error('Android save slots cannot be deleted here.');
                legacy.removeItem(key);
            },
            setItem(key, value) {
                if (capture?.key === key) { capture.value = value; return; }
                if (isSlotKey(key)) throw new Error('Use the game menu to save on Android.');
                legacy.setItem(key, value);
            },
        },
    };
}

function createRequest(host: Host) {
    let id = 0;
    const pending = new Map<number, { reject: (reason: Error) => void; resolve: (value: unknown) => void }>();
    host.addEventListener('message', ({ data }) => {
        let reply: { error?: unknown; id?: unknown; ok?: unknown; value?: unknown } | undefined;
        try { reply = JSON.parse(data) as typeof reply; }
        catch { reply = undefined; }
        if (!reply || typeof reply.id !== 'number') {
            for (const request of pending.values()) request.reject(new Error(unavailable));
            pending.clear();
            return;
        }
        const request = pending.get(reply.id);
        if (!request) return;
        pending.delete(reply.id);
        if (reply.ok === true) request.resolve(reply.value);
        else request.reject(new Error(typeof reply.error === 'string' ? reply.error : unavailable));
    });
    return (request: Request) => new Promise<unknown>((resolve, reject) => {
        const requestId = ++id;
        pending.set(requestId, { reject, resolve });
        try { host.postMessage(JSON.stringify({ ...request, id: requestId })); }
        catch (error) { pending.delete(requestId); reject(error instanceof Error ? error : new Error(unavailable)); }
    });
}

function isSlotKey(key: string): boolean { return /^zerith_save_[1-9]\d*$/u.test(key); }

function slotKey(slot: number): string { return `zerith_save_${slot}`; }

function validSlot(slot: unknown): slot is number {
    return typeof slot === 'number' && Number.isInteger(slot) && slot >= 1 && slot <= LAST_SLOT;
}
