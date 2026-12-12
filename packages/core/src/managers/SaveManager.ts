import type { Engine } from '../Engine';
import type { SpriteState } from '../handlers/SpriteHandler';
import type { WeatherEffectState } from '../handlers/WeatherHandler';
import type { ISaveManager } from '../interfaces/managers';
import type { IStorageProvider } from '../interfaces/providers';
import type { PortableRollbackSuffix } from '../runtime/portableRollbackSuffix';
import type { RenderedChoice } from '../runtime/reproducerRender';
import type { NarrativeSaveState } from '../runtime/saveNarrativeState';
import type { ContentSchemaVersion } from '../schemas/contentVersionSchemas';
import type { Serializable, SystemState } from '../types';
import type { FlowContinuation } from './flowContinuation';
import type { HistoryEntry } from './HistoryManager';

import { sameContinuationJson } from '../runtime/continuationContent';
import { markDiscardedRollbackHistory } from '../runtime/discardedRollbackHistory';
import { hasActiveEngineRestore } from '../runtime/engineRestoreOperation';
import { captureNativeRestoreIdentity } from '../runtime/engineRestoreOwnership';
import { jointRestoreParticipants } from '../runtime/jointRestoreRegistry';
import { nativeCheckpointBindings } from '../runtime/nativeCheckpointBindings';
import { readNativeChoicePresentation } from '../runtime/nativeShownChoice';
import { decodeStoredSaveSlot } from '../runtime/portableRollbackSuffix';
import { assertReproducerContinuation, parseReproducerSave } from '../runtime/reproducerValidation';
import { captureSaveNarrative, captureSavePrimary, exportSaveRollback, isSaveNarrativeSource, parseNarrativeSaveState, registerSaveNarrativeConsumer } from '../runtime/saveNarrativeState';
import { CURRENT_SAVE_SCHEMA_VERSION } from '../runtime/saveSchemaVersion';
import { SchemaRegistry } from '../schemas';
import { CURRENT_CONTENT_SCHEMA_VERSION, LEGACY_CONTENT_SCHEMA_VERSION } from '../schemas/contentVersionSchemas';
import { createDefaultSystemState } from '../types';
import { deepClone } from '../utils/deepClone';
import { isCursor, parseFlowContinuation } from './flowContinuation';
import { normalizeHistoryEntry } from './HistoryManager';
import { buildSavePreviewMeta, buildSaveThumbnailMeta } from './savePresentationMeta';
import { type SaveResult, writeSaveStorage } from './saveStorage';

export { CURRENT_SAVE_SCHEMA_VERSION } from '../runtime/saveSchemaVersion';
export { buildSavePreviewMeta, buildSaveThumbnailMeta, isSaveThumbnailDataUrl } from './savePresentationMeta';
export type { SaveResult } from './saveStorage';
export const LEGACY_SAVE_SCHEMA_VERSION = 0 as const;

export interface SaveContext {
    captureThumbnailDataUrl?: () => string | undefined;
    getContentSchemaVersion?: () => ContentSchemaVersion;
    getCurrentChapterName?: () => string | undefined;
    getCurrentSceneName(): string;
    getFlowContinuation?: () => FlowContinuation;
    getHistorySnapshot?: () => readonly HistoryEntry[];
    getLastSavePoint(): number;
    getStateSnapshot(): Record<string, Serializable>;
    getSystemSnapshot(): SystemState;
    logInfo(message: string): void;
    logWarn(message: string): void;
    serializeItems(): string[];
}

export interface SaveMeta {
    bookmarkId?: string;
    chapter?: string;
    contentSchemaVersion?: ContentSchemaVersion;
    kind?: SaveSlotKind;
    label?: string;
    previewSpeaker?: string;
    previewText?: string;
    savedAt: number;
    saveSchemaVersion?: SaveSchemaVersion;
    sceneName: string;
    slot: number;
    thumbnailDataUrl?: string;
}

export interface SaveOptions {
    bookmarkId?: string;
    chapter?: string;
    kind?: SaveSlotKind;
    label?: string;
}

export type SaveSchemaVersion = 1 | 2 | typeof CURRENT_SAVE_SCHEMA_VERSION | typeof LEGACY_SAVE_SCHEMA_VERSION;
export type SaveSlotKind = 'bookmark' | 'chapter' | 'manual';

export interface SaveState {
    contentSchemaVersion?: ContentSchemaVersion;
    continuation?: FlowContinuation;
    index: number;
    meta: SaveMeta;
    narrative?: NarrativeSaveState;
    rollback?: PortableRollbackSuffix;
    saveSchemaVersion?: SaveSchemaVersion;
    sceneName: string;
    state: Record<string, Serializable>;
    system: SystemState;
}

const reproducerSaveVersions = new WeakMap<object, () => ContentSchemaVersion | undefined>();

export function captureNativeReproducerSave(engine: Engine, owns: () => boolean): { renderedChoice?: RenderedChoice } & SaveState {
    return capturePreviewSave(engine, owns);
}

export function capturePreviewHandoffSave(engine: Engine, owns: () => boolean): { renderedChoice?: RenderedChoice; rollback: PortableRollbackSuffix } & SaveState {
    const save = capturePreviewSave(engine, owns, true);
    if (!save.rollback) throw new Error('The complete preview rollback history is unavailable.');
    return { ...save, rollback: save.rollback };
}

function capturePreviewSave(engine: Engine, owns: () => boolean, handoff = false): { renderedChoice?: RenderedChoice } & SaveState {
    const identity = captureNativeRestoreIdentity(engine);
    if (!identity || hasActiveEngineRestore(engine) || !nativeCheckpointBindings(engine)) throw new Error('A settled native Preview is required.');
    const model = jointRestoreParticipants(engine.scenes, engine.flow);
    const catalog = model.scene.catalog();
    const presentation = model.flow.reproducerPresentation();
    const revision = SchemaRegistry.revision;
    const saves = engine.saves, version = reproducerSaveVersions.get(saves);
    if (!version || !isSaveNarrativeSource(saves, engine) || !catalog || !presentation || model.scene.isLoading()) throw new Error('Wait for an owned dialogue or shown choice before capturing a preview snapshot.');
    const check = (primary: () => boolean) => {
        const current = () => identity() && reproducerSaveVersions.get(saves) === version && !hasActiveEngineRestore(engine) && SchemaRegistry.revision === revision
            && primary() && !model.scene.isLoading() && presentation.current();
        if (!current() || owns() !== true || !current()) throw new Error('Preview snapshot ownership changed during capture.');
    };
    const primary = captureSavePrimary(engine, check);
    const { continuation, current, index, narrative, payload, sceneName } = primary;
    const provenance = continuation.provenance?.replay;
    if (!isCursor(index) || !continuation.replay || continuation.replay.kind !== presentation.kind || provenance?.origin.kind !== 'authored'
        || sceneName !== presentation.context.executionScene || !sameContinuationJson(provenance, presentation.context.provenance, { spent: 0 })
        || !sameContinuationJson(continuation.replay.command, presentation.command, { spent: 0 })) throw new Error('Exact authored replay provenance is unavailable.');
    check(current);
    const contentSchemaVersion = version();
    if (contentSchemaVersion !== LEGACY_CONTENT_SCHEMA_VERSION && contentSchemaVersion !== CURRENT_CONTENT_SCHEMA_VERSION) throw new Error('The native save content version is unavailable.');
    const history = handoff ? payload.history : payload.history.map(({ speaker, text, timestamp }) => ({ speaker, text, timestamp }));
    const shown = presentation.kind === 'choice' ? readNativeChoicePresentation(engine.flow, presentation.context) : undefined;
    const renderedChoice = shown && { labels: shown.options.map(option => option.label), selected: shown.selected };
    const save = parseReproducerSave({
        contentSchemaVersion, continuation, index, meta: { contentSchemaVersion, savedAt: 0, saveSchemaVersion: CURRENT_SAVE_SCHEMA_VERSION, sceneName, slot: 0 },
        narrative, saveSchemaVersion: CURRENT_SAVE_SCHEMA_VERSION, sceneName, state: payload.state, system: withOptionalHistory(payload.system, history),
        ...(renderedChoice && { renderedChoice }),
    }, handoff);
    check(current);
    assertReproducerContinuation(save.continuation, sceneName, unit => catalog.read(unit));
    check(current);
    if (!handoff) return save;
    const rollback = exportSaveRollback(engine, primary, () => { check(current); return true; }, true);
    check(current);
    if (shown) {
        const currentChoice = readNativeChoicePresentation(engine.flow, presentation.context);
        if (shown.options !== currentChoice?.options || shown.selected !== currentChoice.selected) throw new Error('The shown preview choice changed during capture.');
    }
    return { ...save, rollback };
}

const SAVE_HISTORY_MAX_ENTRIES = 200;

const LEGACY_SYSTEM_KEYS = new Set([
    '__sys_background',
    '__sys_bg',
    '__sys_bgm',
    '__sys_dialogue',
    '__sys_items',
    '__sys_sprites',
]);

const WEATHER_PRESET_VALUES: ReadonlySet<unknown> = new Set([
    'ash',
    'ashfall',
    'blizzard',
    'drizzle',
    'embers',
    'heavy_rain',
    'rain',
    'snow',
    'snowfall',
    'storm',
]);

export class SaveManager implements ISaveManager {
    private readonly context: SaveContext;
    private destroyed = false;
    private readonly prefix: string;
    private readonly storage: IStorageProvider;

    constructor(context: SaveContext, storage: IStorageProvider, prefix: string = 'zerith_save') {
        this.context = context;
        this.storage = storage;
        this.prefix = prefix;
        if (new.target === SaveManager) {
            registerSaveNarrativeConsumer(this);
            reproducerSaveVersions.set(this, () => this.destroyed ? undefined : this.context.getContentSchemaVersion?.() ?? LEGACY_CONTENT_SCHEMA_VERSION);
        }
    }

    public deleteSlot(slot: number) {
        if (this.destroyed) return;
        this.storage.removeItem(`${this.prefix}_${slot}`);
        this.context.logInfo(`Save slot ${slot} deleted`);
    }

    public destroy(): void {
        this.destroyed = true;
        reproducerSaveVersions.delete(this);
    }

    public getMeta(slot: number): SaveMeta | undefined {
        if (this.destroyed) return undefined;
        const saveString = this.storage.getItem(`${this.prefix}_${slot}`);
        if (!saveString) return undefined;

        return this.parseSaveState(saveString, true);
    }

    public hasSlot(slot: number): boolean {
        if (this.destroyed) return false;
        return this.storage.getItem(`${this.prefix}_${slot}`) !== undefined;
    }

    public listSlots(maxSlots: number = 10): (SaveMeta | undefined)[] {
        if (this.destroyed) return [];
        const slots: (SaveMeta | undefined)[] = [];
        for (let index = 1; index <= maxSlots; index++) {
            slots.push(this.getMeta(index));
        }
        return slots;
    }

    public load(slot: number = 1): Promise<SaveState | undefined> {
        if (this.destroyed) return Promise.resolve<SaveState | undefined>(void 0);
        const saveString = this.storage.getItem(`${this.prefix}_${slot}`);
        if (!saveString) {
            this.context.logWarn(`No save found in slot ${slot}`);
            return Promise.resolve<SaveState | undefined>(void 0);
        }

        const saveData = this.parseSaveState(saveString);
        if (!saveData) {
            this.context.logWarn(`Save data in slot ${slot} is invalid`);
            return Promise.resolve<SaveState | undefined>(void 0);
        }
        this.context.logInfo(`Loading save from slot ${slot}...`);
        return Promise.resolve(saveData);
    }

    public loadGlobalState(): Record<string, Serializable> {
        if (this.destroyed) return {};
        const stateJson = this.storage.getItem(`${this.prefix}_global`);
        if (!stateJson) {
            return {};
        }

        try {
            const parsed: unknown = JSON.parse(stateJson);
            return this.isSerializableRecord(parsed) ? parsed : {};
        } catch {
            return {};
        }
    }

    public save(slot: number = 1, labelOrOptions?: SaveOptions | string): SaveResult | undefined {
        if (this.destroyed) return;
        const native = captureSaveNarrative(this);
        const index = native?.index ?? this.context.getLastSavePoint();
        if (!isCursor(index)) throw new Error('Cannot save an invalid scene cursor.');
        const requestedContinuation = native?.continuation ?? this.context.getFlowContinuation?.();
        const continuation = requestedContinuation === undefined ? undefined : parseFlowContinuation(requestedContinuation, reason => this.context.logWarn(reason));
        if (requestedContinuation !== undefined && !continuation) throw new Error('Cannot save an invalid continuation.');
        const options = normalizeSaveOptions(labelOrOptions);
        const currentSceneName = native?.sceneName ?? this.context.getCurrentSceneName();
        const contentSchemaVersion = this.context.getContentSchemaVersion?.() ?? LEGACY_CONTENT_SCHEMA_VERSION;
        const systemSnapshot = native?.payload.system ?? deepClone(this.context.getSystemSnapshot());
        const historySnapshot = native?.payload.history ?? normalizeSaveHistoryEntries(
            this.context.getHistorySnapshot?.() ?? systemSnapshot.history
        );
        const bookmarkId = normalizeSaveMetaString(options.bookmarkId);
        const chapter = normalizeSaveMetaString(options.chapter)
            ?? normalizeSaveMetaString(this.context.getCurrentChapterName?.());
        const label = normalizeSaveMetaString(options.label);
        const meta: SaveMeta = {
            ...(bookmarkId ? { bookmarkId } : {}),
            ...(chapter ? { chapter } : {}),
            contentSchemaVersion,
            kind: options.kind ?? (bookmarkId ? 'bookmark' : 'manual'),
            ...(label ? { label } : {}),
            ...buildSavePreviewMeta(systemSnapshot.dialogue),
            ...buildSaveThumbnailMeta(this.captureThumbnailDataUrl()),
            savedAt: Date.now(),
            saveSchemaVersion: CURRENT_SAVE_SCHEMA_VERSION,
            sceneName: currentSceneName,
            slot
        };

        const saveData: SaveState = {
            ...(native?.rollback ? { rollback: native.rollback } : {}),
            ...(native ? { narrative: native.narrative } : {}),
            ...(continuation === undefined ? {} : { continuation: deepClone(continuation) }),
            contentSchemaVersion,
            index,
            meta,
            saveSchemaVersion: CURRENT_SAVE_SCHEMA_VERSION,
            sceneName: currentSceneName,
            state: native?.payload.state ?? deepClone(this.context.getStateSnapshot()),
            system: withOptionalHistory({
                ...systemSnapshot,
                items: native?.payload.system.items ?? this.context.serializeItems(),
            }, historySnapshot),
        };

        const result = writeSaveStorage(this.storage, `${this.prefix}_${slot}`, saveData, () => {
            if (continuation && !parseFlowContinuation(continuation, reason => this.context.logWarn(reason))) throw new Error('Cannot save a continuation rejected by fresh validation.');
            if (this.destroyed || (native && !native.current())) throw new Error('Narrative save ownership changed before writing.');
        });
        if (result.historyOmitted) {
            try { this.context.logWarn('Earlier moments omitted because save storage is full.'); }
            catch { /* A completed primary save survives optional diagnostics. */ }
        }
        this.context.logInfo(`Game saved to slot ${slot}`);
        return result;
    }

    public saveGlobalState(state: Record<string, Serializable>): void {
        if (this.destroyed) return;
        this.storage.setItem(`${this.prefix}_global`, JSON.stringify(state));
    }

    private captureThumbnailDataUrl(): string | undefined {
        const capture = this.context.captureThumbnailDataUrl;
        if (!capture) return undefined;

        try {
            return capture();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.context.logWarn(`Save thumbnail capture failed: ${message}`);
            return undefined;
        }
    }

    private isContentSchemaVersion(value: unknown): value is ContentSchemaVersion {
        return value === LEGACY_CONTENT_SCHEMA_VERSION || value === CURRENT_CONTENT_SCHEMA_VERSION;
    }

    private isRecord(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
    }

    private isSaveMeta(value: unknown): value is SaveMeta {
        if (!this.isRecord(value)) return false;
        const bookmarkIdOk = value.bookmarkId === undefined || typeof value.bookmarkId === 'string';
        const chapterOk = value.chapter === undefined || typeof value.chapter === 'string';
        const labelOk = value.label === undefined || typeof value.label === 'string';
        const kindOk = value.kind === undefined || this.isSaveSlotKind(value.kind);
        const previewSpeakerOk = value.previewSpeaker === undefined || typeof value.previewSpeaker === 'string';
        const previewTextOk = value.previewText === undefined || typeof value.previewText === 'string';
        const thumbnailOk = value.thumbnailDataUrl === undefined || typeof value.thumbnailDataUrl === 'string';
        const contentSchemaVersionOk = value.contentSchemaVersion === undefined
            || this.isContentSchemaVersion(value.contentSchemaVersion);
        const saveSchemaVersionOk = value.saveSchemaVersion === undefined
            || this.isSaveSchemaVersion(value.saveSchemaVersion);
        return bookmarkIdOk
            && chapterOk
            && kindOk
            && labelOk
            && previewSpeakerOk
            && previewTextOk
            && thumbnailOk
            && contentSchemaVersionOk
            && saveSchemaVersionOk
            && typeof value.savedAt === 'number'
            && typeof value.sceneName === 'string'
            && typeof value.slot === 'number';
    }

    private isSaveSchemaVersion(value: unknown): value is SaveSchemaVersion {
        return typeof value === 'number' && [1, 2, CURRENT_SAVE_SCHEMA_VERSION, LEGACY_SAVE_SCHEMA_VERSION].includes(value);
    }

    private isSaveSlotKind(value: unknown): value is SaveSlotKind {
        return typeof value === 'string' && ['bookmark', 'chapter', 'manual'].includes(value);
    }

    private isSerializable(value: unknown): value is Serializable {
        if (value === null) return true;
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
            return true;
        }
        if (Array.isArray(value)) {
            return value.every((item) => this.isSerializable(item));
        }
        if (this.isRecord(value)) {
            return Object.values(value).every((item) => this.isSerializable(item));
        }
        return false;
    }

    private isSerializableRecord(value: unknown): value is Record<string, Serializable> {
        if (!this.isRecord(value)) return false;
        for (const item of Object.values(value)) {
            if (!this.isSerializable(item)) return false;
        }
        return true;
    }

    private isStringArray(value: unknown): value is string[] {
        return Array.isArray(value) && value.every((item) => typeof item === 'string');
    }

    private parseSaveState(json: string): SaveState | undefined;
    private parseSaveState(json: string, metadataOnly: true): SaveMeta | undefined;
    private parseSaveState(json: string, metadataOnly = false): SaveMeta | SaveState | undefined {
        try {
            const decoded = decodeStoredSaveSlot(json);
            if (!decoded) return undefined;
            const parsed = decoded.slot;
            if (!isCursor(parsed.index)) return undefined;
            if (typeof parsed.sceneName !== 'string') return undefined;
            if (!this.isSerializableRecord(parsed.state)) return undefined;
            if (parsed.saveSchemaVersion !== undefined && !this.isSaveSchemaVersion(parsed.saveSchemaVersion)) return undefined;
            const continuation = parsed.continuation === undefined ? undefined : parseFlowContinuation(parsed.continuation, reason => this.context.logWarn(reason));
            if (parsed.continuation !== undefined && (!continuation || (parsed.saveSchemaVersion !== 2 && parsed.saveSchemaVersion !== CURRENT_SAVE_SCHEMA_VERSION))) return undefined;
            const narrative = parsed.saveSchemaVersion === CURRENT_SAVE_SCHEMA_VERSION && Object.hasOwn(parsed, 'narrative') ? parseNarrativeSaveState(parsed.narrative) : undefined;
            const lightweight = metadataOnly && decoded.canReadMetadataOnly();
            const rollback = narrative && !lightweight ? decoded.readRollback() : undefined;

            const meta = parsed.meta;
            if (meta !== undefined && !this.isSaveMeta(meta)) return undefined;
            const contentSchemaVersion = this.toContentSchemaVersion(parsed.contentSchemaVersion)
                ?? (this.isSaveMeta(meta) ? meta.contentSchemaVersion : undefined)
                ?? LEGACY_CONTENT_SCHEMA_VERSION;
            const saveSchemaVersion = this.toSaveSchemaVersion(parsed.saveSchemaVersion)
                ?? (this.isSaveMeta(meta) ? meta.saveSchemaVersion : undefined)
                ?? LEGACY_SAVE_SCHEMA_VERSION;
            const parsedMeta: SaveMeta = {
                ...(this.isSaveMeta(meta) ? meta : { savedAt: 0, sceneName: parsed.sceneName, slot: 0 }),
                contentSchemaVersion,
                saveSchemaVersion,
            };
            if (lightweight) return parsedMeta;

            const parsedSystem = this.toSystemState(parsed.system);

            const result: SaveState = {
                ...(rollback ? { rollback } : {}),
                ...(narrative ? { narrative } : {}),
                ...(continuation === undefined ? {} : { continuation }),
                contentSchemaVersion,
                index: parsed.index,
                meta: parsedMeta,
                saveSchemaVersion,
                sceneName: parsed.sceneName,
                state: this.sanitizeUserState(parsed.state),
                system: parsedSystem ?? this.readLegacySystemState(parsed.state),
            };
            if (decoded.hasRollback && !rollback) markDiscardedRollbackHistory(result);
            return metadataOnly ? result.meta : result;
        } catch {
            return undefined;
        }
    }

    private readLegacySystemState(state: Record<string, Serializable>): SystemState {
        const system = createDefaultSystemState();
        const legacyBackground = state.__sys_background;
        const legacyBackgroundUrl = this.isRecord(legacyBackground) && typeof legacyBackground.assetUrl === 'string'
            ? legacyBackground.assetUrl
            : undefined;
        const legacySprites = state.__sys_sprites;
        const legacyDialogue = state.__sys_dialogue;

        if (typeof state.__sys_bg === 'string') {
            system.background = state.__sys_bg;
        } else if (legacyBackgroundUrl) {
            system.background = legacyBackgroundUrl;
        }

        if (typeof state.__sys_bgm === 'string') {
            system.bgm = state.__sys_bgm;
        }

        if (this.isStringArray(state.__sys_items)) {
            system.items = [...state.__sys_items];
        }

        if (this.isRecord(legacySprites)) {
            system.sprites = legacySprites as Record<string, SpriteState>;
        }

        if (
            this.isRecord(legacyDialogue)
            && typeof legacyDialogue.speaker === 'string'
            && typeof legacyDialogue.text === 'string'
        ) {
            system.dialogue = {
                portraitSide: legacyDialogue.portraitSide === 'left' || legacyDialogue.portraitSide === 'right'
                    ? legacyDialogue.portraitSide
                    : undefined,
                portraitUrl: typeof legacyDialogue.portraitUrl === 'string'
                    ? legacyDialogue.portraitUrl
                    : undefined,
                speaker: legacyDialogue.speaker,
                text: legacyDialogue.text,
            };
        }

        return system;
    }

    private sanitizeUserState(state: Record<string, Serializable>): Record<string, Serializable> {
        const sanitized: Record<string, Serializable> = {};
        for (const [key, value] of Object.entries(state)) {
            if (!LEGACY_SYSTEM_KEYS.has(key)) {
                Object.defineProperty(sanitized, key, { configurable: true, enumerable: true, value, writable: true });
            }
        }
        return sanitized;
    }

    private toContentSchemaVersion(value: unknown): ContentSchemaVersion | undefined {
        return this.isContentSchemaVersion(value) ? value : undefined;
    }

    private toSaveSchemaVersion(value: unknown): SaveSchemaVersion | undefined {
        return this.isSaveSchemaVersion(value) ? value : undefined;
    }

    private toSystemState(value: unknown): SystemState | undefined {
        if (!this.isRecord(value)) return undefined;

        const state = createDefaultSystemState();

        if (typeof value.background === 'string') {
            state.background = value.background;
        }

        if (typeof value.bgm === 'string') {
            state.bgm = value.bgm;
        }

        if (typeof value.fadeAlpha === 'number' && Number.isFinite(value.fadeAlpha) && value.fadeAlpha >= 0 && value.fadeAlpha <= 1) {
            state.fadeAlpha = value.fadeAlpha;
        }

        if (Array.isArray(value.items) && value.items.every((item) => typeof item === 'string')) {
            state.items = [...value.items];
        }

        if (this.isRecord(value.sprites)) {
            state.sprites = value.sprites as Record<string, SpriteState>;
        }

        if (this.isRecord(value.weather)) {
            state.weather = this.toWeatherState(value.weather);
        }

        if (
            this.isRecord(value.dialogue)
            && typeof value.dialogue.speaker === 'string'
            && typeof value.dialogue.text === 'string'
        ) {
            state.dialogue = {
                portraitSide: value.dialogue.portraitSide === 'left' || value.dialogue.portraitSide === 'right'
                    ? value.dialogue.portraitSide
                    : undefined,
                portraitUrl: typeof value.dialogue.portraitUrl === 'string'
                    ? value.dialogue.portraitUrl
                    : undefined,
                speaker: value.dialogue.speaker,
                text: value.dialogue.text,
            };
        }

        const history = normalizeSaveHistoryEntries(value.history);
        if (history.length > 0) {
            state.history = history;
        }

        return state;
    }

    private toWeatherLayer(value: unknown): WeatherEffectState['layer'] {
        return typeof value === 'string' && value.trim().length > 0 && value !== 'ui'
            ? value.trim()
            : undefined;
    }

    private toWeatherPreset(value: unknown): undefined | WeatherEffectState['preset'] {
        return isWeatherPreset(value)
            ? value
            : undefined;
    }

    private toWeatherState(value: Record<string, unknown>): Record<string, WeatherEffectState> {
        const weather: Record<string, WeatherEffectState> = {};

        for (const [key, entry] of Object.entries(value)) {
            if (!this.isRecord(entry)) continue;

            const id = typeof entry.id === 'string' && entry.id.trim().length > 0
                ? entry.id.trim()
                : key;
            const preset = this.toWeatherPreset(entry.preset);
            if (!preset) continue;

            const effect: WeatherEffectState = {
                alpha: typeof entry.alpha === 'number' ? entry.alpha : undefined,
                angle: typeof entry.angle === 'number' ? entry.angle : undefined,
                color: typeof entry.color === 'number' ? entry.color : undefined,
                density: typeof entry.density === 'number' ? entry.density : undefined,
                id,
                layer: this.toWeatherLayer(entry.layer),
                preset,
                size: typeof entry.size === 'number' ? entry.size : undefined,
                speed: typeof entry.speed === 'number' ? entry.speed : undefined,
                wind: typeof entry.wind === 'number' ? entry.wind : undefined,
            };
            Object.defineProperty(weather, id, { configurable: true, enumerable: true, value: effect, writable: true });
        }

        return weather;
    }
}

function isWeatherPreset(value: unknown): value is WeatherEffectState['preset'] {
    return WEATHER_PRESET_VALUES.has(value);
}

function normalizeSaveHistoryEntries(value: unknown): HistoryEntry[] {
    if (!Array.isArray(value)) return [];

    const entries: HistoryEntry[] = [];
    for (const entry of value) {
        const normalized = normalizeHistoryEntry(entry);
        if (normalized) entries.push(normalized);
    }

    return entries.slice(-SAVE_HISTORY_MAX_ENTRIES);
}

function normalizeSaveMetaString(value: string | undefined): string | undefined {
    const normalized = value?.trim();
    return normalized && normalized.length > 0 ? normalized : undefined;
}

function normalizeSaveOptions(value: SaveOptions | string | undefined): SaveOptions {
    return typeof value === 'string'
        ? { label: value }
        : (value ?? {});
}

function withOptionalHistory(system: SystemState, history: HistoryEntry[]): SystemState {
    if (history.length === 0) {
        const systemWithoutHistory = { ...system };
        delete systemWithoutHistory.history;
        return systemWithoutHistory;
    }

    return {
        ...system,
        history,
    };
}
