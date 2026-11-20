import { describe, expect, it, vi } from 'vitest';

import type { IFlowManager } from '../../interfaces/managers';
import type { BaseCommand } from '../../types';
import type { ForCommand } from '../ForHandler';

import { ForHandler } from '../ForHandler';

function context() {
    const injectCommands = vi.fn();
    return { handler: new ForHandler({ injectCommands } as unknown as IFlowManager), injectCommands };
}

describe('ForHandler eager expansion', () => {
    it.each([
        { from: 1, step: 1, to: 3, values: [1, 2, 3] },
        { from: 3, step: -1, to: 1, values: [3, 2, 1] },
        { from: 0.5, step: 0.25, to: 1, values: [0.5, 0.75, 1] },
        { from: 2, step: 1, to: 1, values: [] },
        { from: 1, step: -1, to: 2, values: [] },
    ])('preserves inclusive ordered iterations for %j', ({ values, ...bounds }) => {
        const { handler, injectCommands } = context();
        const body: BaseCommand = { text: 'Body', type: 'dialogue' };
        handler.execute({ ...bounds, body: [body], iterator: '__proto__', type: 'for' });
        expect(injectCommands).toHaveBeenCalledExactlyOnceWith(values.flatMap(value => [
            { key: '__proto__', type: 'set', value }, body,
        ]));
    });

    it('preserves omitted bounds and step defaults', () => {
        const { handler, injectCommands } = context();
        handler.execute({ type: 'for' });
        expect(injectCommands).toHaveBeenCalledExactlyOnceWith([{ key: 'i', type: 'set', value: 0 }]);
    });

    it.each([
        { from: Number.NEGATIVE_INFINITY }, { to: Number.POSITIVE_INFINITY },
        { from: Number.NaN }, { to: Number.NaN }, { step: Number.NaN },
        { step: Number.POSITIVE_INFINITY }, { step: 0 }, { step: -0 },
        { from: 1e20, step: 1, to: 1e20 },
        { from: -1e20, step: -1, to: -1e20 },
        { from: Number.MAX_VALUE, step: Number.MAX_VALUE, to: Number.MAX_VALUE },
        { from: 0, to: 50_000 }, { from: 0, step: Number.MIN_VALUE, to: 1 },
    ])('refuses unsafe bounds before reading body elements or injecting %j', bounds => {
        const { handler, injectCommands } = context();
        const body: BaseCommand[] = [];
        const read = vi.fn(() => { throw new Error('Body was read'); });
        Object.defineProperty(body, 0, { get: read });
        expect(() => handler.execute({ ...bounds, body, type: 'for' })).toThrow(/For loop/);
        expect(read).not.toHaveBeenCalled();
        expect(injectCommands).not.toHaveBeenCalled();
    });

    it('refuses oversized bodies before iteration or partial injection', () => {
        const { handler, injectCommands } = context();
        const body: BaseCommand[] = [];
        body.length = 50_000;
        expect(() => handler.execute({ body, from: 0, to: 0, type: 'for' })).toThrow(/budget/);
        expect(injectCommands).not.toHaveBeenCalled();
    });

    it('accepts the full command budget without truncation', () => {
        const { handler, injectCommands } = context();
        handler.execute({ body: [{ text: 'Body', type: 'dialogue' }], from: 1, to: 25_000, type: 'for' });
        const commands = injectCommands.mock.calls[0][0] as BaseCommand[];
        expect(commands).toHaveLength(50_000);
        expect(commands[0]).toEqual({ key: 'i', type: 'set', value: 1 });
        expect(commands.at(-2)).toEqual({ key: 'i', type: 'set', value: 25_000 });
    });

    it('rejects invalid runtime scalar types instead of coercing them', () => {
        const { handler, injectCommands } = context();
        expect(() => handler.execute({ from: '1', to: 2, type: 'for' } as unknown as ForCommand)).toThrow(/finite numbers/);
        expect(() => handler.execute(JSON.parse('{"step":null,"type":"for"}') as ForCommand)).toThrow(/finite numbers/);
        expect(injectCommands).not.toHaveBeenCalled();
    });
});
