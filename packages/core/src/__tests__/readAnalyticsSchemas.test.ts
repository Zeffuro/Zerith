import { afterEach, describe, expect, it, vi } from 'vitest';

import { GameManifestSchema, parseReadAnalyticsConfig, ReadAnalyticsConfigSchema, SchemaRegistry } from '../schemas';

const reference = (name = 'A', lineId = 'end', kind: 'macro' | 'scene' = 'scene') => ({ lineId, unit: { kind, name } });
const route = (id = 'ending') => ({ ending: reference(), id, label: 'Declared ending' });
const nullValue: unknown = JSON.parse('null');
const config = () => ({ routes: [route()] });
afterEach(() => { vi.restoreAllMocks(); });

describe('explicit cumulative read declarations', () => {
    it('distinguishes absent, invalid and explicitly empty contracts', () => {
        expect(parseReadAnalyticsConfig().status).toBe('absent'); expect(parseReadAnalyticsConfig(nullValue).status).toBe('invalid');
        const empty = parseReadAnalyticsConfig({ routes: [] }); expect(empty.status).toBe('ready'); if (empty.status === 'ready') expect(empty.value.routes).toEqual([]);
    });
    it('normalizes only stable IDs, preserves exact names/labels, detaches and deeply freezes definitions', () => {
        const input = { routes: [{ ending: reference(' A ', ' end '), id: ' route ', label: ' Ending 雪 ', required: [reference('m', 'required', 'macro')] }] };
        const before = structuredClone(input), parsed = parseReadAnalyticsConfig(input); expect(parsed.status).toBe('ready'); if (parsed.status !== 'ready') return;
        expect(parsed.value.routes[0]).toEqual({ ending: reference(' A '), id: 'route', label: ' Ending 雪 ', required: [reference('m', 'required', 'macro')] });
        expect(Object.isFrozen(parsed.value.routes)).toBe(true); expect(Object.isFrozen(parsed.value.routes[0].required)).toBe(true); expect(Object.isFrozen(parsed.value.routes[0].ending.unit)).toBe(true);
        input.routes[0].ending.lineId = 'changed'; expect(parsed.value.routes[0].ending.lineId).toBe('end'); expect(before.routes[0].ending.lineId).toBe(' end ');
    });
    it('adds only an optional manifest field and preserves unrelated opaque author data', () => {
        const opaque = { payload: { step: 0, type: 'for' } }, input = { opaque, readAnalytics: config(), scenes: { A: [] }, title: 'Game' }, before = structuredClone(input);
        const parsed = GameManifestSchema.parse(input); expect(parsed.readAnalytics?.routes).toHaveLength(1); expect(parsed.opaque).toEqual(opaque); expect(input).toEqual(before);
        expect(GameManifestSchema.safeParse({ scenes: {} }).success).toBe(true); expect(GameManifestSchema.safeParse({ readAnalytics: { routes: [route(), route(' ending ')] } }).success).toBe(false);
    });
    it.each([
        { routes: nullValue }, { routes: [{}] }, { routes: [{ ...route(), ending: { lineId: 'end', namespace: 'A' } }] },
        { routes: [{ ...route(), ending: reference('') }] }, { routes: [{ ...route(), ending: reference('A'.repeat(4097)) }] },
        { routes: [{ ...route(), ending: reference('A', 'x'.repeat(513)) }] }, { routes: [{ ...route(), ending: reference('A', ' ' ) }] },
        { routes: [{ ...route(), label: '' }] }, { routes: [{ ...route(), id: ' ' }] }, { routes: [{ ...route(), required: 'end' }] },
        { routes: [{ ...route(), required: [reference()], unknown: true }] }, { routes: [], unknown: true },
        { routes: [{ ...route(), required: [{ ...reference(), namespace: 'legacy' }] }] }, { routes: [route(), route(' ending ')] },
    ])('rejects malformed or ambiguous declaration %j', value => { expect(parseReadAnalyticsConfig(value).status).toBe('invalid'); });
    it('never invokes root/ref/array accessors or inherited JSON hooks', () => {
        const getter = vi.fn(), input = {}; Object.defineProperty(input, 'routes', { enumerable: true, get: getter });
        expect(parseReadAnalyticsConfig(input).status).toBe('invalid'); expect(ReadAnalyticsConfigSchema.safeParse(input).success).toBe(false);
        const array: unknown[] = []; Object.defineProperty(array, '0', { enumerable: true, get: getter }); expect(parseReadAnalyticsConfig({ routes: array }).status).toBe('invalid');
        const ending = reference(); Object.defineProperty(ending.unit, 'name', { enumerable: true, get: getter }); expect(parseReadAnalyticsConfig({ routes: [{ ...route(), ending }] }).status).toBe('invalid');
        const hook = vi.fn(); Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value: hook });
        try { expect(parseReadAnalyticsConfig(config()).status).toBe('ready'); } finally { Reflect.deleteProperty(Object.prototype, 'toJSON'); }
        expect(getter).not.toHaveBeenCalled(); expect(hook).not.toHaveBeenCalled();
    });
    it('bounds finite JSON nodes/depth/bytes/routes before accepting any partial definitions', () => {
        const cyclic: unknown[] = []; cyclic.push(cyclic);
        expect(parseReadAnalyticsConfig({ routes: cyclic }).status).toBe('invalid'); expect(parseReadAnalyticsConfig({ extra: Array.from({ length: 100_000 }, () => 0), routes: [route()] }).status).toBe('invalid');
        let deep: unknown = {}; for (let index = 0; index < 10; index++) deep = { child: deep };
        expect(parseReadAnalyticsConfig({ extra: deep, routes: [] }).status).toBe('invalid');
        expect(parseReadAnalyticsConfig({ routes: Array.from({ length: 256 }, (_, index) => route(String(index))) }).status).toBe('ready');
        expect(parseReadAnalyticsConfig({ routes: Array.from({ length: 257 }, (_, index) => route(String(index))) }).status).toBe('invalid');
        expect(parseReadAnalyticsConfig({ routes: Array.from({ length: 256 }, (_, index) => ({ ...route(String(index)), label: 'X'.repeat(4096) })) }).status).toBe('invalid');
    });
    it('does not cache schema success or mutate caller source across public parses', () => {
        const input = config(), schemas = vi.spyOn(SchemaRegistry, 'getCommandSchema'); expect(parseReadAnalyticsConfig(input).status).toBe('ready'); input.routes[0].ending.lineId = '';
        expect(parseReadAnalyticsConfig(input).status).toBe('invalid'); expect(schemas).not.toHaveBeenCalled();
    });
});
