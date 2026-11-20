import type { GameManifest, Script } from '@zeffuro/zerith-core/types';

import { admitSavedCatalog, normalizeDialogueVoiceAttachment } from '@zeffuro/zerith-core';
import { dialogueCueAssets } from '@zeffuro/zerith-core/utils/ContentCompiler';
import { resolveLocalizedText } from '@zeffuro/zerith-core/utils/Localization';

import type { fsReadDirectory } from './fs';
import type { ProjectValidationLocaleReport, ProjectValidationScene } from './projectValidationReport';
import type { ReachableChoiceTraversal, ReachedTraversalCommand, TraversalAddress } from './reachableChoiceTraversal';

import { analyzeReachableChoices } from './reachableChoiceTraversal';

export type ProjectValidationReachability =
    | { assetCoverage: 'checked' | 'incomplete'; issues: readonly ProjectValidationReachabilityIssue[];
        status: 'analyzed'; traversal: ReachableChoiceTraversal }
    | { reason: string; startScene: string; status: 'unavailable' };

export type ProjectValidationReachabilityIssue = { address: TraversalAddress; command: ReachedTraversalCommand } & (
    | { assetUrl: string; kind: 'missing-local-asset' }
    | { kind: 'missing-translation'; lineId: string; locale: string; namespace: string }
);

type AuthoredAsset = 'unverified' | { assetUrl: string; fieldPath: (number | string)[] } | undefined;

type ReachabilityInput = {
    localeReports: readonly ProjectValidationLocaleReport[];
    macros: Record<string, Script>;
    manifest: GameManifest;
    projectPath: string;
    readDirectory?: typeof fsReadDirectory;
    scenes: readonly ProjectValidationScene[];
    sourceError?: string;
};

export async function createProjectValidationReachability({
    localeReports, macros, manifest, projectPath, readDirectory, scenes, sourceError,
}: ReachabilityInput): Promise<ProjectValidationReachability> {
    const startScene = manifest.startScene ?? 'intro';
    const unavailable = (reason: string): ProjectValidationReachability => ({ reason, startScene, status: 'unavailable' });
    if (sourceError) return unavailable(sourceError);
    if (declaresRuntimePlugins(manifest)) return unavailable('Declared runtime plugins can change command behavior.');

    let catalog: ReturnType<typeof admitSavedCatalog>;
    try {
        catalog = admitSavedCatalog(Object.fromEntries(scenes.map(({ commands, sceneName }) => [sceneName, commands])), macros);
    } catch (error) {
        return unavailable(`Player could not validate the saved scenes and macros. ${error instanceof Error ? error.message : String(error)}`);
    }

    const traversal = analyzeReachableChoices({
        scenes: scenes.map(({ sceneName }) => ({ commands: catalog[sceneName], sceneName })),
        startScene,
    });
    const namespaces = new Map(scenes.map(({ localeNamespace, sceneName }) => [sceneName, localeNamespace?.trim() || `scene.${sceneName}`]));
    const locales = localeReports.filter(locale => locale.status === 'ok');
    const issues: ProjectValidationReachabilityIssue[] = [];
    const lookupAsset = createLocalAssetLookup(projectPath, readDirectory);
    let assetCoverage: 'checked' | 'incomplete' = 'checked';
    for (const command of traversal.reachedCommands) {
        const source = readCommand(catalog[command.address.unit.name], command.address.path);
        if (!source) continue;
        const namespace = namespaces.get(command.address.unit.name)!;
        for (const { lineId, path } of localizationSites(source, command.address.path)) {
            for (const { bundle, locale } of locales) {
                if (resolveLocalizedText(bundle, lineId, { namespace }) === undefined) {
                    issues.push({ address: { path, unit: command.address.unit }, command, kind: 'missing-translation', lineId, locale, namespace });
                }
            }
        }
        const assets = [authoredAsset(source)];
        if (source.type === 'dialogue') {
            for (const { assetUrl, index } of dialogueCueAssets(source.presentation)) {
                assets.push(localAsset(assetUrl, ['presentation', 'cues', index, 'effect', 'assetUrl'], true));
            }
        }
        for (const asset of assets) {
            if (asset === 'unverified') { assetCoverage = 'incomplete'; continue; }
            if (!asset) continue;
            const exists = await lookupAsset(asset.assetUrl);
            if (exists === undefined) assetCoverage = 'incomplete';
            else if (!exists) {
                const address = { path: [...command.address.path, ...asset.fieldPath], unit: command.address.unit };
                issues.push({ address, assetUrl: asset.assetUrl, command, kind: 'missing-local-asset' });
            }
        }
    }
    return { assetCoverage, issues, status: 'analyzed', traversal };
}

function authoredAsset(source: Record<string, unknown>): AuthoredAsset {
    let candidate: unknown;
    let fieldPath = ['assetUrl'];
    switch (source.type) {
        case 'background':
        case 'sfx': {
            candidate = source.assetUrl;
            break;
        }
        case 'bgm': {
            if (source.action === 'play') candidate = source.assetUrl;
            break;
        }
        case 'dialogue': {
            candidate = normalizeDialogueVoiceAttachment(source.voice)?.assetUrl;
            fieldPath = typeof source.voice === 'string' ? ['voice'] : ['voice', 'assetUrl'];
            break;
        }
        case 'sprite': {
            if (source.action === 'animate' || source.action === 'pose' || (source.action === 'show' && source.pose)) return 'unverified';
            if (source.action === 'show') candidate = source.assetUrl;
            break;
        }
        default: {
            return;
        }
    }

    return localAsset(candidate, fieldPath, source.type === 'sfx' || source.type === 'bgm');
}

function createLocalAssetLookup(projectPath: string, readDirectory?: typeof fsReadDirectory) {
    type Entry = Awaited<ReturnType<typeof fsReadDirectory>>[number];
    const directories = new Map<string, Map<string, Entry> | undefined>();
    const root = projectPath.replace(/\/+$/u, '');
    const maxDirectories = 256;
    let entriesRemaining = 50_000;

    return async (assetUrl: string): Promise<boolean | undefined> => {
        if (!readDirectory) return;
        let path = root;
        const segments = assetUrl.slice(1).split('/');
        if (segments.length > 32) return;
        for (const [index, segment] of segments.entries()) {
            if (!directories.has(path)) {
                if (directories.size >= maxDirectories) return;
                let entries: Entry[] | undefined;
                try { entries = await readDirectory(path); } catch { /* The directory is unverified. */ }
                if (entries && entries.length <= entriesRemaining) {
                    entriesRemaining -= entries.length;
                    directories.set(path, new Map(entries.map(entry => [entry.name, entry])));
                } else directories.set(path, undefined);
            }
            const entries = directories.get(path);
            if (!entries) return;
            const entry = entries.get(segment);
            if (!entry || (!entry.isDirectory && !entry.isFile && !entry.isSymlink)) return false;
            if (entry.isSymlink) return;
            if (index === segments.length - 1) return entry.isFile;
            if (!entry.isDirectory) return false;
            path += `/${segment}`;
        }
    };
}

function declaresRuntimePlugins(manifest: GameManifest): boolean {
    return ['plugins', 'runtimePlugins'].some(key => {
        const value: unknown = Object.getOwnPropertyDescriptor(manifest, key)?.value;
        return value !== undefined && value !== null && value !== false
            && (typeof value === 'object' ? Object.keys(value).length > 0 : Boolean(value));
    });
}

function localAsset(candidate: unknown, fieldPath: (number | string)[], cue: boolean): AuthoredAsset {
    if (typeof candidate !== 'string' || !candidate || /^(?:(?:[a-z][a-z+.-]*:)?\/\/|data:)/iu.test(candidate)) return;
    if (candidate !== candidate.trim() || /[\\%?#$<>{}]/u.test(candidate)
        || [...candidate].some(character => character < ' ' || character === '\u007F')) return 'unverified';
    const path = cue ? candidate.replace(/:[^:/]+$/u, '') : candidate;
    const segments = path.replace(/^\//u, '').split('/').filter(segment => segment !== '.');
    if (segments.length === 0 || segments.some(segment => !segment || segment === '..' || segment.includes(':'))) return 'unverified';
    return { assetUrl: `/${segments.join('/')}`, fieldPath };
}

function localizationSites(source: Record<string, unknown>, path: TraversalAddress['path']) {
    if (source.type === 'dialogue' && typeof source.lineId === 'string' && source.lineId.trim()) {
        return [{ lineId: source.lineId, path }];
    }
    if (source.type === 'choice' && Array.isArray(source.options)) {
        const options = source.options as { labelId?: string }[];
        return options.flatMap(({ labelId }, index) => labelId?.trim()
            ? [{ lineId: labelId, path: [...path, 'options', index] }]
            : []);
    }
    return [];
}

function readCommand(commands: readonly unknown[], path: readonly (number | string)[]): Record<string, unknown> | undefined {
    let value: unknown = commands;
    for (const key of path) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return;
        value = Object.getOwnPropertyDescriptor(value, key)?.value;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}
