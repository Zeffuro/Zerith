import { strFromU8, strToU8, Unzlib, zlibSync } from 'fflate';

import type { IStorageProvider } from '../interfaces/providers/IStorageProvider';

const prefix = 'zerith:zlib:1:';
const slotKey = /^zerith_save_[1-9]\d*$/u;
const maxSlotBytes = 32 * 1024 * 1024;

export function createDesktopSaveStorage(storage: Storage, namespace: string): IStorageProvider {
    return {
        getItem: (key) => {
            const stored = storage.getItem(namespace + key) ?? undefined;
            if (!slotKey.test(key) || !stored?.startsWith(prefix)) return stored;
            return unpack(stored);
        },
        removeItem: key => storage.removeItem(namespace + key),
        setItem: (key, value) => {
            const storageKey = namespace + key;
            try { storage.setItem(storageKey, value); }
            catch (error) {
                if (!slotKey.test(key) || !(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error;
                const compressed = pack(value);
                if (compressed === undefined || compressed.length >= value.length) throw error;
                storage.setItem(storageKey, compressed);
            }
        },
    };
}

function checksum(bytes: Uint8Array): number {
    let first = 1;
    let second = 0;
    for (let index = 0; index < bytes.length;) {
        const end = Math.min(index + 4096, bytes.length);
        for (; index < end; index++) {
            first += bytes[index];
            second += first;
        }
        first %= 65_521;
        second %= 65_521;
    }
    return second * 65_536 + first;
}

function pack(value: string): string | undefined {
    if (value.length > maxSlotBytes) return;
    const bytes = strToU8(value);
    if (bytes.length > maxSlotBytes) return;
    const compressed = zlibSync(bytes, { level: 1 });
    return `${prefix}${bytes.length}:${btoa(strFromU8(compressed, true))}`;
}

function unpack(stored: string): string {
    const delimiter = stored.indexOf(':', prefix.length);
    if (delimiter === -1 || delimiter > prefix.length + 8) return stored;
    const size = Number(stored.slice(prefix.length, delimiter));
    if (!Number.isSafeInteger(size) || size < 1 || size > maxSlotBytes || stored.length >= size) return stored;
    try {
        const compressed = strToU8(atob(stored.slice(delimiter + 1)), true);
        if (compressed.length < 6) return stored;
        const decoded = new Uint8Array(size);
        let offset = 0;
        const stream = new Unzlib((chunk) => {
            decoded.set(chunk, offset);
            offset += chunk.length;
        });
        // Small pushes bound temporary output even when the stored size is corrupt.
        const chunkSize = 4096;
        for (let index = 0; index < compressed.length; index += chunkSize) {
            const end = Math.min(index + chunkSize, compressed.length);
            stream.push(compressed.subarray(index, end), end === compressed.length);
        }
        const expected = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength).getUint32(compressed.length - 4);
        if (offset === size && checksum(decoded) === expected) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(decoded);
    } catch { /* Keep unreadable slots visible to SaveManager. */ }
    return stored;
}
