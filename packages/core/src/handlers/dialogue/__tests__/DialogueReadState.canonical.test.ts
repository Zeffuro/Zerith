import { describe, expect, it, vi } from 'vitest';

import { DialogueReadState } from '../DialogueReadState';

const reference = (kind: 'macro' | 'scene' = 'scene', name = 'intro') => Object.freeze({ lineId: 'shared', unit: Object.freeze({ kind, name }) });
function fixture() {
    const progress = { getAll: vi.fn(() => []), getAllAuthored: vi.fn(() => []), hasRead: vi.fn(() => true),
        hasReadAuthored: vi.fn<(reference: unknown, current?: () => boolean) => boolean>(() => false), markRead: vi.fn(),
        markReadAuthored: vi.fn<(reference: unknown, current?: () => boolean) => void>() };
    const state = new DialogueReadState(progress, () => 'legacy');
    const owner = Object.freeze({ current: () => true, reference: reference() });
    return { owner, progress, state };
}

describe('canonical read consumer ownership', () => {
    it('clears skip-all after the old presentation expires instead of reviving it on a later line', () => {
        const { progress } = fixture(); let current = true;
        const state = new DialogueReadState(progress);
        state.begin('shared', Object.freeze({ current: () => current, reference: reference() })); state.setMode('all');
        expect(state.canSkip()).toBe(true); current = false; state.setMode(undefined);
        state.begin('shared', Object.freeze({ current: () => true, reference: reference('macro', 'new-branch') }));
        expect(state.getMode()).toBeUndefined(); expect(state.canSkip()).toBe(false);
    });

    it('clears skipping without reading storage or reviving the old presentation', () => {
        const { owner, progress, state } = fixture();
        state.begin('shared', owner); state.markRevealed(); progress.hasReadAuthored.mockClear();
        state.setMode(undefined);
        expect(progress.hasReadAuthored).not.toHaveBeenCalled(); expect(state.getMode()).toBeUndefined();
    });

    it('does not override a newer skip cancellation from the same presentation lookup', () => {
        const { owner, progress, state } = fixture();
        state.begin('shared', owner); state.markRevealed();
        progress.hasReadAuthored.mockImplementationOnce(() => { state.setMode(undefined); return true; });
        state.setMode('read');
        expect(state.getSnapshot()?.revealed).toBe(true); expect(state.getMode()).toBeUndefined(); expect(state.canSkip()).toBe(false);
    });

    it('never promotes a legacy collision into an authored read', () => {
        const { owner, progress, state } = fixture();
        state.setMode('read'); state.begin('shared', owner);
        expect(state.getSnapshot()).toMatchObject({ authoredReference: reference(), wasRead: false });
        expect(state.getMode()).toBeUndefined(); expect(state.canSkip()).toBe(false);
        expect(progress.hasRead).not.toHaveBeenCalled();
    });

    it('keeps missing native identities conservative while direct legacy consumers still work', () => {
        const { progress, state } = fixture();
        state.begin('shared', false); state.setMode('read');
        expect(state.getSnapshot()).toMatchObject({ wasRead: false }); expect(state.canSkip()).toBe(false);
        expect(progress.hasRead).not.toHaveBeenCalled();
        state.begin('shared'); state.setMode('read');
        expect(state.canSkip()).toBe(true); expect(progress.hasRead).toHaveBeenCalledWith('shared', 'legacy');
    });

    it('writes only the authored lane after a genuine reveal and never during quiet replay', () => {
        const { owner, progress, state } = fixture();
        state.begin('shared', owner); state.markRevealed(false);
        expect(progress.markReadAuthored).not.toHaveBeenCalled();
        state.begin('shared', owner); state.markRevealed(); state.markRevealed();
        expect(progress.markReadAuthored).toHaveBeenCalledTimes(1);
        expect(progress.markReadAuthored.mock.calls[0]?.[0]).toEqual(reference());
        expect(progress.markRead).not.toHaveBeenCalled();
    });

    it('does not resurrect a snapshot when storage resets during begin', () => {
        const { owner, progress, state } = fixture();
        progress.hasReadAuthored.mockImplementation(() => { state.reset(); return true; });
        state.begin('shared', owner);
        expect(state.getSnapshot()).toBeUndefined(); expect(state.getMode()).toBeUndefined(); expect(state.canSkip()).toBe(false);
    });

    it('retains the newer begin when a read callback reenters with another line', () => {
        const { owner, progress, state } = fixture();
        const newer = Object.freeze({ current: () => true, reference: reference('macro', 'conversation') });
        progress.hasReadAuthored.mockImplementationOnce(() => { state.begin('shared', newer); return true; });
        state.begin('shared', owner);
        expect(state.getSnapshot()).toMatchObject({ authoredReference: newer.reference, wasRead: false });
    });

    it('does not restore a skip mode after a storage callback resets the session', () => {
        const { owner, progress, state } = fixture();
        state.begin('shared', owner); state.markRevealed();
        progress.hasReadAuthored.mockImplementation(() => { state.reset(); return true; });
        state.setMode('read'); expect(state.getSnapshot()).toBeUndefined(); expect(state.canSkip()).toBe(false);
    });

    it('does not alter a newer line after a write callback begins it', () => {
        const { owner, progress, state } = fixture();
        const newer = Object.freeze({ current: () => true, reference: reference('macro', 'conversation') });
        state.begin('shared', owner);
        progress.markReadAuthored.mockImplementation(() => state.begin('shared', newer));
        state.markRevealed();
        expect(state.getSnapshot()).toMatchObject({ authoredReference: newer.reference, revealed: false, wasRead: false });
    });

    it('retires skip and metadata when the native presentation owner expires', () => {
        const { progress, state } = fixture(); let current = true;
        const owner = Object.freeze({ current: () => current, reference: reference() });
        progress.hasReadAuthored.mockReturnValue(true); state.begin('shared', owner); state.setMode('read');
        expect(state.canSkip()).toBe(true); current = false;
        expect(state.canSkip()).toBe(false); expect(state.getMode()).toBeUndefined(); expect(state.getSnapshot()).toBeUndefined();
        state.markRevealed(); expect(progress.markReadAuthored).not.toHaveBeenCalled();
    });

    it('preserves exact long authored unit names outside the legacy namespace limit', () => {
        const { progress, state } = fixture(); const name = `  ${'長'.repeat(4092)}  `;
        const owner = Object.freeze({ current: () => true, reference: reference('macro', name) });
        state.begin('shared', owner); state.markRevealed();
        expect(state.getSnapshot()?.authoredReference?.unit.name).toBe(name);
        expect(progress.markReadAuthored.mock.calls[0]?.[0]).toEqual(owner.reference);
    });

    it('contains unavailable progress methods and does not invent previous-read evidence', () => {
        const { owner, progress, state } = fixture();
        progress.hasReadAuthored.mockImplementation(() => { throw new Error('unavailable'); });
        progress.markReadAuthored.mockImplementation(() => { throw new Error('unavailable'); });
        state.begin('shared', owner); expect(state.getSnapshot()?.wasRead).toBe(false);
        expect(() => state.markRevealed()).not.toThrow(); expect(state.getSnapshot()?.revealed).toBe(true);
    });

    it('disables all canonical tracking while retaining native cancellation', () => {
        const { progress } = fixture(); let current = true;
        const owner = Object.freeze({ current: () => current, reference: reference('macro', 'conversation') });
        const state = new DialogueReadState(progress, () => 'legacy', [], false);
        state.begin('shared', owner); state.markRevealed(); state.setMode('all');
        expect(state.canSkip()).toBe(true); expect(state.getSnapshot()?.authoredReference).toBeUndefined();
        expect(progress.hasReadAuthored).not.toHaveBeenCalled(); expect(progress.markReadAuthored).not.toHaveBeenCalled(); expect(progress.hasRead).not.toHaveBeenCalled();
        current = false; expect(state.canSkip()).toBe(false); expect(state.getSnapshot()).toBeUndefined();
    });

    it('honors an explicit host scene exclusion without banning a real scene or a same-name macro', () => {
        const { progress } = fixture(); progress.hasReadAuthored.mockReturnValue(true);
        const preview = Object.freeze({ current: () => true, reference: reference('scene', 'preview') });
        const host = new DialogueReadState(progress, () => '', ['preview']);
        host.begin('shared', preview); host.markRevealed();
        expect(host.getSnapshot()?.authoredReference).toBeUndefined(); expect(host.getSnapshot()?.wasRead).toBe(false);
        expect(progress.markReadAuthored).not.toHaveBeenCalled();
        const direct = new DialogueReadState(progress); direct.begin('shared', preview);
        expect(direct.getSnapshot()?.wasRead).toBe(true);
        host.begin('shared', Object.freeze({ current: () => true, reference: reference('macro', 'preview') }));
        expect(host.getSnapshot()?.wasRead).toBe(true);
    });
});
