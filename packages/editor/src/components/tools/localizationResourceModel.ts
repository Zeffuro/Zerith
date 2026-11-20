import type { DialogueVoiceReference, LocaleResourceProfile } from '@zeffuro/zerith-core';

import type { LocalizationSourceEntry } from './localizationSourceCatalog';

import { localizationEntryKey, ownLocalizationValue, parseLocalizationEntryKey } from '../../services/localizationRecords';
import { AUDIO_EXT, getExtension } from '../../utils/assetTypes';

export function buildLocalizedVoice(previous: DialogueVoiceReference | undefined, { advance, cue, recording, volume }: {
    advance: '' | 'continue' | 'stop'; cue: string; recording: string; volume: string;
}): DialogueVoiceReference {
    const path = recording.trim();
    if (!path) throw new Error('Enter a voice recording path.');
    const picker = splitVoiceOption(path);
    const assetUrl = picker?.assetUrl ?? path;
    const cueName = picker?.cue || cue.trim();
    if (cueName && isVoiceRecordingPath(assetUrl)) throw new Error('Use an audiosheet path for a cue. Clear the cue for a standalone recording.');
    if (!cueName && /\.sheet\.json(?:[?#].*)?$/iu.test(assetUrl)) throw new Error('Select or enter an audiosheet cue.');
    const gain = volume.trim() ? Number(volume) : undefined;
    if (gain !== undefined && (!Number.isFinite(gain) || gain < 0)) throw new Error('Voice volume must be a non-negative number.');
    if (typeof previous !== 'object' && !advance && !cueName && gain === undefined) return assetUrl;
    const next = { ...(typeof previous === 'object' ? previous : {}), assetUrl };
    delete next.cue;
    delete next.onAdvance;
    delete next.volume;
    return { ...next, ...(cueName ? { cue: cueName } : {}), ...(advance ? { onAdvance: advance } : {}), ...(gain === undefined ? {} : { volume: gain }) };
}

export function isVoiceRecordingPath(value: string): boolean {
    return AUDIO_EXT.has(getExtension(value.trim().split(/[?#]/u, 1)[0]));
}

export function isVoiceSource(entry: LocalizationSourceEntry): boolean {
    return entry.variants.length === 1 && entry.variants[0].kind === 'dialogue';
}

export function localizedVoice(profile: LocaleResourceProfile | undefined, key: string): DialogueVoiceReference | undefined {
    const [namespace, lineId] = parseLocalizationEntryKey(key);
    return ownLocalizationValue(ownLocalizationValue(profile?.voices, namespace), lineId);
}

export function setLocalizedVoice(profile: LocaleResourceProfile | undefined, key: string, voice?: DialogueVoiceReference): LocaleResourceProfile {
    const [namespace, lineId] = parseLocalizationEntryKey(key);
    const voices = { ...profile?.voices };
    const lines = { ...ownLocalizationValue(voices, namespace), ...(voice === undefined ? {} : { [lineId]: voice }) };
    if (voice === undefined) delete lines[lineId];
    const next = { ...profile, voices: { ...voices, [namespace]: lines } };
    if (Object.keys(lines).length === 0) delete next.voices[namespace];
    return next;
}

export function splitVoiceOption(value: string): { assetUrl: string; cue: string } | undefined {
    const match = /^(.+\.sheet\.json):(.+)$/iu.exec(value.trim());
    if (match?.[2].trim()) return { assetUrl: match[1], cue: match[2].trim() };
}

export function voiceSourceKey(entry: LocalizationSourceEntry): string {
    return localizationEntryKey(entry.namespace, entry.lineId);
}
