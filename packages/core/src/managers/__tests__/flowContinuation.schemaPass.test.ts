import { afterEach, describe, expect, it, vi } from 'vitest';

import { validateOwnedCommandSchemas } from '../../runtime/ownedContent';
import { SchemaRegistry } from '../../schemas';
import { parseFlowContinuation } from '../flowContinuation';

const dialogue = SchemaRegistry.get('dialogue')!;
const commands = [{ speaker: '', text: 'First', type: 'dialogue' }, { speaker: '', text: 'Second', type: 'dialogue' }];
const continuation = () => ({ injectedCommands: [], nextIndex: 0, runtimeScript: commands.map((command, originalIndex) => ({ command, kind: 'original', originalIndex })), sourceFingerprint: 'source' });
afterEach(() => { vi.restoreAllMocks(); SchemaRegistry.register('dialogue', dialogue); });

describe('fresh command schema composition per validation pass', () => {
    it('composes once per pass while running every refinement again on subsequent calls', () => {
        let accepted = true, calls = 0;
        SchemaRegistry.register('dialogue', dialogue.refine(() => { calls++; return accepted; }));
        const schema = vi.spyOn(SchemaRegistry, 'getCommandSchema');
        expect(parseFlowContinuation(continuation())).toBeDefined(); expect(calls).toBe(2); expect(schema).toHaveBeenCalledOnce();
        validateOwnedCommandSchemas(commands); expect(calls).toBe(4); expect(schema).toHaveBeenCalledTimes(2);
        accepted = false;
        expect(parseFlowContinuation(continuation())).toBeUndefined();
        expect(() => validateOwnedCommandSchemas(commands)).toThrow('fresh validation');
        expect(calls).toBe(6); expect(schema).toHaveBeenCalledTimes(4);
    });

    it.each(['continuation', 'owned commands'])('rejects registry replacement during %s validation', kind => {
        SchemaRegistry.register('dialogue', dialogue.refine(() => { SchemaRegistry.register('dialogue', dialogue); return true; }));
        if (kind === 'continuation') expect(parseFlowContinuation(continuation())).toBeUndefined();
        else expect(() => validateOwnedCommandSchemas(commands)).toThrow('schemas changed');
    });
});
