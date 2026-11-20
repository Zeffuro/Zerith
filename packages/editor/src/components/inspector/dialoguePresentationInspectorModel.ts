import type { CharacterDefinition, DialoguePresentation, DialoguePresentationCue, DialoguePresentationEffect } from '@zeffuro/zerith-core';

import { toRecord } from '../../utils/typeGuards';

export const cueEffectLabels = {
    camera: 'Camera',
    flash: 'Flash',
    sfx: 'Sound effect',
    shake: 'Shake',
} satisfies Record<DialoguePresentationEffect['type'], string>;

const cueEffectFields = {
    camera: ['duration', 'hold', 'motion', 'xRatio', 'yRatio', 'zoom'],
    flash: ['color', 'duration', 'wait'],
    sfx: ['assetUrl', 'volume'],
    shake: ['duration', 'intensity', 'wait'],
} satisfies Record<DialoguePresentationEffect['type'], string[]>;

export function changeDialogueCueEffect(
    previous: DialoguePresentationEffect | undefined,
    next: DialoguePresentationEffect,
): DialoguePresentationEffect {
    const custom = { ...toRecord(previous) };
    if (previous && Object.hasOwn(cueEffectFields, previous.type)) {
        for (const key of cueEffectFields[previous.type]) delete custom[key];
    }
    return { ...custom, ...next };
}

export function cueOffset(cue: DialoguePresentationCue | undefined): number {
    const at = cue?.at;
    return typeof at === 'number' && Number.isFinite(at) ? at : 0;
}

export function matchDialogueSpeaker(characters: Record<string, CharacterDefinition>, speaker: string) {
    const normalized = normalizeName(speaker);
    if (!normalized) return;
    if (Object.hasOwn(characters, speaker)) return characters[speaker];
    const entries = Object.entries(characters);
    return (entries.find(([id]) => normalizeName(id) === normalized)
        ?? entries.find(([, character]) => normalizeName(character.name) === normalized || normalizeName(character.displayName) === normalized))?.[1];
}

export function orderDialogueCues(cues: readonly DialoguePresentationCue[]) {
    return cues.map((cue, index) => ({ cue, index })).toSorted((left, right) => cueOffset(left.cue) - cueOffset(right.cue));
}

export function patchDialogueCueEffect(effect: DialoguePresentationEffect, patch: Partial<DialoguePresentationEffect>): DialoguePresentationEffect {
    const result = { ...effect, ...patch } as DialoguePresentationEffect;
    for (const [field, value] of Object.entries(result)) {
        if (value === undefined) delete result[field];
    }
    return result;
}

export function patchDialoguePresentation(presentation: DialoguePresentation | undefined, patch: Partial<DialoguePresentation>) {
    const value = Object.fromEntries(Object.entries({ ...toRecord(presentation), ...patch }).filter(([, field]) => field !== undefined));
    return Object.keys(value).length > 0 ? value : undefined;
}

function normalizeName(name?: string): string | undefined {
    return typeof name === 'string' ? name.trim().toLowerCase() : undefined;
}
