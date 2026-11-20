import type { BaseCommand } from '@zeffuro/zerith-core';

import type { LocalizationSceneInputs, LocalizationSourceOccurrence, LocalizationSourceVariant } from './localizationPanelModel';

import { localizationEntryKey, ownLocalizationValue } from '../../services/localizationRecords';
import { localizationSourceHash } from './localizationSourceHash';

export type LocalizationSourceEntry = {
    lineId: string;
    namespace: string;
    variants: LocalizationSourceVariant[];
};
type Address = { parent?: Address; segment: number | string };
type Source = { kind: 'choice-option' | 'dialogue'; lineId: string; occurrence: LocalizationSourceOccurrence; speaker: string; tags: string[]; text: string };

export function buildLocalizationSourceCatalog(input: LocalizationSceneInputs): LocalizationSourceEntry[] {
    const groups = new Map<string, { entry: LocalizationSourceEntry; variants: Map<string, LocalizationSourceVariant> }>();
    const hashes = new Map<string, string>();
    const units = [...Object.entries(input.scenes).map(([name, script]) => ({ kind: 'scene' as const, name, script })),
        ...Object.entries(input.macros ?? {}).map(([name, script]) => ({ kind: 'macro' as const, name, script }))];
    for (const { kind, name, script } of units) {
        const namespaces = kind === 'scene' ? input.sceneNamespaces : input.macroNamespaces;
        const namespace = ownLocalizationValue(namespaces, name) ?? `${kind}.${name}`;
        const sources = collect(script, kind, name, kind === 'scene' ? ownLocalizationValue(input.scenePaths, name) : undefined);
        for (const [index, source] of sources.entries()) {
            source.occurrence.before = sources[index - 1]?.text;
            source.occurrence.after = sources[index + 1]?.text;
            const key = localizationEntryKey(namespace, source.lineId);
            let group = groups.get(key);
            if (!group) {
                group = { entry: { lineId: source.lineId, namespace, variants: [] }, variants: new Map() };
                groups.set(key, group);
            }
            const signature = JSON.stringify([source.kind, source.text]);
            let variant = group.variants.get(signature);
            if (!variant) {
                let hash = hashes.get(signature);
                if (!hash) { hash = localizationSourceHash(source.kind, source.text); hashes.set(signature, hash); }
                variant = { hash, kind: source.kind, occurrences: [], speakers: [], tags: [], text: source.text };
                group.variants.set(signature, variant);
            }
            variant.occurrences.push(source.occurrence);
            if (source.speaker && !variant.speakers.includes(source.speaker)) variant.speakers.push(source.speaker);
            for (const tag of source.tags) if (!variant.tags.includes(tag)) variant.tags.push(tag);
        }
    }
    return [...groups.values()].map(({ entry, variants }) => ({ ...entry, variants: [...variants.entries()].toSorted(([left], [right]) => compare(left, right)).map(([, variant]) => ({ ...variant,
        occurrences: variant.occurrences.toSorted((left, right) => compare(JSON.stringify([left.unitKind, left.unitName, left.path, left.optionIndex]), JSON.stringify([right.unitKind, right.unitName, right.path, right.optionIndex]))),
        speakers: variant.speakers.toSorted(compare), tags: variant.tags.toSorted(compare),
    })) }));
}

function collect(script: BaseCommand[], unitKind: 'macro' | 'scene', unitName: string, sourcePath?: string): Source[] {
    const output: Source[] = [];
    const work: { command: BaseCommand; path: Address }[] = script.map((command, index) => ({ command, path: { segment: index } })).toReversed();
    const append = (source: Omit<Source, 'occurrence'>, path: Address, optionIndex?: number) => {
        output.push({ ...source, occurrence: { optionIndex, path: materialize(path), sourcePath, unitKind, unitName } });
    };
    while (work.length > 0) {
        const { command, path } = work.pop()!;
        if (!command || typeof command !== 'object') continue;
        if (command.type === 'dialogue' && typeof command.lineId === 'string' && command.lineId.trim() && typeof command.text === 'string') {
            const tags = Array.isArray(command.tags) ? (command.tags as unknown[]).filter((value): value is string => typeof value === 'string') : [];
            append({ kind: 'dialogue', lineId: command.lineId, speaker: typeof command.speaker === 'string' ? command.speaker : '', tags, text: command.text }, path);
        }
        const children: { command: BaseCommand; path: Address }[] = [];
        const add = (value: unknown, collection: (number | string)[]) => {
            if (Array.isArray(value)) for (const [index, command] of (value as BaseCommand[]).entries()) children.push({ command, path: extend(path, [...collection, index]) });
        };
        if (command.type === 'choice' && Array.isArray(command.options)) {
            for (const [index, value] of (command.options as unknown[]).entries()) {
                if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
                const option = value as Record<string, unknown>;
                if (typeof option.labelId === 'string' && option.labelId.trim() && typeof option.label === 'string') append({ kind: 'choice-option', lineId: option.labelId, speaker: '', tags: [], text: option.label }, path, index);
                add(option.commands, ['options', index, 'commands']);
            }
        }
        if (command.type === 'block') add(command.commands, ['commands']);
        if (command.type === 'if') { add(command.onTrue, ['onTrue']); add(command.onFalse, ['onFalse']); }
        if (command.type === 'for' || command.type === 'while') add(command.body, ['body']);
        for (const child of children.toReversed()) work.push(child);
    }
    return output;
}

function compare(left: string, right: string): number { return left < right ? -1 : (left > right ? 1 : 0); }
function extend(path: Address, parts: (number | string)[]): Address {
    for (const segment of parts) path = { parent: path, segment };
    return path;
}
function materialize(path: Address): (number | string)[] {
    const output: (number | string)[] = [];
    for (let part: Address | undefined = path; part; part = part.parent) output.push(part.segment);
    return output.toReversed();
}
