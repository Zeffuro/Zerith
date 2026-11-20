import type { RuntimeLocalization } from '@zeffuro/zerith-core';

import type { PlayerDisplayControls } from './desktopDisplayControls';
import type { PlayerPreferences } from './playerPreferences';

import { buildPlayerLocaleSetting } from './playerLocalization';
import { normalizeCharacterVoiceVolumes } from './playerPreferences';
import { button, element } from './playerShellDom';

export function buildPlayerSettings(
    root: HTMLElement,
    preferences: PlayerPreferences,
    change: (next: PlayerPreferences) => void,
    reset: () => void,
    display: PlayerDisplayControls,
    startSkipping?: () => void,
    localization?: RuntimeLocalization,
    characters?: Readonly<Record<string, string>>,
    authoredBackgroundOpacity = 0.9,
): () => void {
    const groups = element('div', 'zerith-shell-settings');
    const audio = group(groups, 'Audio');
    range(audio, 'Master volume', 'masterVolume', preferences, 0, 1, 0.05, change, true);
    range(audio, 'Music', 'bgmVolume', preferences, 0, 1, 0.05, change, true);
    range(audio, 'Sound effects', 'sfxVolume', preferences, 0, 1, 0.05, change, true);
    range(audio, 'Voice', 'voiceVolume', preferences, 0, 1, 0.05, change, true);
    toggle(audio, 'Mute audio', 'muted', preferences, change);
    if (characters) buildCharacterVoiceSettings(audio, characters, preferences, change);
    const text = group(groups, 'Text');
    if (localization && localization.availableLocales.length > 0) buildPlayerLocaleSetting(text, preferences, localization, () => change({ ...preferences }));
    range(text, 'Text size', 'textSize', preferences, 14, 72, 1, change);
    range(text, 'Text delay', 'typewriterDelay', preferences, 0, 120, 5, change, false, ' ms');
    toggle(text, 'Auto-Advance', 'autoAdvance', preferences, change);
    text.append(element('p', 'zerith-shell-note', 'Auto-Advance waits briefly after each line. Set text delay to 0 for instant text.'));
    const skip = element('select');
    skip.setAttribute('aria-label', 'Skip mode');
    for (const [value, label] of [['read', 'Read text only'], ['all', 'All text']]) {
        const option = element('option', undefined, label);
        option.value = value;
        skip.append(option);
    }
    skip.value = preferences.skipMode;
    skip.addEventListener('change', () => { preferences.skipMode = skip.value === 'all' ? 'all' : 'read'; change({ ...preferences }); });
    const skipLabel = element('label', 'zerith-shell-setting');
    skipLabel.append(element('span', undefined, 'Skip mode'), skip);
    text.append(skipLabel, element('p', 'zerith-shell-note', 'Hold Control to skip. Read-only skipping stops at unread text and choices.'));
    if (startSkipping) text.append(button('Start skipping', startSkipping));
    const accessibility = group(groups, 'Accessibility');
    range(accessibility, 'UI scale', 'uiScale', preferences, 1, 2, 0.05, change, true);
    const inheritedOpacity = (highContrast: boolean) => highContrast ? 1 : authoredBackgroundOpacity;
    const updateBackground = range(accessibility, 'Text background opacity', 'backgroundOpacity', preferences, 0, 1, 0.01, change, true, '', inheritedOpacity(preferences.highContrast));
    toggle(accessibility, 'High contrast', 'highContrast', preferences, next => {
        if (next.backgroundOpacity === undefined) updateBackground(inheritedOpacity(next.highContrast));
        change(next);
    });
    range(accessibility, 'Text opacity', 'textOpacity', preferences, 0, 1, 0.01, change, true);
    toggle(accessibility, 'Dialogue announcements', 'captions', preferences, change);
    toggle(accessibility, 'Self-voicing', 'selfVoicing', preferences, change);
    toggle(accessibility, 'Reduced motion', 'reducedMotion', preferences, change);
    accessibility.append(element('p', 'zerith-shell-note', 'Dialogue announcements send dialogue and authored visual descriptions to your screen reader. Self-voicing reads both aloud.'));
    const modes = group(groups, 'Display');
    const setFullscreen = (fullscreen: boolean) => {
        const state = display.getState();
        if (state.available && !state.pending) void display.setFullscreen(fullscreen);
    };
    const fullscreen = button('Fullscreen', () => setFullscreen(true));
    const windowed = button('Windowed', () => setFullscreen(false));
    const status = element('p', 'zerith-shell-note');
    status.setAttribute('role', 'status');
    modes.append(fullscreen, windowed, status, element('p', 'zerith-shell-note', 'F11 or Alt+Enter switches display mode.'));
    const update = () => {
        const state = display.getState();
        for (const control of [fullscreen, windowed]) {
            control.disabled = !state.available;
            control.setAttribute('aria-disabled', String(state.pending || !state.available));
        }
        fullscreen.setAttribute('aria-pressed', String(state.fullscreen));
        windowed.setAttribute('aria-pressed', String(!state.fullscreen));
        status.textContent = state.status || (state.available ? (state.fullscreen ? 'Fullscreen' : 'Windowed') : 'Fullscreen is unavailable in this browser.');
    };
    update();
    const unsubscribe = display.subscribe(update);
    const resetSettings = button('Reset settings', reset);
    resetSettings.dataset.focusKey = 'reset-settings';
    root.append(groups, resetSettings);
    return unsubscribe;
}

function appendRange(
    root: HTMLElement, label: string, initial: number, min: number, max: number, step: number,
    format: (value: number) => string, setValue: (value: number) => number,
    accessibleLabel = label,
): (value: number) => void {
    const row = element('label', 'zerith-shell-setting');
    const input = element('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initial);
    input.setAttribute('aria-label', accessibleLabel);
    const output = element('output');
    const update = () => {
        const formatted = format(Number(input.value));
        output.textContent = formatted;
        input.setAttribute('aria-valuetext', formatted);
    };
    update();
    input.addEventListener('input', () => {
        const value = Number(input.value);
        const accepted = setValue(value);
        if (accepted !== value) input.value = String(accepted);
        update();
    });
    row.append(element('span', undefined, label), output, input);
    root.append(row);
    return value => { input.value = String(value); update(); };
}

function buildCharacterVoiceSettings(
    audio: HTMLElement,
    characters: Readonly<Record<string, string>>,
    preferences: PlayerPreferences,
    change: (next: PlayerPreferences) => void,
): void {
    const entries = Object.entries(characters);
    if (entries.length === 0) return;
    const counts = new Map<string, number>();
    for (const [, name] of entries) counts.set(name, (counts.get(name) ?? 0) + 1);
    const status = element('p', 'zerith-shell-note');
    status.setAttribute('role', 'status');
    status.hidden = true;
    audio.append(element('h4', undefined, 'Character voices'));
    for (const [id, name] of entries) {
        const current = () => {
            const volumes = preferences.characterVoiceVolumes;
            return volumes && Object.hasOwn(volumes, id) ? volumes[id] : 1;
        };
        const label = (counts.get(name) ?? 0) > 1 ? `${name} (${id})` : name;
        appendRange(audio, label, current(), 0, 1, 0.01, formatPercent, value => {
            const next = { ...preferences.characterVoiceVolumes, [id]: value };
            if (value === 1) delete next[id];
            const volumes = normalizeCharacterVoiceVolumes(next);
            status.hidden = !!volumes;
            status.textContent = volumes ? '' : 'This character volume could not be set. The character voice settings limit was reached.';
            if (!volumes) return current();
            preferences.characterVoiceVolumes = volumes;
            change({ ...preferences });
            return value;
        }, `${label} voice volume`);
    }
    audio.append(status);
}

function formatPercent(value: number): string {
    return `${Math.round(value * 100)}%`;
}

function group(root: HTMLElement, title: string): HTMLElement {
    const section = element('section', 'zerith-shell-setting-group');
    section.append(element('h3', undefined, title));
    root.append(section);
    return section;
}

function range(
    root: HTMLElement, label: string,
    key: 'backgroundOpacity' | 'bgmVolume' | 'masterVolume' | 'sfxVolume' | 'textOpacity' | 'textSize' | 'typewriterDelay' | 'uiScale' | 'voiceVolume',
    preferences: PlayerPreferences, min: number, max: number, step: number,
    change: (next: PlayerPreferences) => void, percentage = false, suffix = '', fallback = min,
): (value: number) => void {
    const format = percentage ? formatPercent : (value: number) => `${value}${suffix}`;
    return appendRange(root, label, preferences[key] ?? fallback, min, max, step, format, value => {
        preferences[key] = value;
        change({ ...preferences });
        return value;
    });
}

function toggle(
    root: HTMLElement, label: string,
    key: 'autoAdvance' | 'captions' | 'highContrast' | 'muted' | 'reducedMotion' | 'selfVoicing',
    preferences: PlayerPreferences, change: (next: PlayerPreferences) => void,
): void {
    const row = element('label', 'zerith-shell-setting zerith-shell-toggle');
    const input = element('input');
    input.type = 'checkbox';
    input.checked = preferences[key];
    input.addEventListener('change', () => { preferences[key] = input.checked; change({ ...preferences }); });
    row.append(element('span', undefined, label), input);
    root.append(row);
}
