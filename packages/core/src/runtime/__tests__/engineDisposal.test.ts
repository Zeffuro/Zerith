import { describe, expect, it, vi } from 'vitest';

import { disposeEngineResources, registerEngineDisposal } from '../engineDisposal';

describe('native Engine resource disposal', () => {
    it('runs each captured cleanup once without replacing Engine methods', () => {
        const engine = { destroy: () => {} }, original = engine.destroy;
        const first = vi.fn(), second = vi.fn();
        registerEngineDisposal(engine, first); registerEngineDisposal(engine, second);
        expect(engine.destroy).toBe(original);
        disposeEngineResources(engine); disposeEngineResources(engine);
        expect(first).toHaveBeenCalledOnce(); expect(second).toHaveBeenCalledOnce();
    });

    it('unregisters without executing or retaining an active callback', () => {
        const cleanup = vi.fn(), engine = {}; const unregister = registerEngineDisposal(engine, cleanup);
        unregister(); unregister(); disposeEngineResources(engine);
        expect(cleanup).not.toHaveBeenCalled();
    });

    it('runs the whole claimed snapshot and aggregates failures before returning', () => {
        const calls: number[] = [], engine = {}, first = new Error('First'), second = new Error('Second');
        registerEngineDisposal(engine, () => { calls.push(1); unregister(); throw first; });
        const unregister = registerEngineDisposal(engine, () => { calls.push(2); throw second; });
        registerEngineDisposal(engine, () => { calls.push(3); });
        let error: unknown; try { disposeEngineResources(engine); } catch (error_) { error = error_; }
        expect(calls).toEqual([1, 2, 3]); expect(error).toBeInstanceOf(AggregateError);
        expect((error as AggregateError).errors).toEqual([first, second]); disposeEngineResources(engine);
        expect(calls).toEqual([1, 2, 3]);
    });

    it('closes before callbacks and executes reentrant/late registrations immediately', () => {
        const calls: string[] = [], engine = {};
        registerEngineDisposal(engine, () => {
            calls.push('old'); disposeEngineResources(engine);
            const unregister = registerEngineDisposal(engine, () => { calls.push('new'); }); unregister();
        });
        disposeEngineResources(engine);
        registerEngineDisposal(engine, () => { calls.push('late'); });
        disposeEngineResources(engine); expect(calls).toEqual(['old', 'new', 'late']);
    });

    it('immediately cleans own destroyed data without reading accessors or inherited values', () => {
        const cleanup = vi.fn(), getter = vi.fn(() => true);
        const accessor = Object.defineProperty({}, 'destroyed', { get: getter });
        const inherited = Object.create({ destroyed: true }) as object;
        registerEngineDisposal(accessor, cleanup); registerEngineDisposal(inherited, cleanup);
        expect(getter).not.toHaveBeenCalled(); expect(cleanup).not.toHaveBeenCalled();
        disposeEngineResources(accessor); disposeEngineResources(inherited); expect(cleanup).toHaveBeenCalledTimes(2);
        registerEngineDisposal({ destroyed: true }, cleanup); expect(cleanup).toHaveBeenCalledTimes(3);
    });

    it('permanently closes after observing destroyed data even if that data later changes', () => {
        const calls: string[] = [], engine = { destroyed: false };
        registerEngineDisposal(engine, () => { calls.push('old'); });
        engine.destroyed = true;
        registerEngineDisposal(engine, () => { calls.push('new'); });
        engine.destroyed = false;
        registerEngineDisposal(engine, () => { calls.push('late'); });
        expect(calls).toEqual(['old', 'new', 'late']);
        disposeEngineResources(engine); expect(calls).toEqual(['old', 'new', 'late']);
        const already = { destroyed: true }, cleanup = vi.fn();
        registerEngineDisposal(already, cleanup); already.destroyed = false;
        registerEngineDisposal(already, cleanup); expect(cleanup).toHaveBeenCalledTimes(2);
    });

    it('keeps other owners independent when a late callback throws', () => {
        const cleanup = vi.fn(), first = {}, second = {}; disposeEngineResources(first);
        expect(() => registerEngineDisposal(first, () => { throw new Error('Late failure'); })).toThrow('Late failure');
        registerEngineDisposal(second, cleanup); expect(cleanup).not.toHaveBeenCalled();
        disposeEngineResources(second); expect(cleanup).toHaveBeenCalledOnce();
    });
});
