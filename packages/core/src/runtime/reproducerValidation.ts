import type { FlowContinuation, PresentationReplay } from '../managers/flowContinuation';
import type { SaveState } from '../managers/SaveManager';
import type { ContentSchemaVersion } from '../schemas/contentVersionSchemas';
import type { BaseCommand, CommandProvenance, Script } from '../types';
import type { ProvenancePacket, ProvenanceUnit } from './provenancePacket';
import type { RenderedChoice } from './reproducerRender';

import { parseStoryAudioSnapshot } from '../managers/audio/StoryAudioSnapshot';
import { isCursor, parseFlowContinuation } from '../managers/flowContinuation';
import { normalizeHistoryReadState } from '../managers/historyReadState';
import { normalizeHistoryVoice } from '../managers/historyVoice';
import { ContentSchemaVersionSchema } from '../schemas/contentVersionSchemas';
import { commandChildKeys } from '../source/commandStructure';
import { cloneBoundedJsonData } from '../utils/boundedJsonData';
import { normalizeDialogueVoiceAttachment } from '../utils/DialogueVoice';
import { isLocalAssetPath } from '../utils/localAssetPath';
import { snapshotNarrativePayload } from './narrativeCheckpointPayload';
import { PRIMARY_NARRATIVE_LIMITS } from './narrativeRestoreData';
import { parsePortableRollbackSuffix } from './portableRollbackSuffix';
import { validateParsedProvenancePacket } from './provenanceValidation';
import { CURRENT_SAVE_SCHEMA_VERSION } from './saveSchemaVersion';

type ReproducerContinuation = { provenance: ProvenancePacket; replay: PresentationReplay } & FlowContinuation;
type ReproducerSave = {
    contentSchemaVersion: ContentSchemaVersion;
    continuation: ReproducerContinuation;
    narrative: NonNullable<SaveState['narrative']>;
    renderedChoice?: RenderedChoice;
    saveSchemaVersion: typeof CURRENT_SAVE_SCHEMA_VERSION;
} & SaveState;
const saveKeys = ['contentSchemaVersion', 'continuation', 'index', 'meta', 'narrative', 'saveSchemaVersion', 'sceneName', 'state', 'system'];
const continuationKeys = ['injectedCommands', 'nextIndex', 'provenance', 'replay', 'runtimeScript', 'sourceFingerprint'];
const metaKeys = ['contentSchemaVersion', 'savedAt', 'saveSchemaVersion', 'sceneName', 'slot'];
const spriteKeys = ['alpha', 'anchorX', 'anchorY', 'animation', 'animationFrame', 'assetUrl', 'fit', 'flip', 'heightRatio', 'pose', 'scaleX', 'scaleY',
    'widthRatio', 'x', 'xRatio', 'y', 'yRatio', 'zIndex'];
const weatherKeys = ['alpha', 'angle', 'color', 'density', 'id', 'layer', 'preset', 'size', 'speed', 'wind'];
const historyKeys = ['speaker', 'text', 'timestamp'];

export function assertReproducerAssetPath(path: string): void { assertLocalPath(path, 'asset'); }

export function assertReproducerContinuation(input: FlowContinuation, scene: string, readSource: (unit: ProvenanceUnit) => Script | undefined): void {
    const work = { spent: 0 };
    const parsed = parseReproducerContinuation(input, work);
    // Provenance normally checks originals through its unit inventory. Empty layouts may omit this unit.
    if (!parsed.provenance.units.some(({ unit }) => unit.kind === 'scene' && unit.name === scene)
        && readSource({ kind: 'scene', name: scene })?.length !== 0) throw new Error('Preview snapshot authored scene changed.');
    validateParsedProvenancePacket(parsed, scene, readSource, work);
}

export function parsePreviewHandoffSave(input: unknown) {
    if (!record(input)) throw new Error('The preview handoff save is invalid.');
    const descriptors = Object.getOwnPropertyDescriptors(input);
    const rollback = descriptors.rollback;
    if (!rollback?.enumerable || !Object.hasOwn(rollback, 'value')) throw new Error('The preview handoff requires rollback history.');
    delete descriptors.rollback;
    const primary: unknown = Object.create(Object.getPrototypeOf(input) as null | object, descriptors);
    const save = parseReproducerSave(primary, true);
    const history = parsePortableRollbackSuffix(rollback.value);
    if (!history) throw new Error('The preview handoff rollback history is invalid.');
    return { history, save };
}

export function parseReproducerSave(input: unknown, includeHistoryMetadata = false): ReproducerSave {
    const copy: unknown = cloneBoundedJsonData(input, { ...PRIMARY_NARRATIVE_LIMITS, omitUndefined: false });
    requireShape(copy, [...saveKeys, 'renderedChoice'], saveKeys, 'save');
    const { contentSchemaVersion, index, meta, narrative, saveSchemaVersion, sceneName, state, system } = copy;
    const version = ContentSchemaVersionSchema.safeParse(contentSchemaVersion);
    if (saveSchemaVersion !== CURRENT_SAVE_SCHEMA_VERSION || !version.success
        || !validIdentity(sceneName) || !isCursor(index)) throw new Error('Preview snapshot save version, scene or cursor is invalid.');
    requireShape(meta, metaKeys, metaKeys, 'metadata');
    if (meta.saveSchemaVersion !== saveSchemaVersion || meta.contentSchemaVersion !== contentSchemaVersion
        || meta.sceneName !== sceneName || meta.slot !== 0 || meta.savedAt !== 0) throw new Error('Preview snapshot metadata does not match its primary save.');

    requireShape(narrative, ['audio', 'items', 'version'], ['audio', 'items', 'version'], 'narrative');
    if (narrative.version !== 1) throw new Error('Preview snapshot narrative version is invalid.');
    const audio = parseStoryAudioSnapshot(narrative.audio);
    for (const entry of [...(audio.bgm ? [audio.bgm] : []), ...audio.sfx]) {
        if (entry.source.kind === 'url') assertLocalPath(entry.source.url, 'story audio');
        else {
            assertLocalPath(entry.source.sheet, 'story audio cue sheet');
            assertLocalPath(entry.source.source, 'story audio cue source');
        }
    }
    validatePresentation(system, narrative.items, includeHistoryMetadata);
    const payload = snapshotNarrativePayload({ history: system.history ?? [], items: narrative.items, state, system, version: 1 }, PRIMARY_NARRATIVE_LIMITS);
    const items = system.items as string[];
    if (payload.system.items.length !== items.length || payload.system.items.some((id, itemIndex) => id !== items[itemIndex])) {
        throw new Error('Preview snapshot system inventory does not match its narrative inventory.');
    }
    const source = audio.bgm?.source;
    if (system.bgm !== (source?.kind === 'url' ? source.url : source?.source)) throw new Error('Preview snapshot background music does not match its story audio.');
    if (!Object.hasOwn(system, 'history')) delete payload.system.history;
    const continuation = parseReproducerContinuation(copy.continuation);
    const renderedChoice = copy.renderedChoice;
    let choice: RenderedChoice | undefined;
    if (continuation.replay.kind === 'choice') {
        requireShape(renderedChoice, ['labels', 'selected'], ['labels', 'selected'], 'rendered choice');
        const { labels, selected } = renderedChoice;
        const options = continuation.replay.command.options;
        if (!Array.isArray(options) || !Array.isArray(labels) || labels.length !== options.length || labels.length > 1024
            || !labels.every((label): label is string => typeof label === 'string' && label.length <= 4096)
            || labels.reduce((size, label) => size + label.length, 0) > 64 * 1024
            || !isCursor(selected) || selected >= options.length) throw new Error('Preview snapshot rendered choice is invalid.');
        choice = Object.freeze({ labels: Object.freeze(labels), selected });
    } else if (Object.hasOwn(copy, 'renderedChoice') || !payload.system.dialogue) throw new Error('Preview snapshot rendered dialogue is unavailable.');
    if (index > continuation.runtimeScript.filter(entry => entry.kind === 'original').length) throw new Error('Preview snapshot save cursor is outside the authored scene.');
    return {
        contentSchemaVersion: version.data, continuation, index,
        meta: { contentSchemaVersion: version.data, savedAt: 0, saveSchemaVersion, sceneName, slot: 0 },
        narrative: { audio, items: payload.items, version: 1 }, saveSchemaVersion, sceneName, state: payload.state, system: payload.system,
        ...(choice && { renderedChoice: choice }),
    };
}

function assertExecutableProvenance(provenance: CommandProvenance): void {
    const { origin } = provenance;
    if (origin.kind === 'authored' || (origin.kind === 'generated' && origin.owner
        && (origin.reason === 'for-iterator' || origin.reason === 'while-continuation'))) return;
    throw new Error('Preview snapshot pending commands require authored or verifiable generated provenance.');
}

function assertLocalPath(value: unknown, label: string): void {
    if (!isLocalAssetPath(value)) throw new Error(`Preview snapshot ${label} must use a project-local asset path.`);
}

function parseReproducerContinuation(input: unknown, work?: { spent: number }): ReproducerContinuation {
    requireShape(input, continuationKeys, continuationKeys, 'continuation');
    requireShape(Object.getOwnPropertyDescriptor(input, 'replay')?.value, ['command', 'kind'], ['command', 'kind'], 'presentation replay');
    const parsed = parseFlowContinuation(input, undefined, work);
    if (!parsed?.replay || !parsed.provenance || parsed.provenance.replay?.origin.kind !== 'authored') {
        throw new Error('Preview snapshot continuation requires exact authored presentation provenance.');
    }
    let originalIndex = 0;
    for (const [index, entry] of parsed.runtimeScript.entries()) {
        if (entry.kind === 'original') {
            requireShape(entry, ['command', 'kind', 'originalIndex'], ['command', 'kind', 'originalIndex'], 'original runtime entry');
            if (entry.originalIndex !== originalIndex++) throw new Error('Preview snapshot original runtime entries are out of order.');
        } else {
            requireShape(entry, ['command', 'kind'], ['command', 'kind'], 'injected runtime entry');
        }
        const provenance = parsed.provenance.runtime[index];
        if (provenance !== 'original') assertExecutableProvenance(provenance);
    }
    for (const provenance of parsed.provenance.injected) assertExecutableProvenance(provenance);
    validateCommandPaths([...parsed.runtimeScript.map(entry => entry.command), ...parsed.injectedCommands, parsed.replay.command]);
    return parsed as ReproducerContinuation;
}

function record(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function requireShape(value: unknown, allowed: string[], required: string[], label: string): asserts value is Record<string, unknown> {
    if (!record(value) || !required.every(key => Object.hasOwn(value, key)) || !Object.keys(value).every(key => allowed.includes(key))) {
        throw new Error(`Preview snapshot ${label} fields are invalid.`);
    }
}

function validateCommandPaths(commands: BaseCommand[]): void {
    for (const command of commands) {
        if (['background', 'scene_change', 'sprite'].includes(command.type) && command.assetUrl) assertLocalPath(command.assetUrl, command.type);
        if (['bgm', 'sfx'].includes(command.type) && command.assetUrl) {
            const url = command.assetUrl;
            if (typeof url !== 'string') throw new Error('Preview snapshot command audio path is invalid.');
            const separator = url.lastIndexOf(':');
            assertLocalPath(separator === -1 ? url : url.slice(0, separator), 'command audio');
            if (separator !== -1 && (!validIdentity(url.slice(separator + 1)) || /[/\\]/u.test(url.slice(separator + 1)))) {
                throw new Error('Preview snapshot command audio cue is invalid.');
            }
        }
        if (command.type === 'dialogue') {
            const voice = normalizeDialogueVoiceAttachment(command.voice);
            if (voice) assertLocalPath(voice.assetUrl, 'dialogue voice');
        }
        for (const key of commandChildKeys(command.type)) {
            const children = command[key];
            if (Array.isArray(children)) validateCommandPaths(children as BaseCommand[]);
        }
        if (command.type === 'choice' && Array.isArray(command.options)) {
            for (const option of command.options as Record<string, unknown>[]) {
                if (Array.isArray(option.commands)) validateCommandPaths(option.commands as BaseCommand[]);
            }
        }
    }
}

function validatePresentation(system: unknown, items: unknown, includeHistoryMetadata: boolean): asserts system is Record<string, unknown> {
    requireShape(system, ['background', 'bgm', 'dialogue', 'fadeAlpha', 'history', 'items', 'sprites', 'weather'], ['items', 'sprites', 'weather'], 'system');
    if (Object.hasOwn(system, 'background')) assertLocalPath(system.background, 'background');
    if (Object.hasOwn(system, 'bgm')) assertLocalPath(system.bgm, 'background music');
    if (Object.hasOwn(system, 'dialogue')) {
        requireShape(system.dialogue, ['portraitSide', 'portraitUrl', 'speaker', 'text'], ['speaker', 'text'], 'dialogue');
        if (Object.hasOwn(system.dialogue, 'portraitUrl')) assertLocalPath(system.dialogue.portraitUrl, 'portrait');
    }
    if (!record(system.sprites) || !record(system.weather)) throw new Error('Preview snapshot sprite or weather state is invalid.');
    for (const sprite of Object.values(system.sprites)) {
        requireShape(sprite, spriteKeys, [], 'sprite');
        if (Object.hasOwn(sprite, 'assetUrl')) assertLocalPath(sprite.assetUrl, 'sprite');
    }
    for (const effect of Object.values(system.weather)) requireShape(effect, weatherKeys, ['id', 'preset'], 'weather');
    if (Object.hasOwn(system, 'history')) {
        if (!Array.isArray(system.history) || system.history.length > 200) throw new Error('Preview snapshot history is invalid.');
        const allowed = includeHistoryMetadata ? [...historyKeys, 'readState', 'voice'] : historyKeys;
        for (const entry of system.history) {
            requireShape(entry, allowed, historyKeys, 'history entry');
            if ((Object.hasOwn(entry, 'readState') && !normalizeHistoryReadState(entry.readState))
                || (Object.hasOwn(entry, 'voice') && !normalizeHistoryVoice(entry.voice))) throw new Error('Preview snapshot history metadata is invalid.');
        }
    }
    if (!Array.isArray(items)) throw new Error('Preview snapshot inventory is invalid.');
    for (const item of items) {
        requireShape(item, ['description', 'id', 'imageUrl', 'name', 'schemaVersion', 'type'], ['description', 'id', 'name', 'type'], 'inventory item');
        if (Object.hasOwn(item, 'imageUrl')) assertLocalPath(item.imageUrl, 'inventory image');
        if (Object.hasOwn(item, 'schemaVersion') && !ContentSchemaVersionSchema.safeParse(item.schemaVersion).success) throw new Error('Preview snapshot inventory version is invalid.');
    }
}

function validIdentity(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 4096 && value.trim().length > 0;
}
