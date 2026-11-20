import { describe, expect, it } from 'vitest';

import { ReadProgressManager } from '../../../managers/ReadProgressManager';
import { DialogueReadState } from '../DialogueReadState';

describe('dialogue read and skip state', () => {
    it('stops read-only skip at unseen dialogue even after that first display becomes read', () => {
        const progress = new ReadProgressManager();
        progress.markRead('old', 'intro');
        const state = new DialogueReadState(progress, () => 'intro');
        state.setMode('read');
        state.begin('old');
        expect(state.canSkip()).toBe(true);
        state.begin('new');
        expect(state.getMode()).toBeUndefined();
        state.markRevealed();
        expect(state.canSkip()).toBe(false);
        expect(progress.hasRead('new', 'intro')).toBe(true);
        state.setMode('read');
        expect(state.canSkip()).toBe(true);
        state.begin('new');
        state.setMode('read');
        expect(state.canSkip()).toBe(true);
    });

    it('only marks a fully revealed current reference; reset and later scene changes cannot count an abandoned line', () => {
        const progress = new ReadProgressManager();
        let namespace = 'intro';
        const state = new DialogueReadState(progress, () => namespace);
        state.begin('cancelled');
        state.reset();
        state.markRevealed();
        expect(progress.getAll()).toEqual([]);
        state.begin('visible');
        namespace = 'ending';
        state.markRevealed();
        expect(progress.getAll()).toEqual([{ lineId: 'visible', namespace: 'intro' }]);
    });

    it('stops read-only skip on unidentified lines but permits explicit skip-all', () => {
        const state = new DialogueReadState();
        state.setMode('read');
        state.begin();
        expect(state.canSkip()).toBe(false);
        expect(state.getMode()).toBeUndefined();
        state.setMode('all');
        expect(state.canSkip()).toBe(true);
        state.reset();
        expect(state.canSkip()).toBe(false);
    });
});
