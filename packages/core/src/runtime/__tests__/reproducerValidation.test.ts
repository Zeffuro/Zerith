import { describe, expect, it, vi } from 'vitest';

import type { CommandProvenance, Script } from '../../types';

import { sourceFingerprint } from '../../managers/flowContinuation';
import { authoredProvenance } from '../commandProvenance';
import { assertReproducerContinuation, parseReproducerSave } from '../reproducerValidation';

function fixture(): { save: ReturnType<typeof parseReproducerSave>; script: Script } {
    const choice = { options: [{ commands: [{ key: 'route', type: 'set', value: 'first' }, { assetUrl: '/assets/cues.json:rain', type: 'sfx' }], label: 'First' }], type: 'choice' };
    const script = [{ body: [choice], from: 1, iterator: 'i', to: 2, type: 'for' }];
    const owner = { path: [0], unit: { kind: 'scene', name: 'preview' } } as const;
    const iterator: CommandProvenance = { frames: [], iterations: [{ index: 0, owner, value: 1 }], origin: { kind: 'generated', owner, reason: 'for-iterator' } };
    const loopCommand = { key: 'i', type: 'set', value: 1 };
    return {
        save: {
            contentSchemaVersion: 2,
            continuation: {
                injectedCommands: [loopCommand],
                nextIndex: 1,
                provenance: {
                    injected: [iterator],
                    occurrence: 0,
                    replay: authoredProvenance('scene', 'preview', [0, 'body', 0]),
                    runtime: ['original', iterator],
                    units: [{ identity: '$primary-originals', unit: owner.unit }],
                    version: 1,
                },
                replay: { command: choice, kind: 'choice' },
                runtimeScript: [{ command: script[0], kind: 'original', originalIndex: 0 }, { command: loopCommand, kind: 'injected' }],
                sourceFingerprint: sourceFingerprint(script, []),
            },
            index: 0,
            meta: { contentSchemaVersion: 2, savedAt: 0, saveSchemaVersion: 3, sceneName: 'preview', slot: 0 },
            narrative: {
                audio: {
                    bgm: { gain: 1, loop: true, paused: false, source: { kind: 'url', url: '/assets/score.ogg' }, start: 0 },
                    sfx: [{ cueGain: 1, gain: 1, loop: true, paused: false, source: { cue: 'rain', kind: 'cue', sheet: '/assets/cues.json', source: '/assets/rain.ogg' }, start: 0 }],
                    version: 1,
                },
                items: [{ description: 'Found on the desk.', id: 'note', imageUrl: 'assets/note.png', name: 'Note', type: 'evidence' }],
                version: 1,
            },
            renderedChoice: { labels: ['First'], selected: 0 },
            saveSchemaVersion: 3,
            sceneName: 'preview',
            state: { route: 'overridden' },
            system: {
                background: '/assets/background%20night%232.png',
                bgm: '/assets/score.ogg',
                dialogue: { portraitUrl: 'assets/Portrait 夜.png', speaker: 'Ada', text: 'Choose.' },
                history: [{ speaker: 'Ada', text: 'Choose.', timestamp: 1 }],
                items: ['note'],
                sprites: { ada: { animation: 'idle', assetUrl: 'assets/ada.png', pose: 'smile' } },
                weather: { rain: { id: 'rain', preset: 'rain' } },
            },
        },
        script,
    };
}

describe('portable reproducer primary validation', () => {
    it('detaches a v3 primary with a nested authored choice and verified loop control', () => {
        const { save, script } = fixture();
        const parsed = parseReproducerSave(save);
        assertReproducerContinuation(parsed.continuation, save.sceneName, () => script);
        expect(parsed).toEqual(save);
        expect(parsed).not.toBe(save);
        expect(parsed.system.sprites.ada).not.toBe(save.system.sprites.ada);
        expect(parsed.continuation.replay.command).not.toBe(save.continuation.replay.command);
    });

    it.each(['rollback', 'persistentState', 'readProgress', 'preferences'])('refuses the extra root field %s', key => {
        expect(() => parseReproducerSave({ ...fixture().save, [key]: {} })).toThrow(/save fields/);
    });

    it('refuses thumbnails, history read flags, unknown nested fields and inconsistent duplicates', () => {
        const { save } = fixture();
        expect(() => parseReproducerSave({ ...save, meta: { ...save.meta, thumbnailDataUrl: 'data:image/png,' } })).toThrow(/metadata fields/);
        expect(() => parseReproducerSave({ ...save, system: { ...save.system, history: [{ ...save.system.history![0], readState: {} }] } })).toThrow(/history entry fields/);
        expect(() => parseReproducerSave({ ...save, system: { ...save.system, sprites: { ada: { selective: true } } } })).toThrow(/sprite fields/);
        expect(() => parseReproducerSave({ ...save, system: { ...save.system, items: [] } })).toThrow(/inventory does not match/);
        expect(() => parseReproducerSave({ ...save, system: { ...save.system, bgm: 'assets/other.ogg' } })).toThrow(/does not match/);
    });

    it('refuses optional provenance fallback, runtime or injected unknown origins and non-authored replay', () => {
        const { save } = fixture();
        const { continuation } = save;
        const { provenance } = continuation;
        const unknown = { frames: [], iterations: [], origin: { kind: 'unknown', reason: 'external-injection' } };
        for (const altered of [
            { ...provenance, injected: [] },
            { ...provenance, injected: [unknown] },
            { ...provenance, runtime: ['original', unknown] },
            { ...provenance, replay: provenance.injected[0] },
        ]) {
            expect(() => parseReproducerSave({ ...save, continuation: { ...continuation, provenance: altered } })).toThrow(/provenance/);
        }
    });

    it('rejects a syntactically valid generated control with modified command data', () => {
        const { save, script } = fixture();
        save.continuation.injectedCommands[0] = { key: 'i', type: 'set', value: 99 };
        const parsed = parseReproducerSave(save);
        expect(() => assertReproducerContinuation(parsed.continuation, parsed.sceneName, () => script)).toThrow(/does not match its authored owner/);
    });

    it('checks authored replay and every original against the actual source', () => {
        const { save, script } = fixture();
        const parsed = parseReproducerSave(save);
        parsed.continuation.replay.command.options = [{ label: 'Forged' }];
        expect(() => assertReproducerContinuation(parsed.continuation, parsed.sceneName, () => script)).toThrow(/does not match the saved occurrence/);
        const original = parseReproducerSave(save);
        expect(() => assertReproducerContinuation(original.continuation, original.sceneName, () => [{ ...script[0], to: 3 }])).toThrow(/source changed/);
    });

    it.each([
        '//remote.invalid/logo.png', 'https://remote.invalid/a', 'file:///a', 'blob:opaque', 'data:image/png,a',
        'C:/outside.png', String.raw`C:\outside.png`, 'assets/../outside.png', '/%2e%2e/outside.png', '%2f%2fremote.invalid/a',
        '/assets/%5coutside.png', '/assets/%252e%252e/outside.png', 'assets/%2e%2e%20/outside.png', '/assets/NUL.png',
        'assets/picture.png?variable=1', '/assets/picture.png#anchor',
    ])('rejects an unsafe saved background reference %s', background => {
        const { save } = fixture();
        expect(() => parseReproducerSave({ ...save, system: { ...save.system, background } })).toThrow(/project-local/);
    });

    it('validates loadable paths in portraits, sprites, inventory, and both cue references', () => {
        const { save } = fixture();
        const invalid = 'https://remote.invalid/file';
        const { audio } = save.narrative;
        const cue = audio.sfx[0].source;
        for (const altered of [
            { ...save, system: { ...save.system, dialogue: { ...save.system.dialogue, portraitUrl: invalid } } },
            { ...save, system: { ...save.system, sprites: { ada: { assetUrl: invalid } } } },
            { ...save, narrative: { ...save.narrative, items: [{ ...save.narrative.items[0], imageUrl: invalid }] } },
            { ...save, narrative: { ...save.narrative, audio: { ...audio, sfx: [{ ...audio.sfx[0], source: { ...cue, sheet: invalid } }] } } },
            { ...save, narrative: { ...save.narrative, audio: { ...audio, sfx: [{ ...audio.sfx[0], source: { ...cue, source: invalid } }] } } },
        ]) expect(() => parseReproducerSave(altered)).toThrow(/project-local/);
    });

    it('refuses unsafe command resource paths hidden in an authored choice body', () => {
        const { save } = fixture();
        save.continuation.replay.command.options = [{ commands: [{ assetUrl: 'https://remote.invalid/sheet.json:rain', type: 'sfx' }], label: 'Next' }];
        expect(() => parseReproducerSave(save)).toThrow(/project-local/);
    });

    it('rejects accessor or oversized save input before reading state', () => {
        const { save } = fixture();
        const getter = vi.fn(() => save.state);
        expect(() => parseReproducerSave(Object.defineProperty({ ...save }, 'state', { get: getter }))).toThrow(/data properties/);
        expect(getter).not.toHaveBeenCalled();
        expect(() => parseReproducerSave({ ...save, state: { large: 'x'.repeat(32 * 1024 * 1024) } })).toThrow(/byte budget/);
    });
});
