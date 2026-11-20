import { describe, expect, it, vi } from 'vitest';

import { AUTHORED_READ_LIMITS, decodeAuthoredReadProgress, parseAuthoredReadProgress, serializeAuthoredReadProgress } from '../authoredReadProgressCodec';
import { authoredReadKey, normalizeAuthoredReadReference } from '../authoredReadReference';

const reference = (name = 'A', kind = 'scene', lineId = 'same') => ({ lineId, unit: { kind, name } });
describe('immutable authored read reference and bounded v2 codec', () => {
    it('preserves exact unit names and distinguishes scene/macro and delimiter-like tuples', () => {
        const references = [reference(' A '), reference('A'), reference('A', 'macro'), reference('a:b', 'scene', 'c'), reference('a', 'scene', 'b:c'), reference('__proto__'), reference('constructor')].map(value => normalizeAuthoredReadReference(value)!);
        expect(new Set(references.map(value => authoredReadKey(value))).size).toBe(references.length);
        const normalized = normalizeAuthoredReadReference(reference(' A ', 'scene', '  same  '))!;
        expect(normalized).toEqual(reference(' A '));
        expect(Object.isFrozen(normalized)).toBe(true); expect(Object.isFrozen(normalized.unit)).toBe(true);
        expect(parseAuthoredReadProgress(serializeAuthoredReadProgress(references))).toEqual(references);
    });

    it('retains4096 exact unit characters separately from512 trimmed stable ID characters', () => {
        const value = reference(` ${'🙂'.repeat(2047)} `, 'macro', ` ${'x'.repeat(512)} `);
        const normalized = normalizeAuthoredReadReference(value)!;
        expect(normalized.unit.name.length).toBe(4096); expect(normalized.lineId.length).toBe(512);
        expect(parseAuthoredReadProgress(serializeAuthoredReadProgress([normalized]))).toEqual([normalized]);
        expect(normalizeAuthoredReadReference(reference('x'.repeat(4097)))).toBeUndefined();
        expect(normalizeAuthoredReadReference(reference('A', 'scene', 'x'.repeat(513)))).toBeUndefined();
    });

    it.each([reference('', 'scene'), reference('A', 'unknown'), reference('A', 'scene', ' '), { ...reference(), extra: true }, { lineId: 'x' }, Object.create(reference()) as unknown])('refuses malformed or inherited references without widening identity: %s', value => {
        expect(normalizeAuthoredReadReference(value)).toBeUndefined();
    });

    it('refuses accessors, symbols and custom prototypes without invoking getters', () => {
        const getter = vi.fn(() => 'same'), input = reference();
        Object.defineProperty(input, 'lineId', { enumerable: true, get: getter });
        expect(normalizeAuthoredReadReference(input)).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
        const symbol = reference(); Reflect.set(symbol, Symbol('extra'), true);
        expect(normalizeAuthoredReadReference(symbol)).toBeUndefined();
        expect(normalizeAuthoredReadReference(Object.assign(Object.create({}), reference()))).toBeUndefined();
        const list = [reference()]; Object.defineProperty(list, '0', { get: getter });
        expect(() => serializeAuthoredReadProgress(list as never)).toThrow(); expect(getter).not.toHaveBeenCalled();
    });

    it.each([
        { lines: [], version: 1 }, { lines: [], version: 3 }, { extra: true, lines: [], version: 2 },
        { lines: [['scene', 'A', 'same'], ['scene', 'A', 'same']], version: 2 },
        { lines: [['scene', 'A', ' same ']], version: 2 }, { lines: [['scene', 'A']], version: 2 },
        { lines: [['scene', '', 'same']], version: 2 },
    ])('refuses unsupported/noncanonical stored DTO without partial admission: %s', value => {
        expect(() => decodeAuthoredReadProgress(value)).toThrow();
    });

    it('bounds own finite tuples by exact UTF8 bytes and count, rejecting sparse/accessor DTOs', () => {
        const input = { lines: [['scene', 'A', 'same']], version: 2 };
        const getter = vi.fn(() => input.lines); Object.defineProperty(input, 'lines', { enumerable: true, get: getter });
        expect(() => decodeAuthoredReadProgress(input)).toThrow(); expect(getter).not.toHaveBeenCalled();
        expect(() => decodeAuthoredReadProgress({ lines: Array.from({length: 1}), version: 2 })).toThrow();
        expect(() => decodeAuthoredReadProgress(Object.create({ lines: [], version: 2 }))).toThrow();
        expect(() => parseAuthoredReadProgress('x'.repeat(AUTHORED_READ_LIMITS.bytes + 1))).toThrow();
        const oversized = { lines: Array.from({ length: 600 }, (_, index) => ['scene', 'é'.repeat(4000), String(index)]), version: 2 };
        expect(JSON.stringify(oversized).length).toBeLessThan(AUTHORED_READ_LIMITS.bytes);
        expect(() => decodeAuthoredReadProgress(oversized)).toThrow();
        expect(() => serializeAuthoredReadProgress(Array.from({length: 100_001}) as never)).toThrow();
    });

    it('does not accept inherited prototype version fields as a stored own version', () => {
        const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'version');
        Object.defineProperty(Object.prototype, 'version', { configurable: true, value: 2 });
        try { expect(() => decodeAuthoredReadProgress({ extra: true, lines: [] })).toThrow(); }
        finally { if (previous) Object.defineProperty(Object.prototype, 'version', previous); else Reflect.deleteProperty(Object.prototype, 'version'); }
    });

    it('serializes only validated string data without invoking inherited JSON hooks', () => {
        const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
        const hook = vi.fn(() => 'untrusted');
        const value = normalizeAuthoredReadReference(reference(' A"\\\n\uD800 '))!;
        let key: string;
        let raw: string;
        Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value: hook });
        try { raw = serializeAuthoredReadProgress([value]); key = authoredReadKey(value); }
        finally { if (previous) Object.defineProperty(Object.prototype, 'toJSON', previous); else Reflect.deleteProperty(Object.prototype, 'toJSON'); }
        expect(hook).not.toHaveBeenCalled(); expect(parseAuthoredReadProgress(raw)).toEqual([value]);
        expect(JSON.parse(key) as unknown).toEqual([value.unit.kind, value.unit.name, value.lineId]);
    });
});
