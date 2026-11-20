import type { ExecutionContext } from '@zeffuro/zerith-core';

import { describe, expect, it, vi } from 'vitest';

import type { DebugRunBinding, DebugRunHold } from '../debugRunSession';

import { createDebugRunSession } from '../debugRunSession';

function binding(execution: ExecutionContext, current = () => true): DebugRunBinding {
    if (execution.provenance.origin.kind !== 'authored') throw new Error('Authored fixture required.');
    const { path, unit } = execution.provenance.origin.address;
    const selector = Object.freeze({ kind: execution.commandType === 'label' ? 'label' as const : 'lineId' as const, value: String(execution.occurrence) });
    return Object.freeze({ current, target: Object.freeze({ key: JSON.stringify([unit.kind, unit.name, selector.kind, selector.value]), path: Object.freeze([...path]), selector, unit: Object.freeze({ ...unit }) }) });
}
function context(path: number, type = 'dialogue'): ExecutionContext {
    return Object.freeze<ExecutionContext>({ commandType: type, executionScene: 'B', generation: 1, occurrence: path + 1,
        provenance: { frames: [], iterations: [], origin: { address: { path: [path], unit: { kind: 'macro', name: 'inner/a:猫' } }, kind: 'authored' } } });
}
function fixture() {
    const contexts = { a: context(0), b: context(1), label: context(2, 'label') };
    const hooks: { acquire?: () => void; owns?: () => void; release?: () => void; stop?: () => void } = {};
    const records = new Map<ExecutionContext, { active: boolean; hold: DebugRunHold; release: ReturnType<typeof vi.fn> }>();
    const listeners = new Set<(execution: ExecutionContext) => void>();
    let allowed = true, owner = true;
    const acquire = vi.fn((execution: ExecutionContext) => {
        hooks.acquire?.();
        if (!allowed) return;
        const record = { active: true, hold: {} as DebugRunHold, release: vi.fn() };
        record.release.mockImplementation(() => { record.active = false; hooks.release?.(); });
        record.hold = Object.freeze({ current: () => record.active, release: record.release });
        records.set(execution, record);
        return record.hold;
    });
    const stop = vi.fn((hold: DebugRunHold, execution: ExecutionContext) => { const record = records.get(execution); if (record?.hold === hold) record.active = false; hooks.stop?.(); });
    const owns = vi.fn(() => { hooks.owns?.(); return owner; });
    const session = createDebugRunSession({ acquire, current: (hold, execution) => { const record = records.get(execution); return record?.active === true && record.hold === hold; }, owns, stop,
        subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
    const notify = (execution: ExecutionContext) => { const pending = [...listeners]; for (const listener of pending) listener(execution); };
    const emit = (execution: ExecutionContext) => { for (const record of records.values()) record.active = false; notify(execution); };
    return { acquire, contexts, emit, hooks, listeners, notify, owns, records, session, setAllowed: (value: boolean) => { allowed = value; }, setOwner: (value: boolean) => { owner = value; }, stop };
}

describe('source-bound debug session orchestration', () => {
    it('does not revive a permanently retired host owner after an observed ABA', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a)]); h.emit(h.contexts.a);
        h.setOwner(false); h.session.refresh(); h.setOwner(true);
        expect(h.session.arm([binding(h.contexts.a)])).toBe(false);
        expect(h.session.getSnapshot().phase).toBe('retired'); expect(h.stop).toHaveBeenCalledOnce();
    });
    it('keeps observed source retirement latched until a fresh binding is explicitly supplied', () => {
        const h = fixture(); let ready = true;
        const original = binding(h.contexts.a, () => ready);
        h.session.arm([original]); h.emit(h.contexts.a); ready = false; h.session.refresh(); ready = true; h.session.refresh();
        expect(h.session.continue()).toBe(false); expect(h.session.rebindHeld(original)).toBe(false);
        expect(h.session.rebindHeld(binding(h.contexts.a))).toBe(true); expect(h.session.continue()).toBe(true);
    });

    it.each(['initial', 'refresh'] as const)('rechecks native lifetime after the last host owner callback during %s publication', phase => {
        const h = fixture(); let retire = phase === 'initial';
        h.session.arm([binding(h.contexts.a, () => {
            if (retire) h.hooks.owns = () => { h.hooks.owns = undefined; h.records.get(h.contexts.a)!.active = false; };
            return true;
        })]);
        h.emit(h.contexts.a);
        if (phase === 'refresh') { retire = true; h.session.refresh(); }
        expect(h.session.getSnapshot().phase).not.toBe('held');
        expect(h.records.get(h.contexts.a)!.release).toHaveBeenCalledOnce();
    });

    it.each(['a', 'label'] as const)('holds an exact authored %s target under another execution scene and continues once', name => {
        const h = fixture(), execution = h.contexts[name];
        expect(h.session.arm([binding(execution)])).toBe(true); h.emit(execution);
        expect(h.session.getSnapshot()).toMatchObject({ execution, phase: 'held' });
        const record = h.records.get(execution)!;
        expect(h.session.continue()).toBe(true); expect(record.release).toHaveBeenCalledOnce(); expect(h.stop).not.toHaveBeenCalled();
        expect(h.session.continue()).toBe(false); h.session.dispose(); expect(record.release).toHaveBeenCalledOnce(); expect(h.listeners.size).toBe(0);
    });
    it('does not promote a matching unsupported event to a held state', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a)]); h.setAllowed(false); h.emit(h.contexts.a);
        expect(h.session.getSnapshot().phase).toBe('unavailable'); expect(h.session.continue()).toBe(false);
        h.setAllowed(true); h.emit(h.contexts.a); expect(h.session.getSnapshot().phase).toBe('held');
    });
    it('ignores opaque/generated origins and source accessors without invoking them', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a)]);
        const generated = { ...h.contexts.a, provenance: { ...h.contexts.a.provenance } };
        Reflect.set(generated.provenance, 'origin', { kind: 'generated' }); h.notify(generated);
        const accessor = { ...h.contexts.a }, getter = vi.fn(); Object.defineProperty(accessor, 'provenance', { get: getter }); h.notify(accessor);
        expect(getter).not.toHaveBeenCalled(); expect(h.acquire).not.toHaveBeenCalled();
    });
    it('retains a valid stop when a forged matching notification arrives outside native acquisition', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a)]); h.emit(h.contexts.a);
        h.notify({ ...h.contexts.a });
        expect(h.session.getSnapshot()).toMatchObject({ execution: h.contexts.a, phase: 'held' }); expect(h.acquire).toHaveBeenCalledOnce();
    });
    it('keeps a pending source stop until an explicitly refreshed binding proves the same entry', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a, () => false)]); h.emit(h.contexts.a);
        expect(h.session.getSnapshot().phase).toBe('source-stale'); expect(h.session.continue()).toBe(false);
        expect(h.records.get(h.contexts.a)!.release).not.toHaveBeenCalled();
        expect(h.session.rebindHeld(binding(h.contexts.b))).toBe(false);
        expect(h.session.rebindHeld(binding(h.contexts.a))).toBe(true); expect(h.session.continue()).toBe(true);
    });
    it('never lets an older source callback replace a newer held entry', () => {
        const h = fixture(); let first = true;
        h.session.arm([binding(h.contexts.a, () => { if (first) { first = false; h.emit(h.contexts.b); } return true; }), binding(h.contexts.b)]);
        h.emit(h.contexts.a);
        expect(h.session.getSnapshot()).toMatchObject({ execution: h.contexts.b, phase: 'held' });
        expect(h.records.get(h.contexts.a)!.release).toHaveBeenCalledOnce(); expect(h.records.get(h.contexts.b)!.release).not.toHaveBeenCalled();
        h.session.dispose(); expect(h.records.get(h.contexts.b)!.release).toHaveBeenCalledOnce();
    });
    it('stops a genuinely held old runtime when its permanent owner disappears during source inspection', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a, () => { h.setOwner(false); return true; })]); h.emit(h.contexts.a);
        expect(h.stop).toHaveBeenCalledOnce(); expect(h.records.get(h.contexts.a)!.release).toHaveBeenCalledOnce();
        expect(h.session.getSnapshot().phase).not.toBe('held');
    });
    it('stops even if owner retirement also supersedes the attempt with a refused arm', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a, () => { h.setOwner(false); h.session.arm([]); return true; })]); h.emit(h.contexts.a);
        expect(h.stop).toHaveBeenCalledOnce(); expect(h.records.get(h.contexts.a)!.release).toHaveBeenCalledOnce();
    });
    it('retires a native stop without trying to stop a newer runtime', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a)]); h.emit(h.contexts.a);
        h.records.get(h.contexts.a)!.active = false; h.session.refresh();
        expect(h.session.getSnapshot().phase).toBe('retired'); expect(h.stop).not.toHaveBeenCalled(); expect(h.records.get(h.contexts.a)!.release).toHaveBeenCalledOnce();
    });
    it('rechecks native lifetime after a source callback silently retires the native entry', () => {
        const h = fixture(); let retire = false;
        h.session.arm([binding(h.contexts.a, () => { if (retire) h.records.get(h.contexts.a)!.active = false; return true; })]); h.emit(h.contexts.a);
        retire = true; h.session.refresh(); expect(h.session.getSnapshot().phase).toBe('retired');
    });
    it('preserves a newer stop created by a continuation callback', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a), binding(h.contexts.b)]); h.emit(h.contexts.a);
        h.hooks.release = () => { h.hooks.release = undefined; h.emit(h.contexts.b); };
        expect(h.session.continue()).toBe(true); expect(h.session.getSnapshot()).toMatchObject({ execution: h.contexts.b, phase: 'held' });
    });
    it('rebinds all alternate authored addresses while continuing the held entry', () => {
        const h = fixture();
        let original = true;
        h.session.arm([binding(h.contexts.a, () => original), binding(h.contexts.b, () => original)]);
        h.emit(h.contexts.a);
        const fresh = binding(h.contexts.a);
        expect(h.session.rebindHeld(fresh, [fresh, binding(h.contexts.b)])).toBe(true);
        original = false;
        expect(h.session.continue()).toBe(true);
        h.emit(h.contexts.b);
        expect(h.session.getSnapshot()).toMatchObject({ execution: h.contexts.b, phase: 'held' });
    });
    it('does not run source/native/owner proofs while reading a published DTO', () => {
        const h = fixture(), source = vi.fn(() => true); h.session.arm([binding(h.contexts.a, source)]); h.emit(h.contexts.a);
        source.mockClear(); h.owns.mockClear(); const snapshot = h.session.getSnapshot();
        for (let index = 0; index < 1000; index++) expect(h.session.getSnapshot()).toBe(snapshot);
        expect(source).not.toHaveBeenCalled(); expect(h.owns).not.toHaveBeenCalled(); expect(Object.isFrozen(snapshot)).toBe(true);
    });
    it('contains optional adapter failure and still releases acquired resources on cancellation', () => {
        const h = fixture(); h.session.arm([binding(h.contexts.a)]); h.hooks.acquire = () => { throw new Error('Unavailable'); };
        expect(() => h.emit(h.contexts.a)).not.toThrow(); expect(h.session.getSnapshot().phase).toBe('unavailable');
        h.hooks.acquire = undefined; h.emit(h.contexts.a); h.hooks.stop = () => { throw new Error('Cleanup'); };
        expect(() => h.session.dispose()).not.toThrow(); expect(h.records.get(h.contexts.a)!.release).toHaveBeenCalledOnce(); expect(h.listeners.size).toBe(0);
    });
    it('rejects duplicate addresses and oversized arm requests without replacing the current plan', () => {
        const h = fixture(), entry = binding(h.contexts.a); expect(h.session.arm([entry])).toBe(true);
        expect(h.session.arm([entry, entry])).toBe(false); expect(h.session.arm(Array.from({ length: 10_001 }, () => entry))).toBe(false);
        h.emit(h.contexts.a); expect(h.session.getSnapshot().phase).toBe('held');
    });
});
