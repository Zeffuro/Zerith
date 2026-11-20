import type { DialogueSkipMode, EngineConfig } from '@zeffuro/zerith-core';
import type { LocaleSelection } from '@zeffuro/zerith-core';

import { parseLocaleSelection } from '@zeffuro/zerith-core/utils/Localization';

export interface PlayerPreferenceDialogue {
    setAutoAdvanceDelay(delay: number | undefined): void;
    setCaptionsEnabled(enabled: boolean): void;
    setReducedMotion(enabled: boolean): void;
    setSelfVoicingEnabled(enabled: boolean): void;
    setTextSize?(size: number): void;
    setTypewriterSpeed(delay: number): void;
}

export interface PlayerPreferenceEngine {
    audio: {
        muted: boolean;
        setCharacterVoiceVolumes?(volumes: Readonly<Record<string, number>>): void;
        setMasterVolume(volume: number): void;
        setVolume(channel: 'bgm' | 'sfx' | 'voice', volume: number): void;
    };
    setAutoAdvance(delay: number | undefined): void;
    setPresentationAccessibility?(settings: Pick<PlayerPreferences, 'backgroundOpacity' | 'highContrast' | 'reducedMotion' | 'textOpacity' | 'textSize' | 'uiScale'>): void;
    theme: { fontSize: number };
}

export interface PlayerPreferenceResult {
    preferences: PlayerPreferences;
    warning?: string;
}

export interface PlayerPreferences {
    autoAdvance: boolean;
    backgroundOpacity?: number;
    bgmVolume: number;
    captions: boolean;
    characterVoiceVolumes?: Readonly<Record<string, number>>;
    highContrast: boolean;
    locale?: LocaleSelection;
    masterVolume: number;
    muted: boolean;
    reducedMotion: boolean;
    selfVoicing: boolean;
    sfxVolume: number;
    skipMode: DialogueSkipMode;
    textOpacity: number;
    textSize: number;
    typewriterDelay: number;
    uiScale: number;
    voiceVolume: number;
}

export interface PlayerPreferenceStorage {
    getItem(key: string): null | string | undefined;
    removeItem(key: string): void;
    setItem(key: string, value: string): void;
}

export const PLAYER_PREFERENCES_KEY = 'player_preferences';
const MAX_PREFERENCE_LENGTH = 4096;
const MAX_CHARACTER_VOICE_ENTRIES = 256;
const MAX_CHARACTER_ID_LENGTH = 256;
const MAX_CHARACTER_VOICE_MAP_BYTES = 8192;
const MAX_STORED_PREFERENCE_LENGTH = MAX_PREFERENCE_LENGTH + MAX_CHARACTER_VOICE_MAP_BYTES + ',"characterVoiceVolumes":'.length;
const AUTO_ADVANCE_DELAY = 1500;
const BOOLEAN_KEYS = ['autoAdvance', 'captions', 'highContrast', 'muted', 'reducedMotion', 'selfVoicing'] as const;
const VOLUME_KEYS = ['bgmVolume', 'masterVolume', 'sfxVolume', 'voiceVolume'] as const;
const NUMBER_RANGES = {
    backgroundOpacity: [0, 1],
    bgmVolume: [0, 1],
    masterVolume: [0, 1],
    sfxVolume: [0, 1],
    textOpacity: [0, 1],
    textSize: [14, 72],
    typewriterDelay: [0, 120],
    uiScale: [1, 2],
    voiceVolume: [0, 1],
} as const;

export function applyPlayerPreferences(
    engine: PlayerPreferenceEngine,
    value: PlayerPreferences,
    dialogue?: PlayerPreferenceDialogue,
): void {
    const preferences = normalizePlayerPreferences(value);
    engine.audio.setMasterVolume(preferences.masterVolume);
    for (const key of VOLUME_KEYS) {
        if (key !== 'masterVolume') engine.audio.setVolume(key === 'bgmVolume' ? 'bgm' : (key === 'sfxVolume' ? 'sfx' : 'voice'), preferences[key]);
    }
    engine.audio.setCharacterVoiceVolumes?.(preferences.characterVoiceVolumes ?? {});
    engine.audio.muted = preferences.muted;
    engine.theme.fontSize = preferences.textSize;
    const autoAdvance = preferences.autoAdvance ? AUTO_ADVANCE_DELAY : undefined;
    engine.setAutoAdvance(autoAdvance);
    dialogue?.setAutoAdvanceDelay(autoAdvance);
    dialogue?.setCaptionsEnabled(preferences.captions);
    dialogue?.setReducedMotion(preferences.reducedMotion);
    dialogue?.setSelfVoicingEnabled(preferences.selfVoicing);
    dialogue?.setTextSize?.(preferences.textSize);
    dialogue?.setTypewriterSpeed(preferences.typewriterDelay);
    const { backgroundOpacity, highContrast, reducedMotion, textOpacity, textSize, uiScale } = preferences;
    engine.setPresentationAccessibility?.({ backgroundOpacity, highContrast, reducedMotion, textOpacity, textSize, uiScale });
}

export function createDefaultPlayerPreferences(config: EngineConfig = {}): PlayerPreferences {
    const audio = config.audio;
    const accessibility = config.accessibility;
    const backgroundOpacity = boundedNumber(accessibility?.backgroundOpacity, Number.NaN, 0, 1);
    return {
        autoAdvance: false,
        ...(Number.isFinite(backgroundOpacity) ? { backgroundOpacity } : {}),
        bgmVolume: boundedNumber(audio?.bgmVolume, 1, 0, 1),
        captions: accessibility?.captions === true,
        highContrast: accessibility?.highContrast === true,
        masterVolume: boundedNumber(audio?.masterVolume, 1, 0, 1),
        muted: audio?.muted === true,
        reducedMotion: accessibility?.reducedMotion ?? (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true),
        selfVoicing: accessibility?.selfVoicing === true,
        sfxVolume: boundedNumber(audio?.sfxVolume, 1, 0, 1),
        skipMode: 'read',
        textOpacity: boundedNumber(accessibility?.textOpacity, 1, 0, 1),
        textSize: Math.round(boundedNumber(boundedNumber(config.theme?.fontSize, 24, 1, 200)
            * boundedNumber(accessibility?.textScale, 1, 0.75, 2), 24, ...NUMBER_RANGES.textSize)),
        typewriterDelay: Math.round(30 * boundedNumber(accessibility?.typewriterSpeedMultiplier, 1, 0, 4)),
        uiScale: boundedNumber(accessibility?.uiScale, 1, 1, 2),
        voiceVolume: boundedNumber(audio?.voiceVolume, 1, 0, 1),
    };
}

export function createPlayerPreferenceConfig(config: EngineConfig, value: PlayerPreferences): EngineConfig {
    const preferences = normalizePlayerPreferences(value);
    return {
        ...config,
        accessibility: {
            ...config.accessibility,
            backgroundOpacity: preferences.backgroundOpacity,
            captions: preferences.captions,
            highContrast: preferences.highContrast,
            reducedMotion: preferences.reducedMotion,
            selfVoicing: preferences.selfVoicing,
            textOpacity: preferences.textOpacity,
            textScale: 1,
            typewriterSpeedMultiplier: preferences.typewriterDelay / 30,
            uiScale: preferences.uiScale,
        },
        audio: {
            ...config.audio,
            bgmVolume: preferences.bgmVolume,
            masterVolume: preferences.masterVolume,
            muted: preferences.muted,
            sfxVolume: preferences.sfxVolume,
            voiceVolume: preferences.voiceVolume,
        },
        theme: { ...config.theme, fontSize: preferences.textSize },
    };
}

export function normalizeCharacterVoiceVolumes(value: unknown): Record<string, number> | undefined {
    const input = plainRecord(value);
    if (!input) return;
    const keys = Reflect.ownKeys(input);
    if (keys.length > MAX_CHARACTER_VOICE_ENTRIES) return;
    const entries: [string, number][] = [];
    for (const key of keys) {
        if (typeof key !== 'string' || key.length === 0 || key.length > MAX_CHARACTER_ID_LENGTH) return;
        const descriptor = Object.getOwnPropertyDescriptor(input, key);
        const volume: unknown = descriptor?.value;
        if (!descriptor?.enumerable || typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0 || volume > 1) return;
        entries.push([key, volume]);
    }
    const volumes = Object.fromEntries(entries);
    if (new TextEncoder().encode(JSON.stringify(volumes)).length > MAX_CHARACTER_VOICE_MAP_BYTES) return;
    return volumes;
}

export function normalizePlayerPreferences(
    value: unknown,
    defaults: PlayerPreferences = createDefaultPlayerPreferences(),
): PlayerPreferences {
    const input = plainRecord(value) ?? {};
    const preferences = { ...defaults };
    const locale = parseLocaleSelection(own(input, 'locale'));
    if (locale) preferences.locale = locale;
    const characterVoiceVolumes = normalizeCharacterVoiceVolumes(own(input, 'characterVoiceVolumes'));
    if (characterVoiceVolumes) preferences.characterVoiceVolumes = characterVoiceVolumes;
    const skipMode = own(input, 'skipMode');
    if (skipMode === 'read' || skipMode === 'all') preferences.skipMode = skipMode;
    for (const key of BOOLEAN_KEYS) {
        const enabled = own(input, key);
        if (typeof enabled === 'boolean') preferences[key] = enabled;
    }
    for (const key of Object.keys(NUMBER_RANGES) as (keyof typeof NUMBER_RANGES)[]) {
        const [min, max] = NUMBER_RANGES[key];
        const number = boundedNumber(own(input, key), defaults[key] ?? Number.NaN, min, max);
        if (!Number.isFinite(number)) continue;
        preferences[key] = key === 'textSize' || key === 'typewriterDelay' ? Math.round(number) : number;
    }
    return preferences;
}

export function readPlayerPreferences(
    storage: PlayerPreferenceStorage | undefined,
    defaults: PlayerPreferences,
): PlayerPreferenceResult {
    const fallback = normalizePlayerPreferences(defaults);
    if (!storage) return { preferences: fallback };
    try {
        const serialized = storage.getItem(PLAYER_PREFERENCES_KEY);
        if (serialized === undefined || serialized === null) return { preferences: fallback };
        if (serialized.length > MAX_STORED_PREFERENCE_LENGTH) return invalidPreferences(fallback);
        const input = plainRecord(JSON.parse(serialized) as unknown);
        if (!input || own(input, 'version') !== 1 || !validStoredPreferences(input)) return invalidPreferences(fallback);
        if (!Object.hasOwn(input, 'characterVoiceVolumes')) {
            if (serialized.length > MAX_PREFERENCE_LENGTH) return invalidPreferences(fallback);
            return { preferences: normalizePlayerPreferences(input, fallback) };
        }
        const { characterVoiceVolumes, ...settings } = input;
        if (serialized.length > MAX_PREFERENCE_LENGTH
            && JSON.stringify(settings).length > MAX_PREFERENCE_LENGTH) return invalidPreferences(fallback);
        const volumes = normalizeCharacterVoiceVolumes(characterVoiceVolumes);
        const preferences = normalizePlayerPreferences(settings, fallback);
        if (volumes) preferences.characterVoiceVolumes = volumes;
        else return { preferences, warning: 'Saved character voice settings were invalid.' };
        return { preferences };
    } catch {
        return invalidPreferences(fallback, 'Saved player settings could not be read. Default settings are in use.');
    }
}

export function resetPlayerPreferences(
    storage: PlayerPreferenceStorage | undefined,
    defaults: PlayerPreferences,
): PlayerPreferenceResult {
    const preferences = normalizePlayerPreferences(defaults);
    return { preferences, ...writePlayerPreferences(storage, preferences) };
}

export function writePlayerPreferences(
    storage: PlayerPreferenceStorage | undefined,
    preferences: PlayerPreferences,
): { warning?: string } {
    if (!storage) return {};
    try {
        const { characterVoiceVolumes, ...settings } = normalizePlayerPreferences(preferences);
        const stored = { ...settings, version: 1 };
        const serialized = JSON.stringify(stored);
        if (serialized.length > MAX_PREFERENCE_LENGTH
            || (own(preferences, 'characterVoiceVolumes') !== undefined && !characterVoiceVolumes)) {
            return { warning: 'Player settings could not be saved.' };
        }
        storage.setItem(PLAYER_PREFERENCES_KEY, characterVoiceVolumes ? JSON.stringify({ ...stored, characterVoiceVolumes }) : serialized);
        return {};
    } catch {
        return { warning: 'Player settings could not be saved.' };
    }
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function invalidPreferences(preferences: PlayerPreferences, warning = 'Saved player settings were invalid. Default settings are in use.'): PlayerPreferenceResult {
    return { preferences, warning };
}

function own(record: PlayerPreferences | Record<string, unknown>, key: string): unknown {
    return Object.getOwnPropertyDescriptor(record, key)?.value as unknown;
}

function plainRecord(value: unknown): Record<string, unknown> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return;
    return value as Record<string, unknown>;
}

function validStoredPreferences(input: Record<string, unknown>): boolean {
    const allowed = new Set<string>([...BOOLEAN_KEYS, ...Object.keys(NUMBER_RANGES), 'characterVoiceVolumes', 'locale', 'skipMode', 'version']);
    if (Object.keys(input).some(key => !allowed.has(key))) return false;
    const locale = own(input, 'locale');
    if (locale !== undefined && !parseLocaleSelection(locale)) return false;
    const skipMode = own(input, 'skipMode');
    if (skipMode !== undefined && skipMode !== 'read' && skipMode !== 'all') return false;
    for (const key of BOOLEAN_KEYS) {
        const enabled = own(input, key);
        if (enabled !== undefined && typeof enabled !== 'boolean') return false;
    }
    for (const key of Object.keys(NUMBER_RANGES) as (keyof typeof NUMBER_RANGES)[]) {
        const value = own(input, key);
        if (value === undefined) continue;
        const [min, max] = NUMBER_RANGES[key];
        if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return false;
        if ((key === 'textSize' || key === 'typewriterDelay') && !Number.isInteger(value)) return false;
    }
    return true;
}
