import type { Engine } from '@zeffuro/zerith-core';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ReadProgressManager } from '../../../../core/src/managers/ReadProgressManager';
import { bindPreviewReadScope, createPreviewReadScope, getPreviewReadStatus } from '../previewReadScope';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function scope(path: string, id = 'shared') {
    const value = await createPreviewReadScope(path, { id }, () => true);
    return value?.options.authoredReadStorageKey;
}

describe('editor authored read scope', () => {
    it('separates roots and game identities while preserving spelling and supported separators', async () => {
        expect(await scope('F:\\Project\\Game\\')).toBe(await scope('F:/Project/Game/'));
        expect(await scope('/Project/Game')).not.toBe(await scope('/Other/Game'));
        expect(await scope('/Project/Game')).not.toBe(await scope('/project/Game'));
        expect(await scope('F:/Project/Game')).not.toBe(await scope('f:/Project/Game'));
        expect(await scope('/Project/Game')).not.toBe(await scope('/Project/Game', 'other'));
        expect(await scope('//server/share')).not.toBe(await scope('/server/share'));
        expect(await scope('/Project/Game', ' shared ')).toBe(await scope('/Project/Game'));
        expect(await scope('/Game-' + '雪'.repeat(10_000))).toHaveLength(97);
        expect(await scope('virtual-project')).toBeDefined();
    });
    it('uses the stable game id before title and never includes project generations or active files', async () => {
        const first = await createPreviewReadScope('/Project', { id: 'id', title: 'First' }, () => true);
        const next = await createPreviewReadScope('/Project', { id: 'id', title: 'Other' }, () => true);
        const fallback = await createPreviewReadScope('/Project', { title: ' Game ' }, () => true);
        expect(first?.options.authoredReadStorageKey).toBe(next?.options.authoredReadStorageKey);
        const explicit = await createPreviewReadScope('/Project', { id: 'Game' }, () => true);
        expect(fallback?.options.authoredReadStorageKey).toBe(explicit?.options.authoredReadStorageKey);
        expect(first?.options.untrackedReadScenes).toEqual(['preview']); expect(Object.isFrozen(first?.options.untrackedReadScenes)).toBe(true);
    });
    it.each([undefined, '', '.', '../Game', 'F:', 'F:Game', '//', 'x\u0000y', 'x'.repeat(32_769)])('keeps unknown root %s explicitly untracked', async root => {
        const scope = await createPreviewReadScope(root, { id: 'shared' }, () => true);
        expect(scope?.options.authoredReadTracking).toBe(false); expect(scope?.options.authoredReadStorageKey).toBeUndefined();
    });
    it('does not execute manifest accessors or silently use a shared authored bucket', async () => {
        const get = vi.fn(), manifest = {}; Object.defineProperty(manifest, 'id', { get });
        const denied = await createPreviewReadScope('/Project', manifest, () => true);
        expect(denied?.options.authoredReadTracking).toBe(false); expect(get).not.toHaveBeenCalled();
    });
    it('retains visual-preview options without crypto or after digest failure', async () => {
        vi.stubGlobal('crypto', {});
        const missing = await createPreviewReadScope('/Project', {}, () => true);
        expect(missing?.options).toEqual({ authoredReadTracking: false, untrackedReadScenes: ['preview'] });
        vi.stubGlobal('crypto', { subtle: { digest: () => Promise.reject(new Error('digest unavailable')) } });
        const failure = await createPreviewReadScope('/Project', {}, () => true);
        expect(failure?.options.authoredReadTracking).toBe(false);
    });
    it('keeps invalid digest or ill-formed Unicode untracked without collapsing distinct roots', async () => {
        vi.stubGlobal('crypto', { subtle: { digest: () => Promise.resolve(new ArrayBuffer(0)) } });
        const invalid = await createPreviewReadScope('/Project', {}, () => true);
        const unicode = await createPreviewReadScope('/Project-\uD800', {}, () => true);
        expect(invalid?.options.authoredReadTracking).toBe(false); expect(unicode?.options.authoredReadTracking).toBe(false);
    });
    it.each(['owner', 'manifest'])('refuses stale %s completion after hashing instead of rebinding', async kind => {
        let owns = true;
        let release!: (value: ArrayBuffer) => void;
        vi.stubGlobal('crypto', { subtle: { digest: () => new Promise<ArrayBuffer>(resolve => { release = resolve; }) } });
        const manifest = { id: 'A' }, pending = createPreviewReadScope('/Project', manifest, () => owns);
        if (kind === 'owner') owns = false; else manifest.id = 'B';
        release(new ArrayBuffer(32)); expect(await pending).toBeUndefined();
    });
    it('publishes only an owned read-only status and clears exactly its own binding', async () => {
        const engine = { readProgress: {} } as unknown as Engine; let live = true;
        const old = (await createPreviewReadScope('/A', {}, () => true))!;
        const current = (await createPreviewReadScope('/B', {}, () => live))!;
        const detachOld = bindPreviewReadScope(engine, old);
        const detach = bindPreviewReadScope(engine, current); detachOld();
        expect(getPreviewReadStatus(engine)).toEqual({ enabled: true, key: current.options.authoredReadStorageKey });
        expect(Object.isFrozen(getPreviewReadStatus(engine))).toBe(true); live = false; expect(getPreviewReadStatus(engine)).toBeUndefined();
        detach(); expect(getPreviewReadStatus(engine)).toBeUndefined();
    });
    it.each(['missing', 'accessor', 'replaced', 'descriptor'])('refuses %s manager bindings without invoking getters or stale scope callbacks', async mode => {
        const manager = {}, engine = { readProgress: manager } as unknown as Engine, getter = vi.fn(), scopeCurrent = vi.fn(() => true);
        const scope = (await createPreviewReadScope('/A', {}, () => true))!;
        const nativeScope = { ...scope, current: scopeCurrent };
        if (mode === 'missing') Reflect.deleteProperty(engine, 'readProgress');
        if (mode === 'accessor') Object.defineProperty(engine, 'readProgress', { configurable: true, get: getter });
        const detach = bindPreviewReadScope(engine, nativeScope);
        if (mode === 'replaced') Reflect.set(engine, 'readProgress', {});
        if (mode === 'descriptor') Object.defineProperty(engine, 'readProgress', { configurable: true, enumerable: false, value: manager, writable: true });
        expect(getPreviewReadStatus(engine)).toBeUndefined(); expect(getter).not.toHaveBeenCalled(); expect(scopeCurrent).not.toHaveBeenCalled(); detach();
    });
    it('rechecks manager identity after a reentrant scope callback and never resurrects a retired binding', async () => {
        const original = {}, engine = { readProgress: original } as unknown as Engine; let armed = true;
        const scope = (await createPreviewReadScope('/A', {}, () => true))!;
        const detach = bindPreviewReadScope(engine, { ...scope, current: () => { if (armed) { armed = false; Reflect.set(engine, 'readProgress', {}); } return true; } });
        expect(getPreviewReadStatus(engine)).toBeUndefined(); Reflect.set(engine, 'readProgress', original); expect(getPreviewReadStatus(engine)).toBeUndefined();
        detach(); const fresh = bindPreviewReadScope(engine, scope); expect(getPreviewReadStatus(engine)?.enabled).toBe(true); fresh();
    });
    it('retains retirement observed by a nested status call after the outer callback restores the manager', async () => {
        const original = {}, engine = { readProgress: original } as unknown as Engine;
        const scope = (await createPreviewReadScope('/A', {}, () => true))!;
        let inner: unknown, nested = false;
        const detach = bindPreviewReadScope(engine, { ...scope, current: () => {
            if (!nested) {
                nested = true; Reflect.set(engine, 'readProgress', {}); inner = getPreviewReadStatus(engine);
                Reflect.set(engine, 'readProgress', original);
            }
            return true;
        } });
        expect(getPreviewReadStatus(engine)).toBeUndefined(); expect(inner).toBeUndefined(); expect(getPreviewReadStatus(engine)).toBeUndefined(); detach();
    });
    it('contains a throwing scope proof and refuses a getter installed during its callback', async () => {
        const engine = { readProgress: {} } as unknown as Engine, getter = vi.fn(), scope = (await createPreviewReadScope('/A', {}, () => true))!;
        const detach = bindPreviewReadScope(engine, { ...scope, current: () => { Object.defineProperty(engine, 'readProgress', { configurable: true, get: getter }); throw new Error('Scope retired'); } });
        expect(getPreviewReadStatus(engine)).toBeUndefined(); expect(getter).not.toHaveBeenCalled(); detach();
    });
    it('isolates real authored macro observations by project without touching legacy saves or preferences', async () => {
        const values = new Map([['legacy', 'legacy bytes'], ['preferences', 'settings'], ['save-slot', 'saved']]);
        const storage = { getItem: (key: string) => values.get(key), removeItem: (key: string) => { values.delete(key); }, setItem: (key: string, value: string) => { values.set(key, value); } };
        const first = (await createPreviewReadScope('/A', { id: 'same' }, () => true))!, second = (await createPreviewReadScope('/B', { id: 'same' }, () => true))!;
        const a = new ReadProgressManager(storage, undefined, 'legacy', { authoredStorageKey: first.options.authoredReadStorageKey });
        const b = new ReadProgressManager(storage, undefined, 'legacy', { authoredStorageKey: second.options.authoredReadStorageKey });
        const reference = { lineId: 'shared', unit: { kind: 'macro' as const, name: 'conversation' } };
        a.markReadAuthored(reference, first.current); expect(a.hasReadAuthored(reference, first.current)).toBe(true); expect(b.hasReadAuthored(reference, second.current)).toBe(false);
        expect(values.get('legacy')).toBe('legacy bytes'); expect(values.get('save-slot')).toBe('saved'); expect(values.get('preferences')).toBe('settings');
    });
});
