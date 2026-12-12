import type { BaseCommand, SaveState } from '@zeffuro/zerith-core';

import { describe, expect, it } from 'vitest';

import { stageFutureDialogue } from '../previewFutureDialogue';

const opening = { lineId: 'opening', speaker: '', text: 'It was late.', type: 'dialogue' };
const choice = { id: 'destination', options: [
    { commands: [{ key: 'route', type: 'set', value: 'stay' }], id: 'stay', label: 'Stay' },
    { commands: [{ key: 'route', type: 'set', value: 'go' }], id: 'go', label: 'Go' },
], type: 'choice' };
const future = { lineId: 'later', speaker: 'Lyn', text: 'I heard the light switch.', type: 'dialogue' };
const revised = { ...future, text: 'I heard the door close.' };
const scene = { kind: 'scene', name: 'preview' } as const;
const units = [{ identity: '$primary-originals', unit: scene }];

function catalog(script: BaseCommand[] = [opening, choice, revised], macros: Record<string, BaseCommand[]> = {}) {
    return { fingerprint: JSON.stringify([script, Object.entries(macros)]), macros, scenes: { closing: script, preview: script } };
}

function fixture(earlier: BaseCommand[] = [opening, choice, future], later: BaseCommand[] = [opening, choice, revised], macros = {}) {
    const after = catalog(later, macros), before = catalog(earlier, macros);
    const runtimeScript = earlier.map((command, originalIndex) => ({ command, kind: 'original' as const, originalIndex }));
    const system = { items: [], sprites: {}, weather: {} };
    const audio = { sfx: [], version: 1 as const };
    const narrative = { audio, items: [], version: 1 as const };
    const history = [{ speaker: '', text: opening.text, timestamp: 0 }];
    const point = (index: number, kind: 'choice' | 'dialogue') => ({
        injectedCommands: [],
        nextIndex: index + 1,
        provenance: {
            injected: [], occurrence: 1,
            replay: { frames: [], iterations: [], origin: { address: { path: [index], unit: scene }, kind: 'authored' as const } },
            runtime: runtimeScript.map(() => 'original' as const),
            units,
            version: 1 as const,
        },
        replay: { command: earlier[index], kind },
    });
    const metadata = [{ scene: 'preview', speaker: '', text: opening.text }, { scene: 'preview', speaker: '', text: 'Choice' }];
    const position = point(1, 'choice');
    const save: Parameters<typeof stageFutureDialogue>[0]['save'] = {
        continuation: { ...position, runtimeScript, sourceFingerprint: before.fingerprint },
        index: 0,
        meta: { savedAt: 0, sceneName: 'preview', slot: 0 },
        narrative,
        renderedChoice: { labels: ['Stay', 'Go'], selected: 1 },
        rollback: {
            frames: [point(0, 'dialogue'), position].map((continuation, index) => ({
                continuation: { ...continuation, provenance: { ...continuation.provenance, units: [0] } },
                metadata: metadata[index],
                payload: { history, items: [], state: { visits: index }, system: { ...system, history }, version: 1 },
                resources: { audio },
                source: 0,
            })),
            sources: [{ runtimeScript, scene: 'preview', sourceFingerprint: before.fingerprint }],
            units,
            version: 1,
        },
        saveSchemaVersion: 3,
        sceneName: 'preview',
        state: { visits: 1 },
        system: { ...system, history },
    };
    return { after, before, metadata, save: structuredClone(save), sourceScene: 'closing' };
}

describe('stageFutureDialogue', () => {
    it('rewrites the future dialogue in both sources and preserves detached historical frames', () => {
        const input = fixture();
        const original = structuredClone(input.save);
        const candidate = stageFutureDialogue(input)!;
        const revisedEntries = [opening, choice, revised].map((command, originalIndex) => ({ command, kind: 'original', originalIndex }));

        expect(candidate).toEqual({
            ...original,
            continuation: { ...original.continuation, runtimeScript: revisedEntries, sourceFingerprint: input.after.fingerprint },
            rollback: { ...original.rollback, sources: [{ runtimeScript: revisedEntries, scene: 'preview', sourceFingerprint: input.after.fingerprint }] },
        });
        expect(candidate.rollback.frames[0].payload.state).not.toBe(input.save.rollback!.frames[0].payload.state);
        expect(candidate.continuation.runtimeScript[2].command).not.toBe(input.after.scenes.preview[2]);
        expect(input.save).toEqual(original);
    });

    it('rewrites all later dialogue changes in both runtime scripts without changing rollback frames', () => {
        const intervening = { key: 'visits', type: 'set', value: 2 };
        const final = { ...future, lineId: 'final', text: 'Then it was quiet.' };
        const revisedFinal = { ...final, text: 'Then the street fell quiet.' };
        const replacement = [opening, choice, revised, intervening, revisedFinal];
        const input = fixture([opening, choice, future, intervening, final], replacement);
        const original = structuredClone(input.save);
        const candidate = stageFutureDialogue(input)!;
        const entries = replacement.map((command, originalIndex) => ({ command, kind: 'original', originalIndex }));

        expect(candidate.continuation.runtimeScript).toEqual(entries);
        expect(candidate.rollback.sources).toEqual([{ runtimeScript: entries, scene: 'preview', sourceFingerprint: input.after.fingerprint }]);
        expect(candidate.rollback.frames).toEqual(original.rollback!.frames);
        expect(input.save).toEqual(original);
        expect(stageFutureDialogue(fixture(
            [opening, choice, future, intervening, final],
            [opening, choice, revised, intervening, { ...revisedFinal, text: 'Hello {name}.' }],
        ))).toBeUndefined();
    });

    it.each([
        ['an earlier edit', [{ ...opening, text: 'Earlier.' }, choice, future]],
        ['a replacement ID', [opening, choice, { ...revised, lineId: 'replacement' }]],
        ['a moved command', [opening, revised, choice]],
        ['a mix of earlier and later edits', [{ ...opening, text: 'Earlier.' }, choice, revised]],
        ['new voice properties', [opening, choice, { ...revised, voice: '/voice.wav' }]],
        ['interpolation', [opening, choice, { ...revised, text: 'Hello {name}.' }]],
        ['presentation markup', [opening, choice, { ...revised, text: 'Look. {wait:500} <i>Listen.</i>' }]],
        ['a changed branch', [opening, { ...choice, options: choice.options.slice(1) }, revised]],
    ] satisfies [string, BaseCommand[]][])('rejects %s', (_description, script) => {
        expect(stageFutureDialogue(fixture(undefined, script))).toBeUndefined();
    });

    it.each([
        ['a duplicate line identity', { ...opening, lineId: future.lineId }],
        ['a nested branch', { ...choice, id: 'new-choice', options: [{ commands: [choice], id: 'nested', label: 'Nest' }] }],
        ['a navigation command', { to: 'closing', type: 'jump' }],
        ['a non-stock command', { type: 'plugin_example' }],
        ['a nonstandard state write', { key: 'score', scope: 'persistent', type: 'set', value: 1 }],
    ] satisfies [string, BaseCommand][])('rejects an otherwise unchanged script with %s', (_description, command) => {
        expect(stageFutureDialogue(fixture([opening, choice, command, future], [opening, choice, command, revised]))).toBeUndefined();
    });

    it('allows an unchanged call to a leaf-only macro', () => {
        const macro = { title: [{ style: 'title', text: 'Beginning', type: 'screen_text' }] };
        const call = { name: 'title', type: 'call' };
        expect(stageFutureDialogue(fixture([opening, choice, call, future], [opening, choice, call, revised], macro))).toBeDefined();
    });

    it('rejects a future line ID shared by a choice label', () => {
        const duplicate = { ...choice, options: [{ ...choice.options[0], labelId: future.lineId }, choice.options[1]] };
        expect(stageFutureDialogue(fixture([opening, duplicate, future], [opening, duplicate, revised]))).toBeUndefined();
    });

    it('checks the full named scene and macro catalog', () => {
        const input = fixture();
        expect(stageFutureDialogue({ ...input, after: { ...input.after, fingerprint: input.before.fingerprint } })).toBeUndefined();
        expect(stageFutureDialogue({ ...input, after: { ...input.after, scenes: { ...input.after.scenes, other: [] } } })).toBeUndefined();
        expect(stageFutureDialogue({ ...input, after: { ...input.after, scenes: { ...input.after.scenes, closing: [] } } })).toBeUndefined();
        expect(stageFutureDialogue({ ...input, after: catalog(undefined, { new: [opening] }) })).toBeUndefined();
        expect(stageFutureDialogue(fixture(undefined, undefined, { nested: [{ name: 'nested', type: 'call' }] }))).toBeUndefined();
    });

    it.each([
        ['missing rollback', (save: SaveState) => { delete save.rollback; }],
        ['missing checkpoint', (save: SaveState) => { save.rollback!.frames.shift(); }],
        ['reordered checkpoints', (save: SaveState) => { save.rollback!.frames.reverse(); }],
        ['wrong source index', (save: SaveState) => { save.rollback!.frames[0].source = 1; }],
        ['stale history fingerprint', (save: SaveState) => { save.rollback!.sources[0].sourceFingerprint = 'stale'; }],
        ['forged history replay', (save: SaveState) => { save.rollback!.frames[0].continuation.replay!.command = revised; }],
        ['different choice anchor state', (save: SaveState) => { save.rollback!.frames[1].payload.state = { visits: -1 }; }],
        ['different choice anchor occurrence', (save: SaveState) => { save.rollback!.frames[1].continuation.provenance!.occurrence = 9; }],
    ])('rejects %s', (_description, modify) => {
        const input = fixture();
        modify(input.save);
        expect(stageFutureDialogue(input)).toBeUndefined();
    });
});
