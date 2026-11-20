import { describe, expect, it, vi } from 'vitest';

import { createFlowManagerHarness, flushAsync } from '../../test-utils/flowManagerHarness';
import { waitCommand } from '../../test-utils/scriptBuilders';

describe('interaction advancement lifecycle', () => {
    it.each([false, true])('fences a playback restarted inside an onAdvance hook (automatic=%s)', async automatic => {
        const context = createFlowManagerHarness([{ type: 'dialogue' }]);
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        const next = vi.fn(() => pending);
        context.flow.registerHandler({ autoNext: true, execute: next, type: 'choice' });
        const onAdvance = vi.fn(() => {
            context.flow.reset();
            context.scenes.script = [{ type: 'choice' }, waitCommand()];
            context.scenes.currentIndex = 0;
            context.flow.start();
        });
        context.flow.registerHandler({ autoNext: automatic, execute: vi.fn(), onAdvance, type: 'dialogue' });
        context.flow.start();
        for (let index = 0; index < 4; index++) await flushAsync();
        if (!automatic) await context.flow.playNext();
        for (let index = 0; index < 4; index++) await flushAsync();
        expect(onAdvance).toHaveBeenCalledTimes(1);
        expect(next).toHaveBeenCalledTimes(1);
        expect(context.execute).not.toHaveBeenCalled();
        release();
        for (let index = 0; index < 4; index++) await flushAsync();
        expect(context.execute).toHaveBeenCalledTimes(1);
        context.flow.destroy();
    });
});
