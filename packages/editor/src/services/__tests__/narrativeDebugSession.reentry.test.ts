import type { Engine, ExecutionContext } from '@zeffuro/zerith-core';

import { describe, expect, it, vi } from 'vitest';

import type { NarrativeSourceBinding } from '../narrativeSourceBacking';

import { createNarrativeDebugSession } from '../narrativeDebugSession';

type Hooks = { dispose?: (name: Name) => void; owns?: () => void; provider?: (name: Name) => void; read?: (name: Name) => void };
type Name = 'A' | 'B' | 'C';

function context(name: Name, occurrence: number): ExecutionContext {
    return Object.freeze<ExecutionContext>({ commandType: 'dialogue', executionScene: 'execution', generation: 1, occurrence,
        provenance: { frames: [], iterations: [], origin: { address: { path: [0], unit: { kind: 'scene', name } }, kind: 'authored' } } });
}

function fixture() {
    const hooks: Hooks = {};
    const listeners = new Map<string, Set<(context: ExecutionContext) => void>>();
    const contexts = { A: context('A', 1), B: context('B', 2), C: context('C', 0) };
    const emit = (name: Name) => { for (const listener of listeners.get('flow:execution') ?? []) listener(contexts[name]); };
    const binding = (name: Name): NarrativeSourceBinding => Object.freeze({ current: () => true,
        descriptor: Object.freeze({ container: 'external-scene', file: `/Game/${name}.json`, format: 'json', prefix: [], unit: Object.freeze({ kind: 'scene', name }) }),
        dispose: vi.fn(() => hooks.dispose?.(name)),
    });
    const bindings = { A: binding('A'), B: binding('B'), C: binding('C') };
    const backings: Record<Name, NarrativeSourceBinding | string | undefined> = { ...bindings };
    const flow: { currentPresentationContext?: ExecutionContext } = {};
    const engine = { events: {
        off: (name: string, callback: (context: ExecutionContext) => void) => listeners.get(name)?.delete(callback),
        on: (name: string, callback: (context: ExecutionContext) => void) => { const set = listeners.get(name) ?? new Set(); set.add(callback); listeners.set(name, set); },
    }, flow, scenes: { readAuthoredUnit: (unit: { name: Name }) => {
        hooks.read?.(unit.name);
        return [{ lineId: unit.name, speaker: '', text: unit.name, type: 'dialogue' }];
    } }, stateManager: { state: {} } } as unknown as Engine;
    const session = createNarrativeDebugSession(engine, () => { hooks.owns?.(); return true; }, execution => {
        const name = execution.provenance.origin.kind === 'authored' ? execution.provenance.origin.address.unit.name as Name : 'A';
        hooks.provider?.(name);
        return backings[name];
    });
    const disposed = (name: Name) => vi.mocked(bindings[name].dispose).mock.calls.length;
    const liveListeners = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
    return { backings, bindings, contexts, disposed, emit, flow, hooks, liveListeners, session };
}

describe('debug selection callback ownership', () => {
    it('preserves ordinary sequential trace/line IDs and releases each binding exactly once', () => {
        const h = fixture();
        h.emit('A'); h.emit('B');
        const snapshot = h.session.pull()!;
        expect(snapshot.command).toMatchObject({ execution: h.contexts.B, lineId: 'B', sourceFile: '/Game/B.json' });
        expect(snapshot.trace.map(entry => [entry.occurrence, entry.lineId])).toEqual([[1, 'A'], [2, 'B']]);
        expect(h.disposed('A')).toBe(1); expect(h.disposed('B')).toBe(0);
        h.session.dispose(); h.session.dispose();
        expect(h.disposed('B')).toBe(1); expect(h.liveListeners()).toBe(0);
    });

    it.each(['owns', 'provider', 'read', 'dispose'] as const)('keeps B selected when %s synchronously supersedes A', phase => {
        const h = fixture();
        if (phase === 'dispose') h.emit('C');
        const newer = () => { h.hooks[phase] = undefined; h.emit('B'); };
        if (phase === 'owns') h.hooks.owns = newer;
        else h.hooks[phase] = name => { if (name === (phase === 'dispose' ? 'C' : 'A')) newer(); };
        h.emit('A');
        const snapshot = h.session.pull()!;
        expect(snapshot.command?.execution).toBe(h.contexts.B);
        expect(snapshot.trace.map(entry => entry.occurrence)).toEqual(phase === 'dispose' ? [0, 2] : [2]);
        expect(h.disposed('A')).toBe(phase === 'owns' || phase === 'dispose' ? 0 : 1);
        expect(h.disposed('B')).toBe(0);
        h.session.dispose();
        expect(h.disposed('B')).toBe(1);
        expect(h.disposed('C')).toBe(phase === 'dispose' ? 1 : 0);
        expect(h.liveListeners()).toBe(0);
    });

    it.each(['owns', 'provider', 'read'] as const)('cancels pending A if %s disposes the session and returns normally', phase => {
        const h = fixture();
        h.hooks[phase] = () => h.session.dispose();
        expect(() => h.emit('A')).not.toThrow();
        expect(h.session.pull()).toBeUndefined();
        expect(h.disposed('A')).toBe(phase === 'owns' ? 0 : 1);
        expect(h.liveListeners()).toBe(0);
        h.emit('B');
        expect(h.disposed('B')).toBe(0);
    });

    it('does not replace B with an older provider error', () => {
        const h = fixture();
        h.hooks.provider = name => { if (name === 'A') { h.hooks.provider = undefined; h.emit('B'); throw new Error('Older provider failed'); } };
        h.emit('A');
        expect(h.session.pull()?.command).toMatchObject({ execution: h.contexts.B, lineId: 'B' });
        expect(h.session.pull()?.trace.map(entry => entry.occurrence)).toEqual([2]);
        h.session.dispose();
        expect(h.disposed('A')).toBe(0); expect(h.disposed('B')).toBe(1);
    });

    it('fences a new selection emitted by acquired-resource cleanup in the catch path', () => {
        const h = fixture();
        h.hooks.read = name => { if (name === 'A') throw new Error('Read failed'); };
        h.hooks.dispose = name => { if (name === 'A') { h.hooks.dispose = undefined; h.emit('B'); } };
        h.emit('A');
        expect(h.session.pull()?.command?.execution).toBe(h.contexts.B);
        expect(h.session.pull()?.trace.map(entry => entry.occurrence)).toEqual([2]);
        expect(h.disposed('A')).toBe(1); expect(h.disposed('B')).toBe(0);
        h.session.dispose();
        expect(h.disposed('B')).toBe(1);
    });

    it('does not interrupt dispatch if a previous disposer selects B then throws', () => {
        const h = fixture();
        h.emit('C');
        h.hooks.dispose = name => { if (name === 'C') { h.hooks.dispose = undefined; h.emit('B'); throw new Error('Cleanup failed'); } };
        expect(() => h.emit('A')).not.toThrow();
        expect(h.session.pull()?.command?.execution).toBe(h.contexts.B);
        expect(h.disposed('C')).toBe(1); expect(h.disposed('A')).toBe(0);
        h.session.dispose();
        expect(h.disposed('B')).toBe(1);
    });

    it('rechecks the request after formatting an error with a reentrant message getter', () => {
        const h = fixture();
        h.hooks.read = name => {
            if (name !== 'A') return;
            throw Object.defineProperty(new Error('Initial error'), 'message', { get: () => { h.emit('B'); return 'Older error'; } });
        };
        h.emit('A');
        expect(h.session.pull()?.command?.execution).toBe(h.contexts.B);
        expect(h.session.pull()?.trace.map(entry => entry.occurrence)).toEqual([2]);
        h.session.dispose();
        expect(h.disposed('A')).toBe(1); expect(h.disposed('B')).toBe(1);
    });

    it('keeps a shared live B binding when superseded A returns that same object', () => {
        const h = fixture();
        h.backings.A = h.bindings.B;
        h.hooks.provider = name => { if (name === 'A') { h.hooks.provider = undefined; h.emit('B'); } };
        h.emit('A');
        expect(h.session.pull()?.command?.sourceBinding).toBe(h.bindings.B);
        expect(h.disposed('B')).toBe(0);
        h.session.dispose();
        expect(h.disposed('B')).toBe(1);
    });

    it('releases A when a later ownership proof selects B after the authored read', () => {
        const h = fixture();
        h.hooks.read = name => { if (name === 'A') h.hooks.owns = () => { h.hooks.owns = undefined; h.emit('B'); }; };
        h.emit('A');
        expect(h.session.pull()?.command?.execution).toBe(h.contexts.B);
        expect(h.session.pull()?.trace.map(entry => entry.occurrence)).toEqual([2]);
        expect(h.disposed('A')).toBe(1); expect(h.disposed('B')).toBe(0);
        h.session.dispose();
        expect(h.disposed('B')).toBe(1);
    });

    it('publishes the newest binding even when an observer re-emits the same execution context', () => {
        const h = fixture();
        h.emit('A');
        const previous = h.session.pull()!;
        h.backings.A = '/Moved/A.json';
        h.emit('A');
        const current = h.session.pull()!;
        expect(current).not.toBe(previous);
        expect(current.command?.sourceFile).toBe('/Moved/A.json');
        expect(current.command?.sourceBinding).toBeUndefined();
        h.session.dispose();
        expect(h.disposed('A')).toBe(1);
    });

    it('does not invent a fallback selection when a source callback polls during selection', () => {
        const h = fixture();
        h.flow.currentPresentationContext = h.contexts.C;
        h.hooks.read = name => { if (name === 'A') h.session.pull(); };
        h.emit('A');
        expect(h.session.pull()?.command?.execution).toBe(h.contexts.A);
        expect(h.session.pull()?.trace.map(entry => entry.occurrence)).toEqual([1]);
        h.session.dispose();
        expect(h.disposed('A')).toBe(1); expect(h.disposed('C')).toBe(0);
    });

    it('retains a current provider diagnostic and ordinary string descriptor compatibility', () => {
        const h = fixture();
        h.hooks.provider = () => { throw new Error('Provider failed'); };
        h.emit('A');
        expect(h.session.pull()?.issue).toBe('Provider failed');
        h.hooks.provider = undefined; h.backings.B = '/Exact/B.json';
        h.emit('B');
        expect(h.session.pull()?.command).toMatchObject({ lineId: 'B', sourceFile: '/Exact/B.json' });
        expect(h.session.pull()?.trace.map(entry => entry.occurrence)).toEqual([1, 2]);
        h.session.dispose();
        expect(h.disposed('B')).toBe(0);
    });
});
