import { createDesktopSaveStorage } from '@zeffuro/zerith-core/utils/DesktopSaveStorage';
import { describe, expect, it, vi } from 'vitest';

const namespace = 'zerith:games.sample.g123456789abc:';
const slot = 'zerith_save_1';
const backingSlot = namespace + slot;
const raw = JSON.stringify({ rollback: { frames: Array.from({ length: 500 }, () => 'Le café de la gare 🚆') }, saveSchemaVersion: 3 });

function fixture() {
    const items = new Map<string, string>();
    const storage = {
        getItem: (key: string) => items.get(key),
        removeItem: (key: string) => items.delete(key),
        setItem: vi.fn((key: string, value: string) => {
            if (value.length > 1024) throw new DOMException('Storage is full.', 'QuotaExceededError');
            items.set(key, value);
        }),
    };
    return { items, storage, wrapper: createDesktopSaveStorage(storage as unknown as Storage, namespace) };
}

describe('desktop save quota overflow', () => {
    it('reads existing plain slots and writes plain JSON when space is available', () => {
        const { items, storage, wrapper } = fixture();
        items.set(backingSlot, '{"saveSchemaVersion":2}');
        expect(wrapper.getItem(slot)).toBe('{"saveSchemaVersion":2}');
        wrapper.setItem(slot, '{"saveSchemaVersion":3}');
        expect(items.get(backingSlot)).toBe('{"saveSchemaVersion":3}');
        expect(storage.setItem).toHaveBeenCalledOnce();
    });

    it('retries a full slot atomically and reads byte-equivalent Unicode JSON after reopening', () => {
        const { items, storage, wrapper } = fixture();
        wrapper.setItem(slot, raw);
        const stored = items.get(backingSlot)!;
        expect(stored).toMatch(/^zerith:zlib:1:\d+:/u);
        expect(stored.length).toBeLessThan(1024);
        expect(storage.setItem).toHaveBeenNthCalledWith(1, backingSlot, raw);
        expect(storage.setItem).toHaveBeenNthCalledWith(2, backingSlot, stored);
        const reopened = createDesktopSaveStorage(storage as unknown as Storage, namespace);
        expect(reopened.getItem(slot)).toBe(raw);
        reopened.removeItem(slot);
        expect(wrapper.getItem(slot)).toBeUndefined();
    });

    it('keeps a prior compressed slot if both attempts to replace it exceed quota', () => {
        const { items, storage, wrapper } = fixture();
        wrapper.setItem(slot, raw);
        const prior = items.get(backingSlot);
        storage.setItem.mockImplementation(() => { throw new DOMException('Storage is full.', 'QuotaExceededError'); });
        expect(() => wrapper.setItem(slot, raw.replace('café', 'table'))).toThrow(/storage is full/iu);
        expect(items.get(backingSlot)).toBe(prior);
        expect(wrapper.getItem(slot)).toBe(raw);
    });

    it('leaves global storage and unrelated failures on the original write path', () => {
        const { storage, wrapper } = fixture();
        expect(() => wrapper.setItem('zerith_save_global', raw)).toThrow(/storage is full/iu);
        expect(storage.setItem).toHaveBeenCalledOnce();
        storage.setItem.mockClear();
        storage.setItem.mockImplementation(() => { throw new DOMException('Storage denied.', 'SecurityError'); });
        expect(() => wrapper.setItem(slot, raw)).toThrow(/storage denied/iu);
        expect(storage.setItem).toHaveBeenCalledOnce();
    });

    it('leaves malformed or corrupted backing data present but unreadable', () => {
        const { items, wrapper } = fixture();
        wrapper.setItem(slot, raw);
        const stored = items.get(backingSlot)!;
        const [brand, format, version, size, base64] = stored.split(':');
        const compressed = atob(base64);
        const checksumChanged = btoa(compressed.slice(0, -1) + String.fromCodePoint(compressed.codePointAt(compressed.length - 1)! ^ 1));
        for (const malformed of [stored.replace(size, '99999999'), stored.replace(size, String(Number(size) - 1)),
            [brand, format, version, size, checksumChanged].join(':'), `${stored.slice(0, -4)}****`]) {
            items.set(backingSlot, malformed);
            expect(wrapper.getItem(slot)).toBe(malformed);
            expect(items.get(backingSlot)).toBe(malformed);
        }
    });
});
