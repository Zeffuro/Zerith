import type { BaseCommand, RuntimeCheckpointMetadata, SaveState } from '@zeffuro/zerith-core';

import { cloneNarrativeData } from './narrativeDebugModel';

export type PreviewDialogueCatalog = {
    fingerprint: string;
    macros: Readonly<Record<string, Script>>;
    scenes: Readonly<Record<string, Script>>;
};
type CapturedSave = { renderedChoice?: RenderedChoice } & SaveState;
type Continuation = NonNullable<SaveState['continuation']>;
type RenderedChoice = Readonly<{ labels: readonly string[]; selected: number }>;
type Rollback = NonNullable<SaveState['rollback']>;
type Script = readonly BaseCommand[];

type StagedSave = { continuation: Continuation; renderedChoice: RenderedChoice; rollback: Rollback } & SaveState;

const preview = 'preview';
const sceneUnit = { kind: 'scene', name: preview };
const units = [{ identity: '$primary-originals', unit: sceneUnit }];
const stockLeaves = new Set(['background', 'bgm', 'dialogue', 'screen_text', 'sprite', 'transition']);
const commandLimit = 2500;
const checkpointLimit = 16;
const maxFingerprintLength = 4 * 1024 * 1024;
const dialogueFields = ['lineId', 'speaker', 'text', 'type'];
const optionFields = ['commands', 'id', 'label', 'labelId'];

export function stageFutureDialogue({ after, before, metadata, save, sourceScene }: {
    after: PreviewDialogueCatalog;
    before: PreviewDialogueCatalog;
    metadata: readonly RuntimeCheckpointMetadata[];
    save: CapturedSave;
    sourceScene: string;
}): StagedSave | undefined {
    try {
        const oldScript = mirroredScript(before, sourceScene);
        const newScript = mirroredScript(after, sourceScene);
        if (!oldScript || !newScript || !sameData(before.macros, after.macros) || before.fingerprint === after.fingerprint) return;
        const changes = changedDialogueIndices(oldScript, newScript, before.macros);
        if (!changes?.length) return;

        const { continuation, narrative, renderedChoice, rollback } = save;
        if (save.saveSchemaVersion !== 3 || save.sceneName !== preview || !continuation || narrative?.version !== 1 || !renderedChoice || !rollback
            || continuation.sourceFingerprint !== before.fingerprint || continuation.nextIndex > changes[0]) return;
        const position = continuation.nextIndex - 1;
        const command = oldScript[position];
        if (command?.type !== 'choice' || !Array.isArray(command.options) || !cursor(save.index) || save.index >= position
            || !choiceRenderingMatches(renderedChoice, command.options.length)) return;
        const originalEntries = oldScript.map((command, originalIndex) => ({ command, kind: 'original', originalIndex }));
        if (!sameData(continuation.runtimeScript, originalEntries)
            || !rootReplayMatches(continuation, oldScript, units)
            || !rollbackMatches(rollback, metadata, oldScript, save, continuation)) return;

        const candidate = cloneNarrativeData(save, 1_200_000, true) as unknown as StagedSave;
        // The layout is unchanged, so every retained replay still points to the same authored command.
        for (const index of changes) {
            candidate.continuation.runtimeScript[index].command = detachedCommand(newScript[index]);
            candidate.rollback.sources[0].runtimeScript[index].command = detachedCommand(newScript[index]);
        }
        candidate.continuation.sourceFingerprint = after.fingerprint;
        candidate.rollback.sources[0].sourceFingerprint = after.fingerprint;
        return candidate;
    } catch { return; }
}

export function supportsFutureDialogueTransfer(script: Script, macros: PreviewDialogueCatalog['macros']): boolean {
    return isStockScript(script, macros);
}

function addId(ids: Set<string>, id: unknown): boolean {
    if (!nonempty(id) || ids.has(id)) return false;
    ids.add(id);
    return true;
}

function changedDialogueIndices(before: Script, after: Script, macros: PreviewDialogueCatalog['macros']): number[] | undefined {
    if (before.length !== after.length || !isStockScript(before, macros)) return;
    const changes: number[] = [];
    for (const [index, command] of before.entries()) {
        const replacement = after[index];
        if (sameData(command, replacement)) continue;
        if (!plainDialogueChange(command, replacement)) return;
        changes.push(index);
    }
    return changes;
}

function choiceRenderingMatches(rendered: RenderedChoice, optionCount: number): boolean {
    return Array.isArray(rendered.labels) && rendered.labels.length === optionCount
        && rendered.labels.every(label => typeof label === 'string')
        && cursor(rendered.selected) && rendered.selected < optionCount;
}

function cursor(value: number): boolean { return Number.isSafeInteger(value) && value >= 0; }

function detachedCommand(command: BaseCommand): BaseCommand {
    return cloneNarrativeData(command, 16) as BaseCommand;
}

function isScript(value: unknown): value is Script { return Array.isArray(value); }

function isStockScript(script: Script, macros: PreviewDialogueCatalog['macros']): boolean {
    const choiceIds = new Set<string>();
    const textIds = new Set<string>();
    let count = 0;
    const scan = (commands: Script, root: boolean): boolean => isScript(commands) && commands.length <= commandLimit - count
        && commands.every(command => {
            if (++count > commandLimit || !command || typeof command.type !== 'string') return false;
            if (command.type === 'dialogue' && command.lineId !== undefined && !addId(textIds, command.lineId)) return false;
            if (stockLeaves.has(command.type)) return true;
            if (command.type === 'set') return onlyFields(command, ['key', 'op', 'type', 'value'])
                && nonempty(command.key) && !command.key.startsWith('__sys_');
            if (!root) return false;
            if (command.type === 'call') return onlyFields(command, ['name', 'type'])
                && nonempty(command.name) && Object.hasOwn(macros, command.name);
            if (command.type !== 'choice' || !onlyFields(command, ['id', 'options', 'type'])
                || !addId(choiceIds, command.id) || !Array.isArray(command.options)
                || command.options.length === 0 || command.options.length > 20) return false;
            const optionIds = new Set<string>();
            return (command.options as Record<string, unknown>[]).every(option => !!option && onlyFields(option, optionFields)
                && typeof option.label === 'string' && addId(optionIds, option.id)
                && (option.labelId === undefined || addId(textIds, option.labelId))
                && (option.commands === undefined || (isScript(option.commands) && scan(option.commands, false))));
        });
    const templates = Object.values(macros);
    return templates.length <= 64 && scan(script, true) && templates.every(commands => scan(commands, false));
}

function mirroredScript(catalog: PreviewDialogueCatalog, sourceScene: string): Script | undefined {
    const scenes = catalog.scenes;
    if (!sourceScene || sourceScene === preview || Object.keys(scenes).length !== 2
        || !Object.hasOwn(scenes, preview) || !Object.hasOwn(scenes, sourceScene)) return;
    const script = scenes[preview];
    if (!isScript(script) || script.length > commandLimit || !sameData(script, scenes[sourceScene])
        || !catalog.fingerprint || catalog.fingerprint.length > maxFingerprintLength) return;
    const templates = Object.entries(catalog.macros).toSorted(([a], [b]) => a < b ? -1 : (a > b ? 1 : 0));
    if (!sameData(JSON.parse(catalog.fingerprint) as unknown, [script, templates])) return;
    return script;
}

function nonempty(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0; }

function onlyFields(value: object, fields: readonly string[]): boolean { return Object.keys(value).every(key => fields.includes(key)); }

function plainDialogueChange(before: BaseCommand, after: BaseCommand): boolean {
    const { text: oldText, ...earlier } = before;
    const { text: newText, ...next } = after;
    return before.type === 'dialogue' && onlyFields(before, dialogueFields) && onlyFields(after, dialogueFields)
        && typeof before.speaker === 'string' && nonempty(before.lineId) && sameData(earlier, next)
        && plainText(oldText) && plainText(newText) && oldText !== newText;
}

function plainText(value: unknown): value is string {
    return typeof value === 'string' && value.length <= 1024 && value.trim().length > 0
        && !/[{}<>]|&(?:#\w+|\w+);/u.test(value);
}

function rollbackMatches(suffix: Rollback, metadata: readonly RuntimeCheckpointMetadata[], script: Script, save: SaveState, continuation: Continuation): boolean {
    const { runtimeScript, sourceFingerprint, ...anchorPoint } = continuation;
    if (suffix.version !== 1 || !Array.isArray(suffix.frames) || suffix.frames.length === 0 || suffix.frames.length > checkpointLimit
        || suffix.frames.length !== metadata.length || !sameData(suffix.units, units)
        || !sameData(suffix.sources, [{ runtimeScript, scene: preview, sourceFingerprint }])) return false;
    let last = 0;
    for (const [index, frame] of suffix.frames.entries()) {
        const point = frame.continuation;
        if (frame.source !== 0 || frame.metadata.scene !== preview || !sameData(frame.metadata, metadata[index])
            || point.nextIndex <= last || point.nextIndex > continuation.nextIndex || !rootReplayMatches(point, script, [0])) return false;
        last = point.nextIndex;
    }
    const anchor = suffix.frames.at(-1)!;
    const expanded = { ...anchor.continuation, provenance: { ...anchor.continuation.provenance, units } };
    const { history: primaryHistory, ...primarySystem } = save.system;
    const { history: frameHistory, ...frameSystem } = anchor.payload.system;
    return sameData(expanded, anchorPoint)
        && sameData(anchor.payload.state, save.state)
        && sameData(anchor.payload.items, save.narrative?.items)
        && sameData(anchor.payload.history, primaryHistory ?? [])
        && sameData(anchor.payload.history, frameHistory ?? [])
        && sameData(frameSystem, primarySystem)
        && sameData(anchor.resources.audio, save.narrative?.audio);
}

function rootReplayMatches(point: Continuation | Rollback['frames'][number]['continuation'], script: Script, expectedUnits: unknown): boolean {
    if (!cursor(point.nextIndex) || point.nextIndex === 0 || !sameData(point.injectedCommands, [])) return false;
    const index = point.nextIndex - 1;
    const command = script[index];
    const provenance = point.provenance;
    return !!command && (command.type === 'choice' || command.type === 'dialogue')
        && sameData(point.replay, { command, kind: command.type })
        && !!provenance && provenance.version === 1 && cursor(provenance.occurrence)
        && sameData(provenance.units, expectedUnits) && sameData(provenance.injected, [])
        && Array.isArray(provenance.runtime) && provenance.runtime.length === script.length
        && provenance.runtime.every(entry => entry === 'original')
        && sameData(provenance.replay, { frames: [], iterations: [], origin: { address: { path: [index], unit: sceneUnit }, kind: 'authored' } });
}

function sameData(left: unknown, right: unknown, depth = 0): boolean {
    if (left === right) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object' || depth > 64
        || Array.isArray(left) !== Array.isArray(right)
        || (Array.isArray(left) && (!Array.isArray(right) || left.length !== right.length))) return false;
    const keys = Object.keys(left);
    const data = right as Record<string, unknown>;
    return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key)
        && sameData((left as Record<string, unknown>)[key], data[key], depth + 1));
}
