import type { FlowContinuation, SceneContinuation } from '../managers/flowContinuation';
import type { SaveState } from '../managers/SaveManager';
import type { BackgroundAssetMove, RuntimeEntry, Script, SystemState } from '../types';
import type { PortableRollbackSuffix } from './portableRollbackSuffix';
import type { SourceReader } from './provenanceCatalog';
import type { ProvenancePacket } from './provenancePacket';
import type { NarrativeSaveState } from './saveNarrativeState';

import { canonicalContinuationJson, isCursor, parseFlowContinuation, sourceFingerprint } from '../managers/flowContinuation';
import { BackgroundAssetMoveSchema, backgroundAssetPathKey } from '../schemas/backgroundAssetMoveSchema';
import { cloneBoundedJsonData } from '../utils/boundedJsonData';
import { createBackgroundCarryRoute } from './backgroundCarryRoute';
import { hasDiscardedRollbackHistory } from './discardedRollbackHistory';
import { snapshotNarrativeData } from './narrativeRestoreData';
import { parsePortableRollbackSuffix } from './portableRollbackSuffix';
import { primaryIdentity } from './provenanceCatalog';
import { validateParsedProvenancePacket } from './provenanceValidation';
import { rollbackMatchesPrimary } from './rollbackPrimaryBinding';
import { parseNarrativeSaveState } from './saveNarrativeState';

const sourceLimits = { bytes: 4 * 1024 * 1024, nodes: 200_000, omitUndefined: true };
type PathMatch = (value: unknown) => boolean;

export function migrateBackgroundSave(save: SaveState, move: BackgroundAssetMove, scenes: ReadonlyMap<string, Script>, templates: [string, Script][]): SaveState | undefined {
    if (!saveUsesMovedBackground(save, move)) return;
    if (!BackgroundAssetMoveSchema.safeParse(move).success) unsupported('the move record is invalid');
    const scene = field(save, 'sceneName');
    const continuationInput = field(save, 'continuation');
    const rollbackInput = field(save, 'rollback');
    const narrativeInput = field(save, 'narrative');
    if (typeof scene !== 'string' || (move.version === 1 && scene !== move.scene)) unsupported('the save uses the moved background outside its original scene');
    if (field(save, 'saveSchemaVersion') !== 3 || narrativeInput === undefined || !isCursor(field(save, 'index'))) {
        unsupported('a schema 3 save with narrative state is required');
    }
    const continuation = parseFlowContinuation(continuationInput);
    if (!continuation?.provenance) unsupported('the primary continuation lacks valid historical provenance');
    const descriptors = Object.getOwnPropertyDescriptors(save);
    delete descriptors.continuation;
    delete descriptors.rollback;
    const copy = snapshotNarrativeData(Object.defineProperties({}, descriptors)) as SaveState;
    const narrative = parseNarrativeSaveState(copy.narrative);
    const suffix = rollbackInput === undefined ? undefined : parsePortableRollbackSuffix(rollbackInput)?.suffix;
    if ((rollbackInput !== undefined && !suffix) || hasDiscardedRollbackHistory(save)) unsupported('rollback history is invalid');
    if (move.version === 1 && suffix?.sources.some(source => source.scene !== scene)) unsupported('rollback history spans different scenes');
    if (suffix && !matchesPrimary(suffix, copy, continuation, narrative)) unsupported('rollback history does not match the historical save');

    const script = scenes.get(move.scene);
    if (!script) unsupported('the scene of the moved background is unavailable');
    const [current, macros] = cloneBoundedJsonData([script, templates], sourceLimits) as unknown as [Script, [string, Script][]];
    const command = current[move.commandIndex];
    if (command?.type !== 'background' || command.assetUrl !== move.to) unsupported('the current background command differs from the move record');
    const old = [...current];
    old[move.commandIndex] = { ...command, assetUrl: move.from };
    const historicalScenes = new Map(scenes).set(move.scene, old);
    const macroScripts = new Map(macros);
    const readHistorical: SourceReader = unit => unit.kind === 'macro' ? macroScripts.get(unit.name) : historicalScenes.get(unit.name);
    const newFingerprint = sourceFingerprint(current, macros);
    const matchesOldPath = pathMatcher(move.from);
    const containsOldUrl = (value: unknown): boolean => {
        if (typeof value === 'string') return value.includes(move.from) || matchesOldPath(value);
        return !!value && typeof value === 'object' && Object.values(value).some(entry => containsOldUrl(entry));
    };
    if (containsOldUrl(macros)) unsupported('an authored macro also contains the old background URL');
    if ([...scenes.values()].some(commands => containsOldUrl(commands))) unsupported('another authored field contains the old background URL');

    const layouts = new Map<string, { fingerprint: string; originals: string[] }>();
    const checkSource = (name: string, source: Pick<SceneContinuation, 'runtimeScript' | 'sourceFingerprint'>) => {
        let layout = layouts.get(name);
        if (!layout) {
            const authored = historicalScenes.get(name);
            if (!authored) unsupported('a historical scene is unavailable');
            layout = { fingerprint: sourceFingerprint(authored, macros), originals: authored.map(entry => canonicalContinuationJson(entry)) };
            layouts.set(name, layout);
        }
        const { fingerprint, originals } = layout;
        if (source.sourceFingerprint !== fingerprint) unsupported('the historical scene or macro content differs from the recorded move');
        let index = 0;
        for (const entry of source.runtimeScript) {
            if (entry.kind === 'injected') {
                if (Object.keys(entry).length !== 2 || containsOldUrl(entry.command)) unsupported('an inserted runtime command is incompatible with this move');
                continue;
            }
            if (Object.keys(entry).length !== 3 || entry.originalIndex !== index
                || canonicalContinuationJson(entry.command) !== originals[index]) unsupported('the historical original commands have changed');
            index++;
        }
        if (index !== originals.length) unsupported('the historical original commands are incomplete');
    };
    const checkContinuation = (name: string, point: FlowContinuation) => {
        if (point.provenance?.occurrence === Number.MAX_SAFE_INTEGER) unsupported('a historical continuation exhausted its occurrence space');
        if (containsOldUrl([point.injectedCommands, point.replay])) unsupported('an injected or replay command contains the old background URL');
        try {
            validateParsedProvenancePacket(point, name, readHistorical, { spent: 0 });
        } catch (error) {
            throw new Error('Cannot migrate saved background because its historical command provenance could not be verified.', { cause: error });
        }
    };
    const rewriteSource = (name: string, source: Pick<SceneContinuation, 'runtimeScript' | 'sourceFingerprint'>) => {
        if (name !== move.scene) return { runtimeScript: source.runtimeScript, sourceFingerprint: source.sourceFingerprint };
        const runtimeScript: RuntimeEntry[] = source.runtimeScript.map(entry => entry.kind === 'original' && entry.originalIndex === move.commandIndex
            ? { ...entry, command: { ...entry.command, assetUrl: move.to } }
            : entry);
        return { runtimeScript, sourceFingerprint: newFingerprint };
    };
    let updatedIdentity: string | undefined;
    const rewriteUnit = (entry: ProvenancePacket['units'][number]) => {
        if (entry.unit.kind !== 'scene' || entry.unit.name !== move.scene || entry.identity === primaryIdentity) return entry;
        return { ...entry, identity: updatedIdentity ??= canonicalContinuationJson(current) };
    };
    let carryRoute: ReturnType<typeof createBackgroundCarryRoute> | undefined;
    const canCarry = (name: string, point: FlowContinuation): boolean => {
        if (move.version === 1) return false;
        carryRoute ??= createBackgroundCarryRoute(historicalScenes, move.scene, move.commandIndex, macroScripts);
        return carryRoute(name, point);
    };

    checkSource(scene, continuation);
    checkContinuation(scene, continuation);
    if (suffix) {
        for (const source of suffix.sources) checkSource(source.scene, source);
        const identities = new Map<Script, string>();
        for (const { identity, unit } of suffix.units) {
            const unitScript = readHistorical(unit);
            if (!unitScript) unsupported('a pooled historical provenance identity is invalid');
            if (unit.kind === 'scene' && identity === primaryIdentity) continue;
            let expected = identities.get(unitScript);
            if (expected === undefined) {
                expected = canonicalContinuationJson(unitScript);
                identities.set(unitScript, expected);
            }
            if (identity !== expected) unsupported('a pooled historical provenance identity is invalid');
        }
        for (const frame of suffix.frames) {
            const { provenance, ...dynamic } = frame.continuation;
            const { runtimeScript, scene: frameScene, sourceFingerprint } = suffix.sources[frame.source];
            const point = parseFlowContinuation({ ...dynamic, runtimeScript, sourceFingerprint,
                ...(provenance && { provenance: { ...provenance, units: provenance.units.map(index => suffix.units[index]) } }) });
            if (!point?.provenance) unsupported('a rollback frame lacks valid historical provenance');
            if (!point.replay) unsupported('a rollback frame lacks a historical presentation replay');
            checkContinuation(frameScene, point);
            rewriteBackground(frame.payload.system, { audio: frame.resources.audio, items: frame.payload.items, version: 1 }, move, frameScene, point,
                matchesOldPath, () => canCarry(frameScene, point));
        }
        suffix.sources = suffix.sources.map(source => ({ ...source, ...rewriteSource(source.scene, source) }));
        suffix.units = suffix.units.map(entry => rewriteUnit(entry));
    }
    rewriteBackground(copy.system, narrative, move, scene, continuation, matchesOldPath, () => canCarry(scene, continuation));
    const updated = parseFlowContinuation({ ...continuation, ...rewriteSource(scene, continuation),
        provenance: { ...continuation.provenance, units: continuation.provenance.units.map(entry => rewriteUnit(entry)) } });
    if (!updated?.provenance) unsupported('the migrated continuation is invalid');
    copy.continuation = updated;
    if (suffix) {
        const checked = parsePortableRollbackSuffix(suffix)?.suffix;
        if (!checked || !matchesPrimary(checked, copy, updated, narrative)) unsupported('migrated rollback history does not match the save');
        copy.rollback = checked;
    }
    return copy;
}

export function saveUsesMovedBackground(save: SaveState, move: BackgroundAssetMove): boolean {
    const matches = pathMatcher(move.from);
    const narrative = field(save, 'narrative'), rollback = field(save, 'rollback'), system = field(save, 'system');
    const continuation = field(save, 'continuation');
    const oldSource = (input: unknown) => hasOldOriginal(input, move, matches);
    const oldFrame = (input: unknown) => {
        const payload = field(input, 'payload'), frameSystem = field(payload, 'system');
        return matches(field(frameSystem, 'background'))
            || otherResourcesMatch(frameSystem, field(payload, 'items'), field(field(input, 'resources'), 'audio'), matches);
    };
    return matches(field(system, 'background'))
        || otherResourcesMatch(system, field(narrative, 'items'), field(narrative, 'audio'), matches)
        || (field(save, 'sceneName') === move.scene && oldSource(continuation))
        || someEntries(field(rollback, 'sources'), 16, source => field(source, 'scene') === move.scene && oldSource(source))
        || someEntries(field(field(continuation, 'provenance'), 'units'), 32, unit => hasOldDependency(unit, move))
        || someEntries(field(rollback, 'units'), 512, unit => hasOldDependency(unit, move))
        || someEntries(field(rollback, 'frames'), 16, oldFrame);
}

function field(input: unknown, key: number | string): unknown {
    return typeof input === 'object' && input !== null ? Object.getOwnPropertyDescriptor(input, key)?.value as unknown : undefined;
}

function hasOldDependency(input: unknown, move: BackgroundAssetMove): boolean {
    const unit = field(input, 'unit');
    return field(unit, 'kind') === 'scene' && field(unit, 'name') === move.scene && identityHasOldAsset(field(input, 'identity'), move);
}

function hasOldOriginal(source: unknown, move: BackgroundAssetMove, matches: PathMatch): boolean {
    if (identityHasOldAsset(field(source, 'sourceFingerprint'), move)) return true;
    return someEntries(field(source, 'runtimeScript'), 50_000, entry => {
        if (field(entry, 'kind') !== 'original' || field(entry, 'originalIndex') !== move.commandIndex) return false;
        const command = field(entry, 'command');
        return field(command, 'type') === 'background' && matches(field(command, 'assetUrl'));
    });
}

function identityHasOldAsset(identity: unknown, move: BackgroundAssetMove): boolean {
    return typeof identity === 'string' && identity.length <= sourceLimits.bytes && identity.includes(`"assetUrl":${JSON.stringify(move.from)}`);
}

function matchesPrimary(suffix: PortableRollbackSuffix, save: SaveState, continuation: FlowContinuation, narrative: NarrativeSaveState): boolean {
    const system = { ...save.system };
    const bgm = narrative.audio.bgm?.source;
    if (bgm) system.bgm = bgm.kind === 'url' ? bgm.url : bgm.source;
    else delete system.bgm;
    return rollbackMatchesPrimary(suffix, save.sceneName, continuation, {
        history: system.history ?? [], items: narrative.items, state: save.state, system, version: 1,
    }, narrative.audio);
}

function otherResourcesMatch(system: unknown, items: unknown, audio: unknown, matches: PathMatch): boolean {
    const sprites = field(system, 'sprites');
    const spriteKeys = typeof sprites === 'object' && sprites !== null ? Object.keys(sprites) : [];
    const audioMatches = (entry: unknown) => {
        const source = field(entry, 'source');
        return matches(field(source, 'url')) || matches(field(source, 'source')) || matches(field(source, 'sheet'));
    };
    return matches(field(system, 'bgm')) || matches(field(field(system, 'dialogue'), 'portraitUrl'))
        || (spriteKeys.length <= 500_000 && spriteKeys.some(key => matches(field(field(sprites, key), 'assetUrl'))))
        || someEntries(field(system, 'history'), 500_000, entry => matches(field(field(entry, 'voice'), 'assetUrl')))
        || someEntries(items, 500_000, item => matches(field(item, 'imageUrl')))
        || audioMatches(field(audio, 'bgm')) || someEntries(field(audio, 'sfx'), 64, audioMatches);
}

function pathMatcher(path: string): PathMatch {
    const key = backgroundAssetPathKey(path);
    return value => typeof value === 'string' && (value === path || (key !== undefined && backgroundAssetPathKey(value) === key));
}

function rewriteBackground(system: SystemState, narrative: NarrativeSaveState, move: BackgroundAssetMove, scene: string, point: SceneContinuation, matches: PathMatch, canCarry: () => boolean): void {
    if (!system || (system.background !== undefined && typeof system.background !== 'string')) unsupported('the saved background is invalid');
    if (otherResourcesMatch(system, narrative.items, narrative.audio, matches)) {
        unsupported('another saved resource uses the old background URL');
    }
    if (matches(system.background)) {
        if (system.background !== move.from) unsupported('a saved background uses an alias of the old background URL');
        const position = scene === move.scene ? point.runtimeScript.findIndex(entry => entry.kind === 'original' && entry.originalIndex === move.commandIndex) : -1;
        if ((position === -1 || point.nextIndex <= position) && !canCarry()) {
            unsupported('the historical cursor has not passed the moved background command and no authored carryover route applies');
        }
        system.background = move.to;
    }
}

function someEntries(input: unknown, limit: number, matches: (value: unknown) => boolean): boolean {
    if (!Array.isArray(input) || input.length > limit) return false;
    for (let index = 0; index < input.length; index++) {
        if (matches(field(input, index))) return true;
    }
    return false;
}

function unsupported(reason: string): never {
    throw new Error(`Cannot migrate saved background because ${reason}.`);
}
