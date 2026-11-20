import { describe, expect, it, vi } from 'vitest';

import { cloneBoundedJsonData, measureBoundedOwnedJsonData, snapshotBoundedJsonData } from '../boundedJsonData';

class SerializationHook {
    toJSON() {
        Object.defineProperty(this, 'injected', { enumerable: true, value: 'x'.repeat(512) });
        return false;
    }
}

describe('finite JSON snapshot byte accounting', () => {
    it('reports the charged serialized payload and work while detaching the returned data', () => {
        const source = { text: ['é', '👩'], value: 1 };
        const snapshot = snapshotBoundedJsonData(source);
        expect(snapshot.logicalBytes).toBe(new TextEncoder().encode(JSON.stringify(source)).length);
        expect(snapshot.nodes).toBe(5);
        source.text.push('later');
        expect(snapshot.data).toEqual({ text: ['é', '👩'], value: 1 });
        expect(() => snapshotBoundedJsonData(source, { nodes: 1 })).toThrow('limits');
    });
    it.each(['ascii', 'é雪', '👩', '👩‍👩‍👦', '\uD800', '\uDC00', '\u0000\b\t\n\f\r', '"\\', '\u2028'])('charges exact encoded JSON bytes for keys and values: %s', text => {
        const input = { [text]: [text, false, 1e21, -0, JSON.parse('null') as unknown] };
        const bytes = new TextEncoder().encode(JSON.stringify(input)).length;
        expect(cloneBoundedJsonData(input, { bytes })).toEqual(input);
        expect(() => cloneBoundedJsonData(input, { bytes: bytes - 1 })).toThrow('byte budget');
        expect(measureBoundedOwnedJsonData(input, { bytes, depth: 2, nodes: 7 })).toEqual({ logicalBytes: bytes, nodes: 7 });
        expect(() => measureBoundedOwnedJsonData(input, { bytes: bytes - 1 })).toThrow('byte budget');
        expect(() => measureBoundedOwnedJsonData(input, { depth: 1 })).toThrow('limits');
        expect(() => measureBoundedOwnedJsonData(input, { nodes: 6 })).toThrow('limits');
    });

    it('does not invoke inherited serialization hooks or audit a substitute value', () => {
        const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
        // eslint-disable-next-line @typescript-eslint/unbound-method -- JSON supplies the serialized object as receiver.
        const getter = vi.fn(() => SerializationHook.prototype.toJSON);
        Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, get: getter });
        let result: unknown;
        try { result = cloneBoundedJsonData({ safe: 1 }, { bytes: 16 }); }
        finally {
            if (previous) Object.defineProperty(Object.prototype, 'toJSON', previous);
            else Reflect.deleteProperty(Object.prototype, 'toJSON');
        }
        expect(getter).not.toHaveBeenCalled();
        expect(result).toEqual({ safe: 1 });
    });
});
