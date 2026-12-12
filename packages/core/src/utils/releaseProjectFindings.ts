import type { GameManifest, LocaleBundle, SceneFile, Script, StoryGraphIssue, TextLocalizationReference } from '../types';
import type { ReleaseFinding } from './ReleaseReadiness';

import { commandChildKeys } from '../source/commandStructure';
import { readVoiceConvention, voiceConventionSourceUnits } from '../source/voiceConvention';
import { collectDialogueBacklogEntries } from './Backlog';
import { collectTextLocalizationReferences, localizationSourceHash, recognizedLocalizationSourceHash, validateLocalizationCoverage } from './Localization';
import { collectDuplicateLineIds, inspectSavedRoutes, inspectVoiceMatching, toInspectableScript } from './ProjectInspection';

type LocatedText = { source: string } & TextLocalizationReference;
type SourceUnit = { commands: Script; kind: 'macro' | 'scene'; name: string; namespace: string; source: string };
const graphBranches = new Map([['body', 3], ['commands', 0], ['onFalse', 1], ['onTrue', 2], ['options', 4]]);

export function collectProjectFindings(
    manifest: GameManifest,
    scenes: Record<string, SceneFile | Script>,
    scripts: Record<string, Script>,
    macros: Record<string, Script>,
    locales: Record<string, LocaleBundle>,
    inventory: readonly string[],
    staticIssues: readonly StoryGraphIssue[],
): ReleaseFinding[] {
    const units = createUnits(manifest, scenes, scripts, macros);
    const findings: ReleaseFinding[] = [];
    const references: LocatedText[] = [];
    const backlog = units.flatMap(unit => {
        const { commands, namespace, source } = unit;
        for (const reference of collectTextLocalizationReferences(commands, { namespace })) {
            references.push({ ...reference, source: commandLocation(source, reference.path) });
        }
        return collectDialogueBacklogEntries(commands, { includeHidden: true, namespace, sceneName: source }).map(entry => {
            if (!entry.lineId?.trim()) findings.push(warning(commandLocation(source, entry.path), 'Dialogue has no stable line ID.'));
            return entry;
        });
    });
    for (const duplicate of collectDuplicateLineIds(backlog)) {
        for (const entry of duplicate.entries) {
            findings.push(warning(commandLocation(entry.sceneName!, entry.path), `Duplicate dialogue line ID ${duplicate.namespace}:${duplicate.lineId}.`));
        }
    }
    for (const [locale, bundle] of Object.entries(locales)) {
        addTranslationFindings(findings, manifest, locale, bundle, references);
    }
    const macroNames = new Set(units.filter(unit => unit.kind === 'macro').map(unit => unit.name));
    for (const unit of units) addMacroFindings(findings, unit, scripts, macroNames);
    addRouteFindings(findings, manifest, scripts, macros, staticIssues);
    addVoiceFindings(findings, manifest, units, inventory);
    return findings;
}

export function sceneSource(manifest: GameManifest, name: string): string {
    return sourceLocation(own(manifest.scenes, name), `scenes.${name}`);
}

function addMacroFindings(findings: ReleaseFinding[], unit: SourceUnit, scripts: Record<string, Script>, macroNames: ReadonlySet<string>): void {
    const visit = (commands: Script, parent: (number | string)[]) => {
        for (const [index, command] of commands.entries()) {
            const path = [...parent, index];
            if (command.type === 'call' && typeof command.name === 'string' && command.name && !macroNames.has(command.name)) {
                findings.push(warning(commandLocation(unit.source, path), `Macro '${command.name}' is not defined in saved content.`));
            }
            if (unit.kind === 'macro' && command.type === 'jump' && typeof command.to === 'string'
                && command.to && !Object.hasOwn(scripts, command.to)) {
                findings.push(warning(commandLocation(unit.source, path), `Macro '${unit.name}' jumps to missing scene '${command.to}'.`));
            }
            for (const key of commandChildKeys(command.type)) {
                if (Array.isArray(command[key])) visit(command[key] as Script, [...path, key]);
            }
            if (command.type !== 'choice' || !Array.isArray(command.options)) continue;
            for (const [option, value] of command.options.entries()) {
                const children = own(value, 'commands');
                if (Array.isArray(children)) visit(children as Script, [...path, 'options', option, 'commands']);
            }
        }
    };
    visit(unit.commands, []);
}

function addRouteFindings(findings: ReleaseFinding[], manifest: GameManifest, scripts: Record<string, Script>, macros: Record<string, Script>, staticIssues: readonly StoryGraphIssue[]): void {
    if (!Object.hasOwn(scripts, manifest.startScene ?? 'intro')) return;
    const inspection = inspectSavedRoutes(manifest, scripts, macros, 'release');
    if (inspection.status === 'unavailable') {
        findings.push(warning('game.json', `Story route coverage unavailable. ${inspection.reason}`));
        return;
    }
    const { traversal } = inspection;
    const reported = new Set(staticIssues.filter(issue => issue.code === 'missing_label').map(issue => JSON.stringify([issue.sceneName, issue.path, issue.label])));
    for (const reference of traversal.brokenReferences) {
        const command = reference.command;
        if (command && reference.kind === 'missing-label') {
            const { address, executionScene } = command;
            const source = sceneSource(manifest, address.unit.name);
            const key = JSON.stringify([address.unit.name, graphCommandPath(address.path), reference.target]);
            if (executionScene !== address.unit.name || !reported.has(key)) {
                findings.push(warning(commandLocation(source, address.path), `Route targets missing label '${reference.target}' in scene '${executionScene}'.`));
            }
        }
    }
    if (!traversal.complete) {
        findings.push(warning('game.json#startScene', `Story route coverage is incomplete from '${traversal.startScene}'.`));
        return;
    }
    for (const choice of traversal.choices) {
        if (choice.coverage === 'unreachable') {
            findings.push(warning(commandLocation(sceneSource(manifest, choice.address.unit.name), choice.address.path), 'Choice is unreachable from the start scene.'));
        }
    }
    for (const label of traversal.labels) {
        if (label.coverage === 'unreachable') {
            findings.push(warning(commandLocation(sceneSource(manifest, label.address.unit.name), label.address.path), `Label '${label.name}' is unreachable from the start scene.`));
        }
    }
    const reachedScenes = new Set([traversal.startScene, ...traversal.reachedCommands.map(command => command.executionScene)]);
    for (const stop of traversal.stops) if (stop.kind === 'end') reachedScenes.add(stop.executionScene);
    for (const name of Object.keys(scripts)) {
        if (!reachedScenes.has(name)) findings.push(warning(sceneSource(manifest, name), `Scene '${name}' is unreachable from the start scene.`));
    }
}

function addTranslationFindings(
    findings: ReleaseFinding[], manifest: GameManifest, locale: string, bundle: LocaleBundle, references: LocatedText[],
): void {
    const coverage = validateLocalizationCoverage(bundle, references);
    const source = sourceLocation(own(manifest.localization?.locales, locale), `localization.locales.${locale}`);
    for (const reference of coverage.missing as LocatedText[]) {
        findings.push(warning(reference.source, `Locale '${locale}' is missing ${reference.namespace}:${reference.lineId}.`));
    }
    for (const { lineId, namespace } of coverage.unused) {
        findings.push(warning(source, `Locale '${locale}' has unused entry ${namespace}:${lineId}.`));
    }
    const reviewed = new Map<string, { hashes: Set<string>; reference: LocatedText; saved: string }>();
    for (const reference of references) {
        const { kind, lineId, namespace, text } = reference;
        if (namespace === undefined || !Object.hasOwn(own(bundle.namespaces, namespace) ?? {}, lineId)) continue;
        const saved = own(own(bundle.sourceHashes, namespace), lineId);
        if (!recognizedLocalizationSourceHash(saved)) continue;
        const key = JSON.stringify([namespace, lineId]);
        const group = reviewed.get(key) ?? { hashes: new Set<string>(), reference, saved };
        group.hashes.add(localizationSourceHash(kind ?? 'dialogue', text));
        reviewed.set(key, group);
    }
    for (const { hashes, reference, saved } of reviewed.values()) {
        const { lineId, namespace } = reference;
        if (hashes.size === 1 && !hashes.has(saved)) {
            findings.push(warning(reference.source, `Locale '${locale}' needs review for ${namespace}:${lineId}.`));
        }
    }
}

function addVoiceFindings(findings: ReleaseFinding[], manifest: GameManifest, units: SourceUnit[], inventory: readonly string[]): void {
    const config = readVoiceConvention(manifest.voiceMatching);
    if (!config) return;
    const unitSources = new Map(units.map(unit => [JSON.stringify([unit.kind, unit.name]), unit.source]));
    const sources = voiceConventionSourceUnits({
        macroNamespaces: manifest.localization?.macroNamespaces,
        macros: Object.fromEntries(units.filter(unit => unit.kind === 'macro').map(unit => [unit.name, unit.commands])),
        sceneNamespaces: Object.fromEntries(units.filter(unit => unit.kind === 'scene').map(unit => [unit.name, unit.namespace])),
        scenes: Object.fromEntries(units.filter(unit => unit.kind === 'scene').map(unit => [unit.name, unit.commands])),
    });
    const entries = inspectVoiceMatching(config, sources, inventory);
    if (!entries) {
        findings.push(warning('game.json#voiceMatching', 'Automatic voice matching could not be checked.'));
        return;
    }
    for (const entry of entries) {
        const source = unitSources.get(JSON.stringify([entry.unit.kind, entry.unit.name]))!;
        const preview = entry.lineId ? ` for '${entry.lineId}'` : '';
        const detail = 'candidate' in entry ? `: ${entry.candidate}` : '';
        findings.push(warning(commandLocation(source, entry.path), `Automatic voice match is ${entry.status}${preview}${detail}.`));
    }
}

function commandLocation(source: string, path: readonly (number | string)[]): string {
    return `${source}${source.includes('#') ? '/' : '#'}${path.join('/')}`;
}

function createUnits(manifest: GameManifest, scenes: Record<string, SceneFile | Script>, scripts: Record<string, Script>, macros: Record<string, Script>): SourceUnit[] {
    const macroFile = typeof manifest.macros === 'string' ? manifest.macros.replace(/^\/+/u, '') : undefined;
    return [
        ...Object.entries(scripts).map(([name, commands]): SourceUnit => {
            const scene = scenes[name];
            const location = sceneSource(manifest, name);
            const source = Array.isArray(scene) || /\.zerith(?:[?#].*)?$/iu.test(location) ? location : commandLocation(location, ['commands']);
            return { commands: toInspectableScript(commands), kind: 'scene', name, namespace: namespaceOrDefault(own(scene, 'localeNamespace'), `scene.${name}`),
                source };
        }),
        ...Object.entries(macros).filter(([name, commands]) => !name.startsWith('$') && Array.isArray(commands)).map(([name, commands]): SourceUnit => ({
            commands: toInspectableScript(commands), kind: 'macro', name,
            namespace: namespaceOrDefault(own(manifest.localization?.macroNamespaces, name), `macro.${name}`),
            source: macroFile ? `${macroFile}#${name}` : `game.json#macros.${name}`,
        })),
    ];
}

function graphCommandPath(path: readonly (number | string)[]): number[] {
    return path.flatMap((part, index) => {
        if (typeof part === 'number') return [part];
        return part === 'commands' && path[index - 2] === 'options' ? [] : [graphBranches.get(part)!];
    });
}

function namespaceOrDefault(value: unknown, fallback: string): string {
    return typeof value === 'string' ? value.trim() || fallback : fallback;
}

function own(value: unknown, key: string): unknown {
    return value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
}

function sourceLocation(value: unknown, fallback: string): string {
    return typeof value === 'string' ? value.replace(/^\/+/u, '') : `game.json#${fallback}`;
}

function warning(source: string, message: string): ReleaseFinding {
    return { message, severity: 'warning', source };
}
