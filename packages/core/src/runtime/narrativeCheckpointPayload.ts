import type { EvidenceItem } from '../managers/EvidenceManager';
import type { HistoryEntry } from '../managers/HistoryManager';
import type { Serializable, SystemState } from '../types';
import type { BoundedJsonLimits } from '../utils/boundedJsonData';

import { normalizeHistoryReadState } from '../managers/historyReadState';
import { normalizeHistoryVoice } from '../managers/historyVoice';
import { cloneBoundedJsonData } from '../utils/boundedJsonData';

export type NarrativeCheckpointPayload = {
    history: HistoryEntry[];
    items: EvidenceItem[];
    state: Record<string, Serializable>;
    system: SystemState;
    version: 1;
};

export function snapshotNarrativePayload(input: unknown, limits: BoundedJsonLimits = {}, maxHistoryEntries = 200): NarrativeCheckpointPayload {
    if (!Number.isSafeInteger(maxHistoryEntries) || maxHistoryEntries < 0 || maxHistoryEntries > 500_000) throw new TypeError('Invalid narrative history limit.');
    const copy = cloneBoundedJsonData(input, { ...limits, omitUndefined: true });
    if (!record(copy) || !required(copy, ['history', 'items', 'state', 'system', 'version']) || copy.version !== 1 || Object.keys(copy).some(key => !['history', 'items', 'state', 'system', 'version'].includes(key))
        || !record(copy.state) || !record(copy.system) || !Array.isArray(copy.items) || !Array.isArray(copy.history) || copy.history.length > maxHistoryEntries) throw new TypeError('Narrative checkpoint shape is invalid.');
    const ids = new Set<string>();
    for (const item of copy.items) {
        if (!record(item) || !required(item, ['id', 'name', 'description', 'type']) || !string(item.id) || !item.id || !string(item.name) || !string(item.description)
            || typeof item.type !== 'string' || !['evidence', 'profile'].includes(item.type) || !optional(item, ['imageUrl'], string) || ids.has(item.id)) throw new TypeError('Narrative checkpoint inventory is invalid.');
        ids.add(item.id);
    }
    for (const entry of copy.history) {
        if (!record(entry) || !required(entry, ['speaker', 'text', 'timestamp']) || !string(entry.speaker) || !string(entry.text) || typeof entry.timestamp !== 'number') throw new TypeError('Narrative checkpoint history is invalid.');
        const readState = own(entry, 'readState');
        if (readState !== undefined && !normalizeHistoryReadState(readState)) throw new TypeError('Narrative checkpoint read identity is invalid.');
        if (Object.hasOwn(entry, 'voice') && !normalizeHistoryVoice(own(entry, 'voice'))) delete entry.voice;
    }
    validateSystem(copy.system);
    Object.defineProperty(copy.system, 'items', { configurable: true, enumerable: true, value: [...ids], writable: true });
    Object.defineProperty(copy.system, 'history', { configurable: true, enumerable: true, value: copy.history, writable: true });
    return copy as unknown as NarrativeCheckpointPayload;
}

function optional(record: Record<string, Serializable>, keys: string[], valid: (value: Serializable) => boolean): boolean {
    return keys.every(key => !Object.hasOwn(record, key) || valid(own(record, key)!));
}

function own(record: Record<string, Serializable>, key: string): Serializable | undefined {
    return Object.getOwnPropertyDescriptor(record, key)?.value as Serializable | undefined;
}

function record(value: unknown): value is Record<string, Serializable> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function required(record: Record<string, Serializable>, keys: string[]): boolean {
    return keys.every(key => Object.hasOwn(record, key));
}

function string(value: unknown): value is string { return typeof value === 'string'; }

function validateSystem(system: Record<string, Serializable>): void {
    if (!required(system, ['items', 'sprites', 'weather']) || !Array.isArray(system.items) || !system.items.every(value => typeof value === 'string') || !record(system.sprites) || !record(system.weather)
        || !optional(system, ['background', 'bgm'], string)) throw new TypeError('Narrative checkpoint system state is invalid.');
    if (!optional(system, ['fadeAlpha'], value => typeof value === 'number' && value >= 0 && value <= 1)) throw new TypeError('Narrative checkpoint fade state is invalid.');
    const dialogue = own(system, 'dialogue');
    if (dialogue !== undefined && (!record(dialogue) || !required(dialogue, ['speaker', 'text']) || !string(dialogue.speaker) || !string(dialogue.text)
        || !optional(dialogue, ['portraitUrl'], string) || !optional(dialogue, ['portraitSide'], value => value === 'left' || value === 'right'))) throw new TypeError('Narrative checkpoint dialogue is invalid.');
    for (const sprite of Object.values(system.sprites)) {
        if (!record(sprite) || !optional(sprite, ['assetUrl', 'pose', 'animation'], string)
            || !optional(sprite, ['alpha', 'anchorX', 'anchorY', 'heightRatio', 'scaleX', 'scaleY', 'widthRatio', 'x', 'xRatio', 'y', 'yRatio', 'zIndex'], value => typeof value === 'number')
            || !optional(sprite, ['flip'], value => typeof value === 'boolean') || !optional(sprite, ['fit'], value => typeof value === 'string' && ['contain', 'cover', 'stretch'].includes(value))) throw new TypeError('Narrative checkpoint sprite state is invalid.');
        if (!optional(sprite, ['animationFrame'], value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) throw new TypeError('Narrative checkpoint sprite frame is invalid.');
    }
    for (const [id, effect] of Object.entries(system.weather)) {
        if (!record(effect) || !required(effect, ['id', 'preset']) || !string(effect.id) || !effect.id || id !== effect.id || typeof effect.preset !== 'string' || !['ash', 'ashfall', 'blizzard', 'drizzle', 'embers', 'heavy_rain', 'rain', 'snow', 'snowfall', 'storm'].includes(effect.preset)
            || !optional(effect, ['layer'], string) || !optional(effect, ['alpha', 'angle', 'color', 'density', 'size', 'speed', 'wind'], value => typeof value === 'number')) throw new TypeError('Narrative checkpoint weather state is invalid.');
    }
}
