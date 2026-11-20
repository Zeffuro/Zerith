import type { Engine, ExecutionContext } from '@zeffuro/zerith-core';

import { describe, expect, it, vi } from 'vitest';

import { createNarrativeDebugSession } from '../narrativeDebugSession';

function fixture() {
    const listeners = new Map<string, Set<(execution: ExecutionContext) => void>>();
    const events = {
        emit: (name: string, context: ExecutionContext) => { for (const listener of listeners.get(name) ?? []) listener(context); },
        off: vi.fn((name: string, callback: (execution: ExecutionContext) => void) => listeners.get(name)?.delete(callback)),
        on: vi.fn((name: string, callback: (execution: ExecutionContext) => void) => {
            const entries = listeners.get(name) ?? new Set(); entries.add(callback); listeners.set(name, entries);
        }),
    };
    const state = { score: 1 };
    const flow: { currentPresentationContext?: ExecutionContext } = {};
    const lookup = vi.fn<() => undefined>();
    const engine = { events, flow, scenes: { readAuthoredUnit: lookup }, stateManager: { state } } as unknown as Engine;
    let owns = true;
    const session = createNarrativeDebugSession(engine, () => owns);
    const execution = (occurrence: number): ExecutionContext => ({ commandType: 'set', executionScene: 'A', generation: 1, occurrence,
        provenance: { frames: [], iterations: [], origin: { kind: 'unknown', reason: 'Plugin command' } } });
    return { engine, events, execution, flow, lookup, retire: () => { owns = false; }, session, state };
}

describe('narrative debug session ownership and bounds', () => {
    it('traces nested dispatch attempts and snapshots in-place variable changes', () => {
        const h = fixture();
        h.session.pull();
        h.events.emit('flow:execution', h.execution(1));
        h.state.score = 2;
        const snapshot = h.session.pull();
        expect(snapshot?.command?.execution.occurrence).toBe(1);
        expect(snapshot?.changes).toEqual([{ after: '2', before: '1', key: 'score' }]);
        expect(snapshot?.trace.map(entry => entry.occurrence)).toEqual([1]);
        expect(h.session.pull()).toBe(snapshot);
        h.session.dispose();
    });

    it('starts with an already-displayed presentation when the monitor opens late', () => {
        const h = fixture();
        h.flow.currentPresentationContext = h.execution(2);
        expect(h.session.pull()?.command?.execution).toBe(h.flow.currentPresentationContext);
        expect(h.session.pull()?.trace).toHaveLength(1);
        h.session.dispose();
    });

    it('does not interrupt command dispatch when an optional source provider fails', () => {
        const h = fixture();
        h.lookup.mockImplementation(() => { throw new Error('Provider failed'); });
        const context = h.execution(1);
        const authored: ExecutionContext = { ...context, provenance: { ...context.provenance, origin: { address: { path: [0], unit: { kind: 'scene', name: 'A' } }, kind: 'authored' } } };
        expect(() => h.events.emit('flow:execution', authored)).not.toThrow();
        expect(h.session.pull()?.issue).toBe('Provider failed');
        h.session.dispose();
    });

    it('bounds the trace and does not mutate previously published snapshots', () => {
        const h = fixture();
        h.events.emit('flow:execution', h.execution(0));
        const first = h.session.pull();
        for (let index = 1; index < 140; index++) h.events.emit('flow:execution', h.execution(index));
        const current = h.session.pull();
        expect(first?.trace).toHaveLength(1);
        expect(current?.trace).toHaveLength(120);
        expect(current?.trace[0].occurrence).toBe(20);
        h.session.clearTrace();
        expect(h.session.pull()?.trace).toEqual([]);
        h.session.dispose();
    });

    it('ignores retired owners and detaches a disposed session without clearing its replacement', () => {
        const h = fixture();
        h.retire();
        h.events.emit('flow:execution', h.execution(1));
        expect(h.session.pull()).toBeUndefined();
        const next = createNarrativeDebugSession(h.engine, () => true);
        h.session.dispose(); h.session.dispose();
        h.events.emit('flow:execution', h.execution(2));
        expect(next.pull()?.trace.map(entry => entry.occurrence)).toEqual([2]);
        next.dispose();
        h.events.emit('flow:execution', h.execution(3));
        expect(next.pull()).toBeUndefined();
    });
});


it('binds each authored descriptor at selection instead of retargeting the retained command after a tab switch', () => {
    const h = fixture();
    let sourceFile = '/A.zerith';
    h.lookup.mockReturnValue([{ text: 'Same', type: 'dialogue' }] as never);
    const owner = createNarrativeDebugSession(h.engine, () => true, () => sourceFile);
    const base = h.execution(1);
    const context: ExecutionContext = { ...base, provenance: { ...base.provenance, origin: { address: { path: [0], unit: { kind: 'scene', name: 'preview' } }, kind: 'authored' } } };
    h.events.emit('flow:execution', context);
    sourceFile = '/B.zerith';
    expect(owner.pull()?.command?.sourceFile).toBe('/A.zerith');
    h.events.emit('flow:execution', { ...context, occurrence: 2 });
    expect(owner.pull()?.command?.sourceFile).toBe('/B.zerith');
    owner.dispose(); h.session.dispose();
});

it('contains descriptor-provider failures without interrupting command dispatch', () => {
    const h = fixture();
    const owner = createNarrativeDebugSession(h.engine, () => true, () => { throw new Error('Descriptor unavailable'); });
    expect(() => h.events.emit('flow:execution', h.execution(1))).not.toThrow();
    expect(owner.pull()?.issue).toBe('Descriptor unavailable');
    owner.dispose(); h.session.dispose();
});
