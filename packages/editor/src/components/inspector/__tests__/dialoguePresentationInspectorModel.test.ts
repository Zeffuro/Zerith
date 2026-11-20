import type { DialoguePresentationCue } from '@zeffuro/zerith-core';

import { describe, expect, it } from 'vitest';

import {
    changeDialogueCueEffect,
    matchDialogueSpeaker,
    orderDialogueCues,
    patchDialogueCueEffect,
    patchDialoguePresentation,
} from '../dialoguePresentationInspectorModel';

describe('dialogue presentation inspector model', () => {
    it('orders by offset without rewriting the source order or changing ties', () => {
        const cues: DialoguePresentationCue[] = [
            { at: 500, effect: { type: 'camera' } },
            { at: 0, effect: { type: 'shake' } },
            { at: 500, effect: { type: 'flash' } },
        ];
        expect(orderDialogueCues(cues).map(row => row.index)).toEqual([1, 0, 2]);
        expect(cues.map(cue => cue.effect.type)).toEqual(['camera', 'shake', 'flash']);
    });

    it('clears the entire field only when no authored data remains', () => {
        const presentation = { custom: { preserve: true }, startPose: 'aria.talk', talkAnimation: false } as const;
        expect(patchDialoguePresentation(presentation, { startPose: undefined }))
            .toEqual({ custom: { preserve: true }, talkAnimation: false });
        expect(patchDialoguePresentation({ cues: [], startPose: 'aria.talk' }, { cues: undefined, startPose: undefined }))
            .toBeUndefined();
    });

    it('preserves custom effect data while clearing or replacing known options', () => {
        const effect = { color: 12, custom: { preserve: true }, duration: 100, type: 'flash', wait: true } as const;
        const edited = patchDialogueCueEffect(effect, { duration: undefined });
        expect(edited).toStrictEqual({ color: 12, custom: { preserve: true }, type: 'flash', wait: true });
        expect(changeDialogueCueEffect(edited, { type: 'shake' })).toStrictEqual({ custom: { preserve: true }, type: 'shake' });
        expect(effect.duration).toBe(100);
    });

    it('resolves speaker IDs before display and character names', () => {
        const other = { displayName: 'Aria', name: 'aria' };
        const aria = { displayName: 'Aria Vale', name: 'Dr. Vale' };
        const characters = { aria, other };
        expect(matchDialogueSpeaker(characters, ' Aria ')).toBe(aria);
        expect(matchDialogueSpeaker(characters, 'DR. VALE')).toBe(aria);
        expect(matchDialogueSpeaker(characters, 'ARIA VALE')).toBe(aria);
        expect(matchDialogueSpeaker(characters, 'constructor')).toBeUndefined();
    });
});
