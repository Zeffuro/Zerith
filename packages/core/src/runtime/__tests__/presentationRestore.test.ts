import { describe, expect, it, vi } from 'vitest';

import { createDefaultSystemState } from '../../types';
import { capturePresentationRestorers, registerPresentationRestorer, skipRestoredPresentationNotification } from '../presentationRestore';

describe('owned presentation redraw and notifications', () => {
    it('scopes suppression to exact save and participant across nested notifications', () => {
        const first = {}, nested = {}, other = {}, save = {};
        registerPresentationRestorer(first, { restore: () => {} });
        const cap = capturePresentationRestorers([first]);
        cap.notify(save, () => {
            expect(skipRestoredPresentationNotification(first, save)).toBe(true);
            expect(skipRestoredPresentationNotification(other, save)).toBe(false);
            expect(skipRestoredPresentationNotification(first, nested)).toBe(false);
            cap.notify(save, () => expect(skipRestoredPresentationNotification(first, save)).toBe(true));
            expect(skipRestoredPresentationNotification(first, save)).toBe(true);
        });
        expect(skipRestoredPresentationNotification(first, save)).toBe(false);
        expect(() => cap.notify(save, () => { throw new Error('Observer failed'); })).toThrow('Observer failed');
        expect(skipRestoredPresentationNotification(first, save)).toBe(false);
    });

    it('awaits each restorer and refuses later writes after operation ownership changes', async () => {
        const first = {}, second = {};
        let finish!: () => void;
        let owns = true;
        const redraw = vi.fn();
        registerPresentationRestorer(first, { restore: () => new Promise<void>(resolve => { finish = resolve; }) });
        registerPresentationRestorer(second, { restore: redraw });
        const pending = capturePresentationRestorers([first, second]).restore(createDefaultSystemState(), () => owns);
        expect(redraw).not.toHaveBeenCalled(); owns = false; finish();
        await expect(pending).rejects.toThrow('cancelled'); expect(redraw).not.toHaveBeenCalled();
    });

    it('refuses native method or dependency replacement before dispatching any redraw', async () => {
        const owner = { draw: () => {} };
        const draw = vi.fn();
        let dependencies = true;
        registerPresentationRestorer(owner, { current: () => dependencies, restore: draw });
        const cap = capturePresentationRestorers([owner]);
        owner.draw = () => {};
        await expect(cap.restore(createDefaultSystemState(), () => true)).rejects.toThrow('cancelled');
        expect(draw).not.toHaveBeenCalled();
        dependencies = false;
        expect(() => capturePresentationRestorers([owner])).toThrow('bindings');
    });
});
