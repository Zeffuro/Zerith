import { describe, expect, it } from 'vitest';

import { buildLocalizedVoice, localizedVoice, setLocalizedVoice, splitVoiceOption } from '../localizationResourceModel';

const draft = { advance: '' as const, cue: '', recording: '', volume: '' };

describe('localized voice resources', () => {
    it('adds and removes exact namespace plus line IDs without traversing inherited keys', () => {
        const key = '["__proto__","constructor"]';
        const untouched = { chapter: { shared: '/old.ogg' } };
        const result = setLocalizedVoice({ voices: untouched }, key, '/new.ogg');
        expect(Object.hasOwn(result.voices ?? {}, '__proto__')).toBe(true);
        expect(localizedVoice(result, key)).toBe('/new.ogg');
        expect(setLocalizedVoice(result, key)).toEqual({ voices: untouched });
        expect(localizedVoice({ voices: untouched }, key)).toBeUndefined();
    });

    it('reads a selected cue and retains voice metadata outside the edited controls', () => {
        expect(splitVoiceOption('/voices/a.sheet.json:line:one')).toEqual({ assetUrl: '/voices/a.sheet.json', cue: 'line:one' });
        const previous = { assetUrl: '/old.sheet.json', cue: 'old', metadata: 'keep', onAdvance: 'continue' as const, volume: 0.5 };
        expect(buildLocalizedVoice(previous, { ...draft, recording: '/new.wav' })).toEqual({ assetUrl: '/new.wav', metadata: 'keep' });
        expect(buildLocalizedVoice(undefined, { ...draft, recording: '/voices/a.sheet.json:line:one', volume: '0.5' }))
            .toEqual({ assetUrl: '/voices/a.sheet.json', cue: 'line:one', volume: 0.5 });
    });

    it('rejects missing and incompatible cues rather than authoring a broken clip', () => {
        expect(() => buildLocalizedVoice(undefined, { ...draft, cue: 'old', recording: '/new.ogg' })).toThrow('Use an audiosheet');
        expect(() => buildLocalizedVoice(undefined, { ...draft, recording: '/new.sheet.json' })).toThrow('audiosheet cue');
        expect(() => buildLocalizedVoice(undefined, { ...draft, recording: '/new.ogg', volume: '-0.1' })).toThrow('non-negative');
    });
});
