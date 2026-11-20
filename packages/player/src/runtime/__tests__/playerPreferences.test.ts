import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PlayerPreferenceStorage } from '../playerPreferences';

import {
    applyPlayerPreferences,
    createDefaultPlayerPreferences,
    createPlayerPreferenceConfig,
    normalizePlayerPreferences,
    PLAYER_PREFERENCES_KEY,
    readPlayerPreferences,
    resetPlayerPreferences,
    writePlayerPreferences,
} from '../playerPreferences';

function memoryStorage(): PlayerPreferenceStorage {
    const values = new Map<string, string>();
    return {
        getItem: key => values.get(key),
        removeItem: key => { values.delete(key); },
        setItem: (key, value) => { values.set(key, value); },
    };
}

function unavailableStorage(): never {
    throw new Error('Denied');
}

describe('player preferences', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('derives bounded defaults from authored engine settings with auto advance disabled', () => {
        const defaults = createDefaultPlayerPreferences({
            accessibility: { captions: true, reducedMotion: true, selfVoicing: true, textScale: 1.5, typewriterSpeedMultiplier: 2 },
            audio: { bgmVolume: 0.3, masterVolume: 0.5, muted: true, sfxVolume: 0.8, voiceVolume: 0.7 },
            theme: { fontSize: 20 },
        });
        expect(defaults).toEqual({
            autoAdvance: false,
            bgmVolume: 0.3,
            captions: true,
            highContrast: false,
            masterVolume: 0.5,
            muted: true,
            reducedMotion: true,
            selfVoicing: true,
            sfxVolume: 0.8,
            skipMode: 'read',
            textOpacity: 1,
            textSize: 30,
            typewriterDelay: 60,
            uiScale: 1,
            voiceVolume: 0.7,
        });
        expect(createDefaultPlayerPreferences({ theme: { fontSize: 200 } }).textSize).toBe(72);
        expect(createDefaultPlayerPreferences({ accessibility: { typewriterSpeedMultiplier: Number.NaN } }).typewriterDelay).toBe(30);
    });

    it('loads legacy records over authored and system defaults and respects explicit motion settings', () => {
        const matchMedia = vi.fn(() => ({ matches: true }));
        vi.stubGlobal('matchMedia', matchMedia);
        const defaults = createDefaultPlayerPreferences({
            accessibility: { backgroundOpacity: 0.4, highContrast: true, textOpacity: 0.72, uiScale: 1.55 },
            theme: { boxAlpha: 0.4, fontSize: 65 },
        });
        expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
        expect(defaults).toMatchObject({ backgroundOpacity: 0.4, highContrast: true, reducedMotion: true, textOpacity: 0.72, textSize: 65, uiScale: 1.55 });
        const storage = memoryStorage();
        storage.setItem(PLAYER_PREFERENCES_KEY, '{"version":1,"muted":true,"textSize":40}');
        expect(readPlayerPreferences(storage, defaults)).toEqual({ preferences: { ...defaults, muted: true, textSize: 40 } });
        storage.setItem(PLAYER_PREFERENCES_KEY, '{"version":1,"reducedMotion":false}');
        expect(readPlayerPreferences(storage, defaults)).toEqual({ preferences: { ...defaults, reducedMotion: false } });
        expect(createDefaultPlayerPreferences({ accessibility: { backgroundOpacity: 0, reducedMotion: false }, theme: { boxAlpha: 0.4 } })).toMatchObject({
            backgroundOpacity: 0, reducedMotion: false,
        });
    });

    it('bounds UI values and rejects malformed types and inherited properties', () => {
        expect(normalizePlayerPreferences({ skipMode: 'all' }).skipMode).toBe('all');
        expect(normalizePlayerPreferences({ skipMode: 'invalid' }).skipMode).toBe('read');
        expect(normalizePlayerPreferences({ masterVolume: 3, textSize: 8, typewriterDelay: 200, voiceVolume: -1 })).toMatchObject({
            masterVolume: 1, textSize: 14, typewriterDelay: 120, voiceVolume: 0,
        });
        expect(normalizePlayerPreferences({ captions: 'yes', masterVolume: Number.NaN, textSize: 20.4 })).toMatchObject({
            captions: false, masterVolume: 1, textSize: 20,
        });
        expect(normalizePlayerPreferences(Object.create({ muted: true }) as unknown)).toEqual(createDefaultPlayerPreferences());
    });

    it('persists and resets through each supplied game storage independently', () => {
        const first = memoryStorage();
        const second = memoryStorage();
        const defaults = createDefaultPlayerPreferences({ accessibility: { backgroundOpacity: 0.65, highContrast: true, uiScale: 1.25 }, audio: { bgmVolume: 0.6 }, theme: { fontSize: 18 } });
        const changed = normalizePlayerPreferences({ autoAdvance: true, backgroundOpacity: 0, highContrast: false, masterVolume: 0.4, textOpacity: 0, textSize: 72, uiScale: 2 }, defaults);
        expect(writePlayerPreferences(first, changed)).toEqual({});
        expect(readPlayerPreferences(first, defaults)).toEqual({ preferences: changed });
        expect(readPlayerPreferences(second, defaults)).toEqual({ preferences: defaults });
        expect(first.getItem(PLAYER_PREFERENCES_KEY)).toContain('"version":1');
        expect(resetPlayerPreferences(first, defaults)).toEqual({ preferences: defaults });
        expect(readPlayerPreferences(first, defaults).preferences).toEqual(defaults);
    });

    it('round-trips exact character IDs in a large v1 preferences record and resets their overrides', () => {
        const storage = memoryStorage();
        const defaults = createDefaultPlayerPreferences();
        const characterVoiceVolumes = {
            ['__proto__']: 0.2, ' Aria ': 0.7, Aria: 0, aria: 0.3, constructor: 0.4, 'é': 0.5, 'e\u0301': 0.6,
            ...Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`${index}${'long-id'.repeat(9)}`, 0.1])),
        };
        const changed = { ...defaults, characterVoiceVolumes, muted: true };
        expect(writePlayerPreferences(storage, changed)).toEqual({});
        expect(storage.getItem(PLAYER_PREFERENCES_KEY)?.length).toBeGreaterThan(4096);
        expect(readPlayerPreferences(storage, defaults)).toEqual({ preferences: changed });
        expect(resetPlayerPreferences(storage, defaults)).toEqual({ preferences: defaults });
        expect(readPlayerPreferences(storage, defaults)).toEqual({ preferences: defaults });
    });

    it.each([
        JSON.parse('null') as unknown, [], { Aria: '0.5' }, { Aria: 1.01 }, { Aria: -0.01 }, { '': 0.5 },
        { ['x'.repeat(257)]: 0.5 },
        Object.fromEntries(Array.from({ length: 257 }, (_, index) => [String(index), 0.5])),
        Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`${index}${'漢'.repeat(192)}`, 0.5])),
    ].map(characterVoiceVolumes => ({ characterVoiceVolumes })))('keeps unrelated stored settings when an optional voice override map is invalid', ({ characterVoiceVolumes }) => {
        const storage = memoryStorage();
        const defaults = createDefaultPlayerPreferences();
        storage.setItem(PLAYER_PREFERENCES_KEY, JSON.stringify({ characterVoiceVolumes, muted: true, skipMode: 'all', version: 1 }));
        expect(readPlayerPreferences(storage, defaults)).toEqual({
            preferences: { ...defaults, muted: true, skipMode: 'all' },
            warning: 'Saved character voice settings were invalid.',
        });
    });

    it('ignores accessors when normalizing preference fields and rejects maps with accessor entries', () => {
        const read = vi.fn(() => { throw new Error('Unexpected read'); });
        const defaults = createDefaultPlayerPreferences();
        const accessor = { enumerable: true, get: read };
        expect(normalizePlayerPreferences(Object.defineProperties({}, { characterVoiceVolumes: accessor, muted: accessor }))).toEqual(defaults);
        const volumes = Object.defineProperty({ Aria: 0.5 }, 'Haru', accessor);
        expect(normalizePlayerPreferences({ characterVoiceVolumes: volumes, muted: true })).toEqual({ ...defaults, muted: true });
        expect(read).not.toHaveBeenCalled();
    });

    it('reports failed map writes without replacing the prior valid settings', () => {
        const storage = memoryStorage();
        const defaults = createDefaultPlayerPreferences();
        const valid = { ...defaults, characterVoiceVolumes: { Aria: 0.5 } };
        writePlayerPreferences(storage, valid);
        expect(writePlayerPreferences(storage, { ...defaults, characterVoiceVolumes: { Aria: Infinity }, muted: true }).warning).toBeTruthy();
        expect(readPlayerPreferences(storage, defaults)).toEqual({ preferences: valid });
    });

    it('replaces or clears active voice gain overrides through the optional engine setter', () => {
        const setCharacterVoiceVolumes = vi.fn();
        const engine = {
            audio: { muted: false, setCharacterVoiceVolumes, setMasterVolume: vi.fn(), setVolume: vi.fn() },
            setAutoAdvance: vi.fn(),
            theme: { fontSize: 24 },
        };
        const defaults = createDefaultPlayerPreferences();
        applyPlayerPreferences(engine, { ...defaults, characterVoiceVolumes: { Aria: 0, aria: 0.5 } });
        applyPlayerPreferences(engine, { ...defaults, characterVoiceVolumes: { Aria: Infinity } });
        applyPlayerPreferences(engine, defaults);
        expect(setCharacterVoiceVolumes.mock.calls).toEqual([[{ Aria: 0, aria: 0.5 }], [{}], [{}]]);
    });

    it.each(['{', '[]', 'null', '{"version":2}', '{"version":1,"__proto__":{"muted":true}}', '{"version":1,"textSize":100}', '{"version":1,"typewriterDelay":0.5}', '{"version":1,"muted":1}', '{"version":1,"skipMode":"invalid"}', '{"version":1,"unknown":true}', ' '.repeat(4097)])('recovers safely from corrupt or unsupported stored data', serialized => {
        const storage = memoryStorage();
        storage.setItem(PLAYER_PREFERENCES_KEY, serialized);
        const defaults = createDefaultPlayerPreferences({ audio: { masterVolume: 0.8 } });
        const result = readPlayerPreferences(storage, defaults);
        expect(result.preferences).toEqual(defaults);
        expect(result.warning).toBeTruthy();
        expect(storage.getItem(PLAYER_PREFERENCES_KEY)).toBe(serialized);
    });

    it.each([{ backgroundOpacity: 1.1 }, { highContrast: 'true' }, { textOpacity: -0.1 }, { textSize: 73 }, { uiScale: 0.9 }, { uiScale: 2.1 }])('rejects invalid saved accessibility values %j', invalid => {
        const storage = memoryStorage();
        const defaults = createDefaultPlayerPreferences();
        storage.setItem(PLAYER_PREFERENCES_KEY, JSON.stringify({ ...invalid, version: 1 }));
        expect(readPlayerPreferences(storage, defaults)).toEqual({ preferences: defaults, warning: 'Saved player settings were invalid. Default settings are in use.' });
    });

    it('survives blocked storage and accepts absence of a persistence provider', () => {
        const storage = { getItem: unavailableStorage, removeItem: unavailableStorage, setItem: unavailableStorage };
        const defaults = createDefaultPlayerPreferences();
        expect(readPlayerPreferences(storage, defaults).warning).toBeTruthy();
        expect(writePlayerPreferences(storage, defaults).warning).toBeTruthy();
        const result = resetPlayerPreferences(storage, defaults);
        expect(result.preferences).toEqual(defaults);
        expect(typeof result.warning).toBe('string');
        expect(readPlayerPreferences(undefined, defaults)).toEqual({ preferences: defaults });
        expect(writePlayerPreferences(undefined, defaults)).toEqual({});
    });

    it('applies settings through narrow setters without resetting active dialogue', () => {
        const engine = {
            audio: { muted: false, setMasterVolume: vi.fn(), setVolume: vi.fn() },
            setAutoAdvance: vi.fn(),
            setPresentationAccessibility: vi.fn(),
            theme: { fontSize: 24 },
        };
        const dialogue = {
            reset: vi.fn(),
            setAutoAdvanceDelay: vi.fn(),
            setCaptionsEnabled: vi.fn(),
            setReducedMotion: vi.fn(),
            setSelfVoicingEnabled: vi.fn(),
            setTextSize: vi.fn(),
            setTypewriterSpeed: vi.fn(),
        };
        const preferences = normalizePlayerPreferences({ autoAdvance: true, backgroundOpacity: 0, bgmVolume: 0.3, captions: true, highContrast: true, masterVolume: 0.6, muted: true, reducedMotion: true, selfVoicing: true, textOpacity: 0.4, textSize: 32, typewriterDelay: 60, uiScale: 1.5 });
        applyPlayerPreferences(engine, preferences, dialogue);
        expect(engine.audio.setMasterVolume).toHaveBeenCalledWith(0.6);
        expect(engine.audio.setVolume.mock.calls).toEqual([['bgm', 0.3], ['sfx', 1], ['voice', 1]]);
        expect(engine.audio.muted).toBe(true);
        expect(engine.theme.fontSize).toBe(32);
        expect(dialogue.setTextSize).toHaveBeenCalledWith(32);
        expect(dialogue.setTypewriterSpeed).toHaveBeenCalledWith(60);
        expect(dialogue.setCaptionsEnabled).toHaveBeenCalledWith(true);
        expect(dialogue.setSelfVoicingEnabled).toHaveBeenCalledWith(true);
        expect(dialogue.setReducedMotion).toHaveBeenCalledWith(true);
        expect(engine.setPresentationAccessibility).toHaveBeenCalledWith({ backgroundOpacity: 0, highContrast: true, reducedMotion: true, textOpacity: 0.4, textSize: 32, uiScale: 1.5 });
        expect(engine.setAutoAdvance).toHaveBeenCalledWith(1500);
        expect(dialogue.setAutoAdvanceDelay).toHaveBeenCalledWith(1500);
        expect(dialogue.reset).not.toHaveBeenCalled();
        applyPlayerPreferences(engine, createDefaultPlayerPreferences(), dialogue);
        expect(engine.setAutoAdvance.mock.calls.at(-1)).toEqual([undefined]);
        expect(dialogue.setAutoAdvanceDelay.mock.calls.at(-1)).toEqual([undefined]);
    });

    it('builds startup configuration preserving authored callbacks and unrelated fields', () => {
        const announceDialogue = vi.fn();
        const config = { accessibility: { announceDialogue, highContrast: true, textScale: 1.5 }, audio: { defaultBlipUrl: 'blip.ogg' }, debug: true, theme: { fontFamily: 'serif', fontSize: 20 } };
        const preferences = normalizePlayerPreferences({ backgroundOpacity: 0.35, captions: true, highContrast: false, textOpacity: 0.8, textSize: 32, typewriterDelay: 60, uiScale: 1.4 });
        const result = createPlayerPreferenceConfig(config, preferences);
        expect(result).toMatchObject({
            accessibility: { announceDialogue, backgroundOpacity: 0.35, captions: true, highContrast: false, textOpacity: 0.8, textScale: 1, typewriterSpeedMultiplier: 2, uiScale: 1.4 },
            audio: { defaultBlipUrl: 'blip.ogg', masterVolume: 1 },
            debug: true,
            theme: { fontFamily: 'serif', fontSize: 32 },
        });
        expect(config.accessibility.textScale).toBe(1.5);
    });

    it('leaves panel-specific authored fills in use until background opacity is explicitly changed', () => {
        const config = { theme: { boxAlpha: 0 } };
        const defaults = createDefaultPlayerPreferences(config);
        expect(defaults).not.toHaveProperty('backgroundOpacity');
        expect(createPlayerPreferenceConfig(config, defaults)).toMatchObject({ accessibility: { backgroundOpacity: undefined }, theme: { boxAlpha: 0 } });
        const explicit = normalizePlayerPreferences({ backgroundOpacity: 0 }, defaults);
        expect(createPlayerPreferenceConfig(config, explicit).accessibility?.backgroundOpacity).toBe(0);
    });
});
