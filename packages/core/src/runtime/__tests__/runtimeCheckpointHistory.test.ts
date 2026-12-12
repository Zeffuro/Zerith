import { describe, expect, it, vi } from 'vitest';

import type { FlowContinuation } from '../../managers/flowContinuation';

import { RuntimeCheckpointHistory, type RuntimeCheckpointSource } from '../runtimeCheckpointHistory';

const input = () => ({ history: [], items: [{ description: 'Opened', id: 'letter', name: 'Letter', opened: true, type: 'evidence' }], state: { route: 'left' },
    system: { items: [], sprites: {}, weather: {} }, version: 1 });

function fixture(options: { maxCount?: number; maxStateBytes?: number } = {}) {
    const handles = new Set<object>();
    const continuation: FlowContinuation = { injectedCommands: [], nextIndex: 0, runtimeScript: [], sourceFingerprint: 'owned' };
    const source: RuntimeCheckpointSource = { capture: vi.fn(() => { const handle = Object.freeze({}); handles.add(handle); return handle; }),
        current: handle => handles.has(handle), materialize: vi.fn(() => structuredClone(continuation)), release: vi.fn((handle: object) => { handles.delete(handle); }), stats: () => ({ logicalBytes: handles.size * 10 }) };
    const history = new RuntimeCheckpointHistory(source, options);
    const capture = (text = 'Line') => history.capture(input(), { scene: 'intro', text }, () => true);
    return { capture, handles, history, input, source };
}

describe('bounded narrative checkpoint history', () => {
    it('prepares all imported state before replacing history and consumes the token once', () => {
        const h = fixture(); const previous = h.capture();
        const frame = { metadata: { scene: 'intro', text: 'Same' }, payload: h.history.read(previous, () => true).payload, scene: 'intro' };
        const token = h.history.prepareImport([frame, frame]); frame.payload.state.route = 'changed';
        expect(token.current()).toBe(true);
        const sources = [{}, {}]; for (const source of sources) h.handles.add(source);
        h.history.commitImport(token, sources);
        expect(token.current()).toBe(false);
        const entries = h.history.list(); expect(entries).toHaveLength(2); expect(entries[0].handle).not.toBe(entries[1].handle);
        expect(h.history.read(entries[0].handle, () => true).payload.state.route).toBe('left');
        expect(h.handles.has(h.history.read(entries[1].handle, () => true).source)).toBe(true);
        expect(() => h.history.read(previous, () => true)).toThrow('expired');
        expect(() => h.history.commitImport(token, sources)).toThrow('foreign');
    });

    it('rejects invalid import batches and retired or reused sources without losing accepted history', () => {
        const h = fixture(); const previous = h.capture(); const frame = { metadata: { scene: 'intro' }, payload: h.history.read(previous, () => true).payload, scene: 'intro' };
        expect(() => h.history.prepareImport(Array.from({ length: 17 }, () => frame))).toThrow('count');
        expect(() => h.history.prepareImport([{ ...frame, payload: { ...frame.payload, state: { huge: 'x'.repeat(1024 * 1024) } } }])).toThrow();
        const token = h.history.prepareImport([frame]);
        expect(() => h.history.commitImport(token, [{}])).toThrow('expired');
        expect(() => h.history.commitImport(h.history.prepareImport([frame]), [h.history.read(previous, () => true).source])).toThrow('expired');
        expect(h.history.list()[0].handle).toBe(previous);
    });

    it('detaches presentation resources and charges their bytes and labels to the same frame budget', () => {
        const h = fixture(); const resources = { audio: { gain: 0.4, reference: 'rain.ogg' } };
        const handle = h.history.capture(h.input(), { scene: 'intro', text: 'Opening' }, () => true, resources);
        resources.audio.gain = 1;
        const first = h.history.read(handle, () => true);
        expect(first.resources).toEqual({ audio: { gain: 0.4, reference: 'rain.ogg' } });
        expect(h.history.stats().stateBytes).toBe(new TextEncoder().encode(JSON.stringify({ metadata: { scene: 'intro', text: 'Opening' }, payload: first.payload, resources: first.resources, scene: 'intro' })).length);
        expect(h.source.materialize).not.toHaveBeenCalled();
    });

    it('does not evaluate imported accessors or replace history changed after preparation', () => {
        const h = fixture(); const getter = vi.fn(() => 'intro'), previous = h.capture();
        const frame = { metadata: { scene: 'intro' }, payload: h.history.read(previous, () => true).payload, scene: 'intro' };
        expect(() => h.history.prepareImport([{ ...frame, get scene() { return getter(); } }])).toThrow('data properties');
        expect(getter).not.toHaveBeenCalled();
        const token = h.history.prepareImport([frame]); const latest = h.capture('Newer'); const source = {}; h.handles.add(source);
        expect(token.current()).toBe(false);
        expect(() => h.history.commitImport(token, [source])).toThrow('expired');
        expect(h.history.list().map(entry => entry.handle)).toEqual([previous, latest]);
    });

    it('rejects oversized combined presentation data without capturing or evicting a native source', () => {
        const h = fixture(); const old = h.capture();
        expect(() => h.history.capture(h.input(), { scene: 'intro' }, () => true, { huge: 'x'.repeat(1024 * 1024) })).toThrow('budget');
        expect(h.source.capture).toHaveBeenCalledOnce();
        expect(h.history.read(old, () => true).payload.state.route).toBe('left');
    });

    it('provides the original native source capability and detached payload without materializing chapter JSON', () => {
        const h = fixture(); const handle = h.capture();
        const first = h.history.read(handle, () => true);
        expect(h.handles.has(first.source)).toBe(true);
        expect(h.source.materialize).not.toHaveBeenCalled();
        first.payload.state.route = 'changed';
        expect(h.history.read(handle, () => true).payload.state.route).toBe('left');
        h.history.clear();
        expect(() => h.history.read(handle, () => true)).toThrow('expired');
    });

    it('rejects a capture retired by its final ownership proof even when that proof returns true', () => {
        const h = fixture(); let proofs = 0;
        expect(() => h.history.capture(h.input(), { scene: 'intro' }, () => {
            if (++proofs === 3) h.history.clear();
            return true;
        })).toThrow('owner changed');
        expect(h.handles.size).toBe(0);
    });

    it('keeps private detached payloads and copies labels and materializations', () => {
        const h = fixture();
        const input = h.input();
        const handle = h.history.capture(input, { scene: 'intro', text: 'Opening' }, () => true);
        input.state.route = 'changed'; input.items[0].opened = false;
        h.history.list()[0].metadata.text = 'Retargeted';
        const first = h.history.materialize(handle, () => true);
        expect(first.payload.state.route).toBe('left'); expect(first.payload.items[0].opened).toBe(true);
        first.payload.items[0].opened = false;
        expect(h.history.materialize(handle, () => true).payload.items[0].opened).toBe(true);
        expect(h.history.list()[0].metadata.text).toBe('Opening');
    });

    it('evicts count-bounded frames and releases only their continuation handles', () => {
        const h = fixture({ maxCount: 2 });
        const old = h.capture('One'); h.capture('Two'); h.capture('Three');
        expect(h.history.list().map(row => row.metadata.text)).toEqual(['Two', 'Three']);
        expect(() => h.history.materialize(old, () => true)).toThrow('expired');
        expect(h.source.release).toHaveBeenCalledTimes(1);
        expect(h.history.stats().checkpoints).toBe(2);
    });

    it('refuses an oversized payload before capturing or evicting valid source handles', () => {
        const h = fixture(); const old = h.capture();
        const bytes = h.history.stats().stateBytes;
        const limited = new RuntimeCheckpointHistory(h.source, { maxStateBytes: bytes });
        limited.capture(h.input(), { scene: 'intro' }, () => true);
        const captures = vi.mocked(h.source.capture).mock.calls.length;
        expect(() => limited.capture({ ...h.input(), state: { huge: 'x'.repeat(bytes) } }, { scene: 'intro' }, () => true)).toThrow('budget');
        expect(vi.mocked(h.source.capture).mock.calls).toHaveLength(captures);
        expect(h.history.materialize(old, () => true).payload.items).toHaveLength(1);
    });

    it('truncates future branch history after a successful selected checkpoint', () => {
        const h = fixture(); h.capture('One'); const chosen = h.capture('Two'); const future = h.capture('Three');
        h.history.discardAfter(chosen);
        expect(h.history.list().map(row => row.metadata.text)).toEqual(['One', 'Two']);
        expect(() => h.history.materialize(future, () => true)).toThrow('expired');
        h.capture('New branch');
        expect(h.history.list().map(row => row.metadata.text)).toEqual(['One', 'Two', 'New branch']);
    });

    it('prunes expired source handles and rejects retired materialization after a schema callback', () => {
        const h = fixture(); const handle = h.capture();
        vi.mocked(h.source.materialize).mockImplementation(() => { h.history.clear(); return { injectedCommands: [], nextIndex: 0, runtimeScript: [], sourceFingerprint: 'owned' }; });
        expect(() => h.history.materialize(handle, () => true)).toThrow('owner changed');
        expect(h.history.list()).toEqual([]);
        h.capture(); h.handles.clear();
        expect(h.history.stats().checkpoints).toBe(0);
    });

    it('releases a just-captured continuation when operation ownership changes', () => {
        const h = fixture(); let current = true;
        vi.mocked(h.source.capture).mockImplementation(() => { const handle = {}; h.handles.add(handle); current = false; return handle; });
        expect(() => h.history.capture(h.input(), { scene: 'intro' }, () => current)).toThrow('owner changed');
        expect(h.handles.size).toBe(0);
        expect(h.history.stats().checkpoints).toBe(0);
    });
});
