import { describe, expect, it, vi } from 'vitest';

import { snapshotNarrativePayload } from '../narrativeCheckpointPayload';

function input() {
    return { history: [{ readState: { lineId: 'line', namespace: 'intro', wasRead: false }, speaker: '', text: 'Opening', timestamp: 1 }], items: [{ description: 'Opened', id: 'letter', name: 'Letter', opaque: { step: 0, type: 'for' }, opened: true, type: 'evidence' }], state: { route: 'left' },
        system: { background: '/cafe.png', items: ['stale'], sprites: { guide: { pose: 'smile', x: 120 } }, weather: { rain: { id: 'rain', preset: 'rain' } } },
        version: 1 };
}

describe('detached narrative checkpoint payloads', () => {
    it('ignores inherited optional dialogue/read metadata without evaluating accessors', () => {
        const source = input();
        Reflect.deleteProperty(source.history[0], 'readState');
        const getter = vi.fn();
        const keys = ['dialogue', 'readState'];
        const previous = keys.map(key => Object.getOwnPropertyDescriptor(Object.prototype, key));
        for (const key of keys) Object.defineProperty(Object.prototype, key, { configurable: true, get: getter });
        let result: ReturnType<typeof snapshotNarrativePayload>;
        try { result = snapshotNarrativePayload(source); }
        finally {
            for (const [index, key] of keys.entries()) {
                if (previous[index]) Object.defineProperty(Object.prototype, key, previous[index]);
                else Reflect.deleteProperty(Object.prototype, key);
            }
        }
        expect(getter).not.toHaveBeenCalled();
        expect(Object.hasOwn(result.system, 'dialogue')).toBe(false);
        expect(Object.hasOwn(result.history[0], 'readState')).toBe(false);
    });
    it('preserves complete updated inventory and opaque metadata while refreshing system membership/history', () => {
        const source = input();
        const snapshot = snapshotNarrativePayload(source);
        expect(snapshot.items[0]).toMatchObject({ opaque: { step: 0, type: 'for' }, opened: true });
        expect(snapshot.system.items).toEqual(['letter']);
        expect(snapshot.system.history).toEqual(snapshot.history);
        source.state.route = 'right'; source.items[0].opened = false; source.system.sprites.guide.x = 999;
        expect(snapshot.state.route).toBe('left'); expect(snapshot.items[0].opened).toBe(true); expect(snapshot.system.sprites.guide.x).toBe(120);
        expect(source.system.items).toEqual(['stale']);
    });

    it('retains special own identities and payload fields without changing prototypes', () => {
        const source = input();
        source.state = JSON.parse('{"__proto__":{"kept":true},"constructor":"data"}') as typeof source.state;
        const snapshot = snapshotNarrativePayload(source);
        expect(Object.getPrototypeOf(snapshot.state)).toBe(Object.prototype);
        expect(Object.hasOwn(snapshot.state, '__proto__')).toBe(true);
        expect(snapshot.state.__proto__).toEqual({ kept: true });
    });

    it('refuses persistent/read-progress/player-preference top-level fields rather than absorbing them', () => {
        for (const key of ['persistent', 'readProgress', 'preferences']) expect(() => snapshotNarrativePayload({ ...input(), [key]: {} })).toThrow('shape');
    });

    it('rejects malformed inventory, history and visual state before returning any snapshot', () => {
        const candidates: unknown[] = [JSON.parse('null') as unknown, { ...input(), items: [{ description: '', id: 'letter', name: 'Letter' }] },
            { ...input(), items: [...input().items, ...input().items] }, { ...input(), history: [{ speaker: '', text: '', timestamp: Number.NaN }] },
            { ...input(), system: { ...input().system, sprites: { guide: { x: 'wrong' } } } },
            { ...input(), system: { ...input().system, weather: { effect: { id: 'x', preset: 'unknown' } } } }];
        for (const candidate of candidates) expect(() => snapshotNarrativePayload(candidate)).toThrow();
    });

    it('does not evaluate getters and bounds finite payload data independently of executable grammar', () => {
        const getter = vi.fn();
        const source = input();
        Object.defineProperty(source.state, 'accessor', { enumerable: true, get: getter });
        expect(() => snapshotNarrativePayload(source)).toThrow('data properties');
        expect(getter).not.toHaveBeenCalled();
        expect(() => snapshotNarrativePayload({ ...input(), state: { huge: 'x'.repeat(1024 * 1024) } })).toThrow('byte budget');
    });
});
