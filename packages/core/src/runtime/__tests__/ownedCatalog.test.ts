import { describe, expect, it, vi } from 'vitest';

import type { Script } from '../../types';

import { OwnedContentCatalog } from '../ownedContent';

const chapter = (text: string): Script => Array.from({ length: 250 }, () => ({ speaker: '', text, type: 'dialogue' }));

describe('separate owned catalog and unit admission', () => {
    it('admits multiple chapters whose combined size exceeds one continuation while detaching every unit', () => {
        const source = { first: chapter('a'.repeat(9000)), second: chapter('b'.repeat(9000)), third: chapter('c'.repeat(9000)) };
        const catalog = new OwnedContentCatalog(source);
        source.first[0].text = 'Changed caller';
        expect(catalog.read({ kind: 'scene', name: 'first' })?.[0].text).toBe('a'.repeat(9000));
        expect(Object.isFrozen(catalog.read({ kind: 'scene', name: 'second' }))).toBe(true);
    });

    it('keeps the per-unit 4 MiB limit and preserves the accepted version when replacement is oversized', () => {
        const catalog = new OwnedContentCatalog({ first: chapter('Opening') });
        const unit = { kind: 'scene' as const, name: 'first' };
        const before = catalog.version(unit);
        expect(() => catalog.replace(unit, [{ speaker: '', text: 'x'.repeat(4 * 1024 * 1024), type: 'dialogue' }])).toThrow('budget');
        expect(catalog.version(unit)).toBe(before);
        expect(catalog.read(unit)?.[0].text).toBe('Opening');
    });

    it('refuses the 64 MiB combined catalog before command validation or unbounded serialization', () => {
        const source = Object.fromEntries(Array.from({ length: 19 }, (_, index) => [`scene${index}`, chapter('x'.repeat(15_000))]));
        const json = vi.spyOn(JSON, 'stringify');
        try { expect(() => new OwnedContentCatalog(source)).toThrow('budget'); expect(json).not.toHaveBeenCalled(); }
        finally { json.mockRestore(); }
    });

    it('refuses combined node excess and accessors without executing a getter', () => {
        const values = Array.from({ length: 180_000 }, () => 1);
        const source = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`scene${index}`, [{ speaker: '', text: 'Line', type: 'dialogue', values }]]));
        expect(() => new OwnedContentCatalog(source)).toThrow('limits');
        const getter = vi.fn();
        expect(() => new OwnedContentCatalog(Object.defineProperty({}, 'first', { enumerable: true, get: getter }))).toThrow('data properties');
        expect(getter).not.toHaveBeenCalled();
    });
});
