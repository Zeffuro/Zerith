import { describe, expect, it, vi } from 'vitest';

import { snapshotNarrativePayload } from '../../runtime/narrativeCheckpointPayload';
import { normalizeHistoryReadState } from '../historyReadState';

const authored = (name = 'intro') => ({ lineId: 'stable', unit: { kind: 'scene', name }, wasRead: true });
const payload = (readState: unknown) => ({ history: [{ readState, speaker: 'Narrator', text: 'A line', timestamp: 1 }],
    items: [], state: {}, system: { items: [], sprites: {}, weather: {} }, version: 1 });

describe('authored history metadata', () => {
    it('retains a complete4096-character unit name through the actual checkpoint codec', () => {
        const name = `  ${'長'.repeat(4092)}  `, readState = authored(name);
        expect(normalizeHistoryReadState(readState)).toEqual(readState);
        expect(snapshotNarrativePayload(payload(readState)).history[0]?.readState).toEqual(readState);
    });

    it('continues to read legacy namespace metadata', () => {
        const readState = { lineId: ' old ', namespace: ' legacy ', wasRead: false };
        expect(normalizeHistoryReadState(readState)).toEqual({ lineId: 'old', namespace: 'legacy', wasRead: false });
        expect(snapshotNarrativePayload(payload(readState)).history[0]?.readState).toEqual(readState);
    });

    it.each([
        { ...authored(), namespace: 'intro' },
        authored('x'.repeat(4097)),
        { ...authored(), lineId: 'x'.repeat(513) },
        { ...authored(), unit: { kind: 'generated', name: 'intro' } },
        { ...authored(), wasRead: 'true' },
    ])('refuses ambiguous or invalid canonical metadata without truncation', readState => {
        expect(normalizeHistoryReadState(readState)).toBeUndefined();
        expect(() => snapshotNarrativePayload(payload(readState))).toThrow('read identity');
    });

    it('does not evaluate an accessor while normalizing metadata', () => {
        const getter = vi.fn(() => ({ kind: 'scene', name: 'intro' }));
        const readState = Object.defineProperty({ lineId: 'stable', wasRead: true }, 'unit', { enumerable: true, get: getter });
        expect(normalizeHistoryReadState(readState)).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
    });

    it('snapshots unit data without retaining the caller object', () => {
        const readState = authored(), normalized = normalizeHistoryReadState(readState);
        readState.unit.name = 'changed';
        expect(normalized).toEqual(authored());
    });
});
