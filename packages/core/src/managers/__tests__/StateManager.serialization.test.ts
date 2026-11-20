import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Serializable } from '../../types';

import { createEventBusMock } from '../../test-utils/audioHarness';
import { SaveManager } from '../SaveManager';
import { StateManager } from '../StateManager';

afterEach(() => { vi.unstubAllGlobals(); });

describe('state JSON dictionary semantics', () => {
    it('ignores inherited state getters and safely shadows inherited setters', () => {
        const manager = new StateManager(createEventBusMock());
        const get = vi.fn(() => { throw new Error('inherited getter'); });
        const set = vi.fn(() => { throw new Error('inherited setter'); });
        const prototype = Object.defineProperty({}, 'hidden', { get, set });
        for (const dictionary of [manager.state, manager.persistentState]) Object.setPrototypeOf(dictionary, prototype);

        expect(manager.get('hidden')).toBeUndefined();
        expect(manager.getPersistent('hidden')).toBeUndefined();
        expect(manager.get('toString')).toBeUndefined();
        manager.set('hidden', 1);
        manager.setPersistent('hidden', 2);
        expect(manager.get('hidden')).toBe(1);
        expect(manager.getPersistent('hidden')).toBe(2);
        expect(get).not.toHaveBeenCalled();
        expect(set).not.toHaveBeenCalled();
    });

    it.each(['__proto__', 'constructor', 'toString'])('preserves own %s in nested state and persistent values', (key) => {
        const manager = new StateManager(createEventBusMock());
        const value = JSON.parse(`{"${key}":{"${key}":3}}`) as Serializable;
        manager.set(key, value);
        manager.setPersistent(key, value);

        expect(Object.hasOwn(manager.state, key)).toBe(true);
        expect(Object.hasOwn(manager.persistentState, key)).toBe(true);
        expect(manager.get(key)).toEqual(value);
        expect(manager.getPersistent(key)).toEqual(value);
        expect(Object.getPrototypeOf(manager.state)).toBe(Object.prototype);
        expect(Object.getPrototypeOf(manager.get(key))).toBe(Object.prototype);
    });

    it('filters unsupported values while ignoring inherited nested keys and array holes', () => {
        const manager = new StateManager(createEventBusMock());
        const inherited = vi.fn(() => { throw new Error('inherited item'); });
        const value = Object.assign(Object.create(Object.defineProperty({}, 'hidden', { get: inherited })) as Record<string, unknown>, { keep: 1, omit: () => 1 });
        const array = [1, 0, undefined, () => 1, 2];
        Reflect.deleteProperty(array, 1);
        Object.setPrototypeOf(array, Object.defineProperty([], '1', { get: inherited }));
        manager.set('object', value);
        manager.set('array', array);
        expect(manager.get('object')).toEqual({ keep: 1 });
        expect(manager.get('array')).toEqual([1, 2]);
        expect(inherited).not.toHaveBeenCalled();
    });

    it.each([false, true])('round trips reserved user/system/global keys through actual saves (fallback=%s)', async (fallback) => {
        if (fallback) vi.stubGlobal('structuredClone', void 0);
        const manager = new StateManager(createEventBusMock());
        const values = JSON.parse('{"__proto__":{"__proto__":1},"constructor":2,"toString":3}') as Record<string, Serializable>;
        manager.replaceState(values);
        manager.loadPersistentState(values);
        manager.system.sprites = JSON.parse('{"__proto__":{"pose":"normal"}}') as typeof manager.system.sprites;
        manager.system.weather = JSON.parse('{"__proto__":{"id":"__proto__","preset":"rain"}}') as typeof manager.system.weather;
        const stored = new Map<string, string>();
        const saves = new SaveManager({
            getCurrentSceneName: () => '__proto__',
            getLastSavePoint: () => 0,
            getStateSnapshot: () => manager.state,
            getSystemSnapshot: () => manager.system,
            logInfo: vi.fn(),
            logWarn: vi.fn(),
            serializeItems: () => [],
        }, {
            getItem: key => stored.get(key),
            removeItem: key => { stored.delete(key); },
            setItem: (key, value) => { stored.set(key, value); },
        });
        saves.save(1);
        saves.saveGlobalState(manager.persistentState);
        manager.clear();
        const loaded = await saves.load(1);
        expect(loaded).toBeDefined();
        manager.replaceState(loaded!.state, loaded!.system);
        manager.loadPersistentState(saves.loadGlobalState());

        expect(manager.state).toEqual(values);
        expect(manager.persistentState).toEqual(values);
        expect(Object.hasOwn(manager.state, '__proto__')).toBe(true);
        expect(Object.hasOwn(manager.system.sprites, '__proto__')).toBe(true);
        expect(Object.hasOwn(manager.system.weather, '__proto__')).toBe(true);
        expect(manager.system.weather.__proto__).toMatchObject({ id: '__proto__', preset: 'rain' });
        expect(Object.getPrototypeOf(manager.state)).toBe(Object.prototype);
        expect(Object.getPrototypeOf(manager.system.weather)).toBe(Object.prototype);
    });

    it.each([false, true])('loads sparse arrays without inherited indexed getters (fallback=%s)', (fallback) => {
        if (fallback) vi.stubGlobal('structuredClone', void 0);
        const manager = new StateManager(createEventBusMock());
        const inherited = vi.fn(() => { throw new Error('inherited array item'); });
        const array = [1, 2, 3];
        Reflect.deleteProperty(array, 1);
        Object.setPrototypeOf(array, Object.defineProperty([], '1', { get: inherited }));
        manager.loadPersistentState({ array });
        manager.replaceState({ array });
        for (const cloned of [manager.get<number[]>('array')!, manager.getPersistent<number[]>('array')!]) {
            expect(cloned.length).toBe(3);
            expect(Object.hasOwn(cloned, 1)).toBe(false);
            expect(cloned[0]).toBe(1);
            expect(cloned[2]).toBe(3);
        }
        expect(inherited).not.toHaveBeenCalled();
    });
});

describe('finite state policy', () => {
    it.each(['set', 'setPersistent', 'loadPersistentState', 'replaceState'] as const)('reads accessor values once and rejects later nonfinite %s snapshots', (method) => {
        const emit = vi.fn();
        const manager = new StateManager(createEventBusMock({ emit }));
        const get = vi.fn().mockReturnValueOnce(1).mockReturnValueOnce(Number.POSITIVE_INFINITY);
        const value = Object.defineProperty({}, 'amount', { enumerable: true, get }) as Record<string, Serializable>;
        const write = () => {
            if (method === 'set' || method === 'setPersistent') manager[method]('payload', value);
            else manager[method]({ payload: value });
        };
        write();
        const dictionary = method === 'set' || method === 'replaceState' ? manager.state : manager.persistentState;
        expect(dictionary.payload).toEqual({ amount: 1 });
        expect(get).toHaveBeenCalledTimes(1);
        const previous = { persistent: manager.persistentState, state: manager.state, system: manager.system };
        emit.mockClear();
        expect(write).toThrowError(/finite.*payload.amount/i);
        expect(manager.state).toBe(previous.state);
        expect(manager.persistentState).toBe(previous.persistent);
        expect(manager.system).toBe(previous.system);
        expect(dictionary.payload).toEqual({ amount: 1 });
        expect(emit).not.toHaveBeenCalled();
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('rejects nonfinite %s atomically in every state entry point', (number) => {
        const emit = vi.fn();
        const events = createEventBusMock({ emit });
        const manager = new StateManager(events);
        manager.set('kept', 1);
        manager.setPersistent('kept', 2);
        manager.system.items.push('badge');
        emit.mockClear();
        const previous = { persistent: manager.persistentState, state: manager.state, system: manager.system };
        const invalid = { early: 3, nested: [4, { amount: number }] };
        const attempts = [
            () => manager.set('kept', number),
            () => manager.set('kept', invalid),
            () => manager.setPersistent('kept', invalid),
            () => manager.loadPersistentState(invalid),
            () => manager.replaceState(invalid),
            () => manager.replaceState({ replacement: true }, { ...manager.system, sprites: { juno: { x: number } } }),
        ];
        for (const attempt of attempts) {
            expect(attempt).toThrowError(/finite.*(?:kept|nested|sprites)/i);
            expect(manager.state).toBe(previous.state);
            expect(manager.persistentState).toBe(previous.persistent);
            expect(manager.system).toBe(previous.system);
            expect(manager.state).toEqual({ kept: 1 });
            expect(manager.persistentState).toEqual({ kept: 2 });
            expect(manager.system.items).toEqual(['badge']);
            expect(emit).not.toHaveBeenCalled();
        }
    });
});
