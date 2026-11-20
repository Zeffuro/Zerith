import { describe, expect, it, vi } from 'vitest';

import { captureReadAnalyticsDeclarations } from '../readAnalyticsDeclarations';

const definition = () => ({ routes: [{ ending: { lineId: 'end', unit: { kind: 'scene', name: 'A' } }, id: 'ending', label: 'Ending', required: [] }] });
const nullPrototype = Object.getPrototypeOf(Object.prototype) as null;

describe('owned read declaration source snapshots', () => {
    it('captures absent and frozen valid declarations without modifying raw data', () => {
        const manifest = { readAnalytics: definition() }, before = structuredClone(manifest);
        const source = captureReadAnalyticsDeclarations(manifest);
        expect(source.parsed.status).toBe('ready'); expect(source.current()).toBe(true); expect(manifest).toEqual(before);
        expect(captureReadAnalyticsDeclarations().parsed.status).toBe('absent');
        expect(captureReadAnalyticsDeclarations({}).parsed.status).toBe('absent');
        if (source.parsed.status === 'ready') expect(Object.isFrozen(source.parsed.value.routes[0].ending.unit)).toBe(true);
    });
    it.each(['ending', 'requirements', 'label', 'prototype', 'descriptor'])('retires a nested %s mutation and cannot resurrect an observed old shape', kind => {
        const manifest = { readAnalytics: definition() }, route = manifest.readAnalytics.routes[0], source = captureReadAnalyticsDeclarations(manifest);
        if (kind === 'ending') route.ending.lineId = 'new';
        if (kind === 'requirements') route.required.push({} as never);
        if (kind === 'label') route.label = 'Changed';
        if (kind === 'prototype') Object.setPrototypeOf(route.ending.unit, nullPrototype);
        if (kind === 'descriptor') Object.defineProperty(route, 'label', { enumerable: false, value: 'Ending' });
        expect(source.current()).toBe(false);
        route.ending.lineId = 'end'; route.required.length = 0; route.label = 'Ending'; Object.setPrototypeOf(route.ending.unit, Object.prototype);
        Object.defineProperty(route, 'label', { configurable: true, enumerable: true, value: 'Ending', writable: true });
        expect(source.current()).toBe(false);
    });
    it('guards declaration insertion, removal and pointer replacement', () => {
        const manifest: { readAnalytics?: ReturnType<typeof definition> } = {};
        const absent = captureReadAnalyticsDeclarations(manifest); manifest.readAnalytics = definition(); expect(absent.current()).toBe(false);
        const valid = captureReadAnalyticsDeclarations(manifest); manifest.readAnalytics = definition(); expect(valid.current()).toBe(false);
        const replaced = captureReadAnalyticsDeclarations(manifest); delete manifest.readAnalytics; expect(replaced.current()).toBe(false);
    });
    it('never invokes root or nested accessors and still owns a stable invalid optional definition', () => {
        const getter = vi.fn(), manifest = {};
        Object.defineProperty(manifest, 'readAnalytics', { configurable: true, enumerable: true, get: getter });
        const root = captureReadAnalyticsDeclarations(manifest); expect(root.parsed.status).toBe('invalid'); expect(root.current()).toBe(true);
        const nested = { readAnalytics: definition() }; Object.defineProperty(nested.readAnalytics.routes[0].ending.unit, 'name', { configurable: true, enumerable: true, get: getter });
        const source = captureReadAnalyticsDeclarations(nested); expect(source.parsed.status).toBe('invalid'); expect(source.current()).toBe(true); expect(getter).not.toHaveBeenCalled();
    });
    it('captures malformed cycles as invalid data without walking forever', () => {
        const raw: { routes: unknown[] } = { routes: [] }; raw.routes.push(raw);
        const source = captureReadAnalyticsDeclarations({ readAnalytics: raw }); expect(source.parsed.status).toBe('invalid'); expect(source.current()).toBe(true);
        raw.routes.length = 0; expect(source.current()).toBe(false);
    });
    it('refuses oversized inspection work before returning a source permission', () => {
        const manifest = { readAnalytics: definition() }; manifest.readAnalytics.routes[0].label = 'x'.repeat(1024 * 1024);
        expect(() => captureReadAnalyticsDeclarations(manifest)).toThrow('inspection size limit');
    });
});
