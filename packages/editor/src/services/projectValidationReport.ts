import type {
    DialogueBacklogEntry,
    GameManifest,
    LocaleBundle,
    LocaleEntryReference,
    Script,
    StoryGraphAnalysis,
    TextLocalizationReference,
} from '@zeffuro/zerith-core/types';

import { GameManifestSchema, parseLocaleBundle, parseSceneFile, SchemaRegistry } from '@zeffuro/zerith-core/schemas';
import { voiceConventionSourceUnits } from '@zeffuro/zerith-core/source';
import { collectDialogueBacklogEntries } from '@zeffuro/zerith-core/utils/Backlog';
import {
    collectTextLocalizationReferences,
    validateLocalizationCoverage,
} from '@zeffuro/zerith-core/utils/Localization';
import { analyzeStoryGraph } from '@zeffuro/zerith-core/utils/StoryGraph';

import type { ProjectValidationReachability } from './projectValidationReachability';
import type { ProjectVoiceMatchingReport } from './projectValidationVoiceMatching';

import { fsReadDirectory, fsReadTextFile } from './fs';
import { ownLocalizationValue } from './localizationRecords';
import { createProjectValidationReachability } from './projectValidationReachability';
import { createProjectVoiceMatchingReport } from './projectValidationVoiceMatching';
import { isWriterScenePath, parseSceneText } from './sceneDocuments/reader';

export type ProjectValidationBacklogReport = {
    duplicateLineIds: Array<{
        entries: DialogueBacklogEntry[];
        lineId: string;
        namespace?: string;
    }>;
    entries: DialogueBacklogEntry[];
    hiddenCount: number;
    missingLineIds: DialogueBacklogEntry[];
    visibleCount: number;
    voicedCount: number;
};

export type ProjectValidationLocaleReport =
    | {
        bundle: LocaleBundle;
        locale: string;
        missing: ProjectValidationLocalizationReference[];
        path?: string;
        status: 'ok';
        unused: LocaleEntryReference[];
    }
    | {
        error: string;
        locale: string;
        path?: string;
        status: 'invalid';
    };

export type ProjectValidationLocalizationReference = {
    macroName?: string;
    sceneName: string;
    sourceFile?: string;
    sourceJsonPath?: string[];
} & TextLocalizationReference;

export type ProjectValidationReport = {
    backlog: ProjectValidationBacklogReport;
    graph: StoryGraphAnalysis;
    localization: {
        defaultLocale?: string;
        localeReports: ProjectValidationLocaleReport[];
        referenceCount: number;
        references: ProjectValidationLocalizationReference[];
    };
    manifest: GameManifest;
    manifestPath: string;
    projectPath: string;
    reachability: ProjectValidationReachability;
    scenes: ProjectValidationScene[];
    voiceMatching?: ProjectVoiceMatchingReport;
};

export type ProjectValidationScene = {
    commandJsonPath?: readonly string[];
    commands: Script;
    localeNamespace?: string;
    path?: string;
    sceneName: string;
};

type ProjectValidationDependencies = {
    readDirectory?: typeof fsReadDirectory;
    readTextFile: (path: string) => Promise<string>;
};

const defaultDependencies: ProjectValidationDependencies = {
    readDirectory: fsReadDirectory,
    readTextFile: fsReadTextFile,
};

type SavedMacros = { error?: string; file?: string; macros: Record<string, Script> };

export async function createProjectValidationReport(
    projectPath: string,
    dependencies: ProjectValidationDependencies = defaultDependencies,
): Promise<ProjectValidationReport> {
    const schemaRevision = SchemaRegistry.revision;
    const manifestPath = joinVirtualPath(projectPath, 'game.json');
    const { manifest, rawMacros, rawScenes } = await readManifest(manifestPath, dependencies);
    const [sceneResult, macroResult] = await Promise.all([
        readScenes(projectPath, rawScenes, dependencies),
        readMacros(projectPath, rawMacros, dependencies),
    ]);
    const { scenes } = sceneResult;
    const inspectable = scenes.map(scene => ({ ...scene, commands: toInspectableScript(scene.commands) }));
    const sceneScripts = Object.fromEntries(inspectable.map(scene => [scene.sceneName, scene.commands]));
    const graph = analyzeStoryGraph(sceneScripts, { startScene: manifest.startScene });
    const references = [...collectLocalizationReferences(inspectable), ...collectMacroLocalizationReferences(macroResult, manifest, manifestPath)];
    const localeReports = await readLocaleReports(projectPath, manifest, references, dependencies);
    const schemaChange = 'Command schemas changed while reading saved content.';
    const sourceError = sceneResult.error ?? macroResult.error ?? (schemaRevision === SchemaRegistry.revision ? undefined : schemaChange);
    const [reachability, voiceMatching] = await Promise.all([
        createProjectValidationReachability({
            localeReports, macros: macroResult.macros, manifest, projectPath, readDirectory: dependencies.readDirectory, scenes, sourceError,
        }),
        manifest.voiceMatching && createProjectVoiceMatchingReport({
            config: manifest.voiceMatching, macroFile: macroResult.file, projectPath, readDirectory: dependencies.readDirectory, sourceError,
            units: voiceConventionSourceUnits({ macroNamespaces: manifest.localization?.macroNamespaces, macros: macroResult.macros,
                sceneNamespaces: Object.fromEntries(scenes.map(scene => [scene.sceneName, scene.localeNamespace])),
                scenes: Object.fromEntries(scenes.map(scene => [scene.sceneName, scene.commands])) }),
        }),
    ]);

    return {
        backlog: createBacklogReport(inspectable),
        graph,
        localization: {
            defaultLocale: manifest.localization?.defaultLocale,
            localeReports,
            referenceCount: references.length,
            references,
        },
        manifest,
        manifestPath,
        projectPath,
        reachability: reachability.status === 'analyzed' && schemaRevision !== SchemaRegistry.revision
            ? { reason: schemaChange, startScene: reachability.traversal.startScene, status: 'unavailable' }
            : reachability,
        scenes,
        ...(voiceMatching && { voiceMatching: schemaRevision === SchemaRegistry.revision ? voiceMatching : { reason: schemaChange, status: 'unavailable' } }),
    };
}

function collectDuplicateLineIds(entries: DialogueBacklogEntry[]): ProjectValidationBacklogReport['duplicateLineIds'] {
    const groups = new Map<string, DialogueBacklogEntry[]>();

    for (const entry of entries) {
        const lineId = entry.lineId?.trim();
        if (!lineId) continue;
        const key = `${entry.namespace ?? ''}:${lineId}`;
        const group = groups.get(key) ?? [];
        group.push(entry);
        groups.set(key, group);
    }

    return [...groups.values()]
        .filter((group) => group.length > 1)
        .map((entries) => ({
            entries,
            lineId: entries[0]?.lineId ?? '',
            namespace: entries[0]?.namespace,
        }))
        .toSorted((left, right) => (
            (left.namespace ?? '').localeCompare(right.namespace ?? '')
            || left.lineId.localeCompare(right.lineId)
        ));
}

function collectLocalizationReferences(scenes: ProjectValidationScene[]): ProjectValidationLocalizationReference[] {
    return scenes.flatMap((scene) => (
        collectTextLocalizationReferences(scene.commands, {
            namespace: scene.localeNamespace ?? toDefaultSceneNamespace(scene.sceneName),
        }).map((reference) => ({
            ...reference,
            sceneName: scene.sceneName,
        }))
    ));
}

function collectMacroLocalizationReferences(
    { file, macros }: SavedMacros,
    manifest: GameManifest,
    manifestPath: string,
): ProjectValidationLocalizationReference[] {
    return Object.entries(macros).filter(([name]) => !name.startsWith('$')).flatMap(([name, commands]) => {
        const script = toInspectableScript(parseSceneFile(commands, { sceneName: name }).commands);
        const namespace = ownLocalizationValue(manifest.localization?.macroNamespaces, name) ?? `macro.${name}`;
        return collectTextLocalizationReferences(script, { namespace }).map(reference => ({ ...reference, macroName: name, sceneName: name,
            sourceFile: file ?? manifestPath, sourceJsonPath: [...(file ? [] : ['macros']), name, ...reference.path.map(String)] }));
    });
}

function createBacklogReport(scenes: ProjectValidationScene[]): ProjectValidationBacklogReport {
    const entries = scenes.flatMap((scene) => collectDialogueBacklogEntries(scene.commands, {
        includeHidden: true,
        namespace: scene.localeNamespace ?? toDefaultSceneNamespace(scene.sceneName),
        sceneName: scene.sceneName,
    }));
    const hiddenCount = entries.filter((entry) => entry.backlogVisibility === 'hide').length;
    const missingLineIds = entries.filter((entry) => !entry.lineId?.trim());

    return {
        duplicateLineIds: collectDuplicateLineIds(entries),
        entries,
        hiddenCount,
        missingLineIds,
        visibleCount: entries.length - hiddenCount,
        voicedCount: entries.filter((entry) => entry.voice !== undefined).length,
    };
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function isExternalPath(path: string): boolean {
    return /^(?:[a-z]+:)?\/\//iu.test(path) || path.startsWith('data:');
}

function joinVirtualPath(directoryPath: string, name: string): string {
    return `${directoryPath.replaceAll(/\/+$/gu, '')}/${name}`;
}

async function readJson<T>(path: string, dependencies: ProjectValidationDependencies): Promise<T> {
    return JSON.parse(await dependencies.readTextFile(path)) as T;
}

async function readLocaleReports(
    projectPath: string,
    manifest: GameManifest,
    references: ProjectValidationLocalizationReference[],
    dependencies: ProjectValidationDependencies,
): Promise<ProjectValidationLocaleReport[]> {
    const locales = manifest.localization?.locales ?? {};
    const reports = await Promise.all(Object.entries(locales).map(async ([locale, value]) => {
        const localePath = typeof value === 'string'
            ? resolveProjectFilePath(projectPath, value)
            : undefined;
        let candidate: unknown = value;
        if (localePath) {
            try { candidate = await readJson<unknown>(localePath, dependencies); }
            catch (error) {
                return { error: errorMessage(error), locale, path: localePath, status: 'invalid' } satisfies ProjectValidationLocaleReport;
            }
        }
        const parsed = parseLocaleBundle(candidate);

        if (!parsed.success) {
            return {
                error: parsed.error,
                locale,
                path: localePath,
                status: 'invalid',
            } satisfies ProjectValidationLocaleReport;
        }

        const coverage = validateLocalizationCoverage(parsed.data, references);
        return {
            bundle: parsed.data,
            locale,
            missing: coverage.missing as ProjectValidationLocalizationReference[],
            path: localePath,
            status: 'ok',
            unused: coverage.unused,
        } satisfies ProjectValidationLocaleReport;
    }));

    return reports.toSorted((left, right) => left.locale.localeCompare(right.locale));
}

async function readMacros(projectPath: string, rawMacros: unknown, dependencies: ProjectValidationDependencies): Promise<SavedMacros> {
    if (rawMacros === undefined) return { macros: {} };
    const file = typeof rawMacros === 'string' ? resolveProjectFilePath(projectPath, rawMacros) : undefined;
    const entries: [string, Script][] = [];
    let error: string | undefined;
    try {
        const candidate: unknown = file ? await readJson<unknown>(file, dependencies) : rawMacros;
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) throw new TypeError('Macros must be a JSON object of command arrays.');
        for (const [name, commands] of Object.entries(candidate)) {
            if (Array.isArray(commands)) entries.push([name, commands as Script]);
            else error ??= `Macro '${name}' must be a command array.`;
        }
    } catch (error_) {
        error = `Could not read saved macros: ${errorMessage(error_)}`;
    }
    return { error, file, macros: Object.fromEntries(entries) };
}

async function readManifest(
    manifestPath: string,
    dependencies: ProjectValidationDependencies,
): Promise<{ manifest: GameManifest; rawMacros?: unknown; rawScenes: NonNullable<GameManifest['scenes']> }> {
    const raw = await readJson<unknown>(manifestPath, dependencies);
    const parsed = GameManifestSchema.safeParse(raw);
    if (parsed.success) {
        const rawScenes = Object.getOwnPropertyDescriptor(raw, 'scenes')?.value as GameManifest['scenes'];
        return { manifest: parsed.data as GameManifest, rawMacros: Object.getOwnPropertyDescriptor(raw, 'macros')?.value, rawScenes: rawScenes ?? {} };
    }

    const firstIssue = parsed.error.issues[0];
    const message = firstIssue
        ? `${firstIssue.path.join('.') || 'manifest'}: ${firstIssue.message}`
        : 'Invalid manifest.';
    throw new TypeError(`Project validation could not read ${manifestPath}: ${message}`);
}

async function readScenes(
    projectPath: string,
    scenes: NonNullable<GameManifest['scenes']>,
    dependencies: ProjectValidationDependencies,
): Promise<{ error?: string; scenes: ProjectValidationScene[] }> {
    const sources = Object.entries(scenes).toSorted(([left], [right]) => left.localeCompare(right));
    const results = await Promise.allSettled(sources.map(async ([sceneName, scene]): Promise<ProjectValidationScene> => {
        const path = typeof scene === 'string'
            ? resolveProjectFilePath(projectPath, scene)
            : undefined;
        const writer = isWriterScenePath(path);
        const text = path ? await dependencies.readTextFile(path) : undefined;
        const value: unknown = text !== undefined && !writer ? JSON.parse(text) : scene;
        const parsed = path && writer ? parseSceneText(path, text!, sceneName) : parseSceneFile(value, { sceneName });
        const commandJsonPath = writer ? undefined : [...(path ? [] : ['scenes', sceneName]), ...(Array.isArray(value) ? [] : ['commands'])];

        return {
            commandJsonPath,
            commands: parsed.commands,
            localeNamespace: typeof parsed.metadata.localeNamespace === 'string'
                ? parsed.metadata.localeNamespace
                : undefined,
            path,
            sceneName,
        };
    }));

    const loaded: ProjectValidationScene[] = [];
    let error: string | undefined;
    for (const [index, result] of results.entries()) {
        if (result.status === 'fulfilled') loaded.push(result.value);
        else error ??= `Could not read saved scene '${sources[index][0]}': ${errorMessage(result.reason)}`;
    }
    return { error, scenes: loaded };
}

function resolveProjectFilePath(projectPath: string, assetPath: string): string {
    if (isExternalPath(assetPath)) return assetPath;
    return assetPath.startsWith('/')
        ? joinVirtualPath(projectPath, assetPath.slice(1))
        : joinVirtualPath(projectPath, assetPath);
}

function toDefaultSceneNamespace(sceneName: string): string {
    return `scene.${sceneName}`;
}


function toInspectableScript(commands: readonly unknown[], depth = 0): Script {
    if (depth > 64) return [];
    return commands.map(command => {
        if (!command || typeof command !== 'object' || Array.isArray(command)) return { type: '' };
        const fields = command as Record<string, unknown>;
        const inspectable: Script[number] = { ...fields, type: typeof fields.type === 'string' ? fields.type : '' };
        for (const key of ['body', 'commands', 'onFalse', 'onTrue']) {
            const children = inspectable[key];
            inspectable[key] = Array.isArray(children) ? toInspectableScript(children, depth + 1) : undefined;
        }
        if (typeof inspectable.lineId !== 'string') delete inspectable.lineId;
        if (Array.isArray(inspectable.options)) {
            inspectable.options = inspectable.options.map((option: unknown) => {
                if (!option || typeof option !== 'object' || Array.isArray(option)) return {};
                const fields = option as Record<string, unknown>;
                return { ...fields, commands: Array.isArray(fields.commands) ? toInspectableScript(fields.commands, depth + 1) : undefined };
            });
        }
        return inspectable;
    });
}
