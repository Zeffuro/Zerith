import { describe, expect, it, vi } from 'vitest';

import { createFlowManagerHarness } from '../../test-utils/flowManagerHarness';

describe('owned handler cleanup', () => {
    it('retires every old handler before reporting reset failures', () => {
        const { flow } = createFlowManagerHarness([]);
        const later = vi.fn();
        flow.registerHandler({ execute: () => {}, reset: () => { throw new Error('First failed'); }, type: 'dialogue' });
        flow.registerHandler({ execute: () => {}, reset: later, type: 'sprite' });
        expect(() => flow.resetHandlers()).toThrow(AggregateError);
        expect(later).toHaveBeenCalledOnce();
    });

    it('respects excluded keys and preserves new handlers registered by an old reset', () => {
        const { flow } = createFlowManagerHarness([]);
        const bgm = vi.fn(), oldSprite = vi.fn(), replacement = vi.fn();
        flow.registerHandler({ execute: () => {}, reset: () => {
            flow.registerHandler({ execute: () => {}, reset: replacement, type: 'sprite' });
        }, type: 'dialogue' });
        flow.registerHandler({ execute: () => {}, reset: oldSprite, type: 'sprite' });
        flow.registerHandler({ execute: () => {}, reset: bgm, type: 'bgm' });
        flow.resetHandlers(['bgm']);
        expect(oldSprite).toHaveBeenCalledOnce();
        expect(replacement).not.toHaveBeenCalled();
        expect(bgm).not.toHaveBeenCalled();
    });
});
