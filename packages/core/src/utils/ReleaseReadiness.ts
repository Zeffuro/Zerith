import type { CompiledContentManifest, GameManifest, LocaleBundle, SceneFile, Script } from '../types';

import { CURRENT_SAVE_SCHEMA_VERSION } from '../runtime/saveSchemaVersion';
import { BackgroundAssetMoveSchema, backgroundMoveImagePaths } from '../schemas/backgroundAssetMoveSchema';
import { ContentSchemaVersionSchema, LEGACY_CONTENT_SCHEMA_VERSION } from '../schemas/contentVersionSchemas';
import { LocaleResourceProfilesSchema, parseLocaleBundle } from '../schemas/localizationSchemas';
import { collectDependencyPaths, collectLocaleResourceDependencies } from './ContentCompiler';
import { collectProjectFindings, sceneSource } from './releaseProjectFindings';
import { analyzeStoryGraph } from './StoryGraph';

export { collectDuplicateLineIds, inspectSavedRoutes, inspectVoiceMatching, toInspectableScript } from './ProjectInspection';

export const EXPORT_RECEIPT_FILE = 'export-receipt.json';

export type ExportFileHash = { hash: string; size: number };

export type ReleaseFinding = {
    message: string;
    severity: 'error' | 'warning';
    source: string;
};

export type ReleaseReadiness = {
    compilerVersion: number;
    contentSchemaVersion: number;
    findings: ReleaseFinding[];
    locales: string[];
    projectId?: string;
};

export function assertReceiptPathAvailable(path: string): void {
    const root = path.split('/', 1)[0].toLowerCase();
    if (root === EXPORT_RECEIPT_FILE) throw new Error(`Project path conflicts with player output: ${path}`);
    if (path === '__proto__') throw new Error(`Project path cannot be packaged: ${path}`);
}

export function assertReleaseReady(report: ReleaseReadiness): void {
    const errors = report.findings.filter(finding => finding.severity === 'error');
    if (errors.length > 0) throw new Error(errors.map(finding => formatReleaseFinding(finding)).join('\n'));
}

export function collectReleaseReadiness(
    manifest: GameManifest,
    scenes: Record<string, SceneFile | Script>,
    compiled: CompiledContentManifest,
    projectFiles: readonly string[],
    content: { locales: Record<string, LocaleBundle>; macros: Record<string, Script> },
): ReleaseReadiness {
    const inventory = new Set(projectFiles);
    const findings: ReleaseFinding[] = [];
    const scripts = Object.assign(Object.create(null) as Record<string, Script>, Object.fromEntries(
        Object.entries(scenes).map(([name, scene]) => [name, Array.isArray(scene) ? scene : scene.commands]),
    ));
    const moveError = backgroundMoveIssue(manifest, scripts, inventory);
    if (moveError) findings.push({ message: moveError, severity: 'error', source: 'game.json#backgroundAssetMove' });
    const startScene = manifest.startScene ?? 'intro';
    if ((Object.keys(scripts).length > 0 || manifest.startScene !== undefined) && !Object.hasOwn(scripts, startScene)) {
        findings.push({ message: `Start scene '${startScene}' is not defined.`, severity: 'error', source: 'game.json#startScene' });
    }
    const graph = analyzeStoryGraph(scripts, { startScene });
    for (const issue of graph.issues) {
        if (issue.code === 'unreachable_scene' || issue.code === 'missing_start_scene') continue;
        findings.push({
            message: `${issue.message} (command path ${issue.path.join('.')})`,
            severity: issue.code === 'missing_scene' ? 'error' : 'warning',
            source: sceneSource(manifest, issue.sceneName),
        });
    }
    for (const [name, dependencies] of Object.entries(compiled.assets.byScene)) {
        addMissingAssets(collectDependencyPaths(dependencies), sceneSource(manifest, name), 'error', inventory, findings);
    }
    addMissingAssets(collectDependencyPaths(compiled.assets.global), 'game.json', 'warning', inventory, findings);
    addMissingAssets(collectDependencyPaths(collectLocaleResourceDependencies(manifest)), 'game.json#localization.profiles', 'error', inventory, findings);
    const projectFindings = collectProjectFindings(manifest, scenes, scripts, content.macros, content.locales, projectFiles, graph.issues);
    const unique = new Map([...findings, ...projectFindings].map(finding => [JSON.stringify(finding), finding]));
    const ordered = [...unique.values()].toSorted((left, right) =>
        compare(left.severity, right.severity) || compare(left.source, right.source) || compare(left.message, right.message));
    return {
        compilerVersion: compiled.compilerVersion,
        contentSchemaVersion: compiled.contentSchemaVersion ?? LEGACY_CONTENT_SCHEMA_VERSION,
        findings: ordered,
        locales: Object.keys(manifest.localization?.locales ?? {}).toSorted(compare),
        projectId: typeof manifest.id === 'string' ? manifest.id : undefined,
    };
}

export function createExportReceipt(
    report: ReleaseReadiness,
    target: { base: string; cachePolicy: 'hashed' | 'none'; playerVersion?: string; profile: string },
    sourceFiles: string[],
    hashes: Readonly<Record<string, ExportFileHash>>,
) {
    const sourceSet = new Set(sourceFiles);
    const artifactFiles = Object.keys(hashes).toSorted(compare).map(path => ({ path, ...hashes[path] }));
    return {
        artifactFiles,
        base: withoutCredentials(target.base),
        cachePolicy: target.cachePolicy,
        compilerVersion: report.compilerVersion,
        contentSchemaVersion: report.contentSchemaVersion,
        formatVersion: 1,
        hashAlgorithm: 'sha256',
        locales: report.locales,
        playerVersion: target.playerVersion,
        profile: target.profile,
        projectId: report.projectId,
        saveSchemaVersions: { current: CURRENT_SAVE_SCHEMA_VERSION, minimum: 0 },
        sourceFiles: artifactFiles.filter(file => sourceSet.has(file.path)),
    };
}

export function formatReleaseFinding(finding: ReleaseFinding): string {
    return `${finding.source}: ${finding.message}`;
}

export function releaseLocaleReadError(path: string, locale: string): Error {
    return new Error(`${path.replace(/^\/+/u, '')}: Could not read locale '${locale}' as JSON.`);
}

export function validateReleaseContent(manifest: GameManifest, locales: Record<string, LocaleBundle>): Record<string, LocaleBundle> {
    if (!ContentSchemaVersionSchema.optional().safeParse(manifest.schemaVersion).success) {
        throw new Error('game.json#schemaVersion: Unsupported content schema version.');
    }
    const profiles = LocaleResourceProfilesSchema.safeParse(manifest.localization?.profiles ?? {});
    if (!profiles.success) {
        const issue = profiles.error.issues[0];
        const location = ['localization', 'profiles', ...issue.path].join('.');
        throw new Error(`game.json#${location}: Invalid locale resource profiles. ${issue.message}`);
    }
    return Object.fromEntries(Object.keys(locales).toSorted().map(locale => {
        const result = parseLocaleBundle(locales[locale]);
        if (result.success) return [locale, result.data];
        const origin = manifest.localization?.locales?.[locale];
        const source = typeof origin === 'string' ? origin.replace(/^\/+/, '') : `game.json#localization.locales.${locale}`;
        throw new Error(`${source}: ${result.error}`);
    }));
}

function addMissingAssets(
    paths: string[], source: string, severity: ReleaseFinding['severity'],
    inventory: ReadonlySet<string>, findings: ReleaseFinding[],
): void {
    for (const reference of new Set(paths)) {
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/iu.test(reference) || reference.includes('${')) continue;
        const path = localAssetPath(reference);
        if (path && inventory.has(path)) continue;
        findings.push({ message: `Missing project asset: ${reference}`, severity, source });
    }
}

function backgroundMoveIssue(manifest: GameManifest, scripts: Record<string, Script>, inventory: ReadonlySet<string>): string | undefined {
    if (!Object.hasOwn(manifest, 'backgroundAssetMove')) return;
    const parsed = BackgroundAssetMoveSchema.safeParse(manifest.backgroundAssetMove);
    if (!parsed.success) return 'Invalid background move record.';
    const move = parsed.data;
    if (move.version === 1 && Object.keys(scripts).length !== 1) return 'Background save migration requires a single-scene project.';
    const imagePaths = backgroundMoveImagePaths(move, manifest.localization);
    if (!imagePaths) return 'The background move has an invalid localized image mapping.';
    const script = scripts[move.scene];
    const command = script?.[move.commandIndex];
    if (command?.type !== 'background' || command.assetUrl !== move.to) return 'The recorded command must use the renamed background.';
    if (!inventory.has(move.to.slice(1))) return 'The renamed background file is missing.';
    if ([...imagePaths].some(path => !inventory.has(path.slice(1)))) return 'A localized background file for the move is missing.';
    const oldPath = move.from.slice(1).toLowerCase();
    if ([...inventory].some(path => path.toLowerCase() === oldPath)) return 'The previous background path is occupied.';
}

function compare(left: string, right: string): number {
    return left < right ? -1 : (left === right ? 0 : 1);
}

function localAssetPath(reference: string): string | undefined {
    try {
        const segments: string[] = [];
        for (const part of decodeURIComponent(reference.split(/[?#]/u, 1)[0]).replaceAll('\\', '/').split('/')) {
            if (!part || part === '.') continue;
            if (part !== '..') {
                segments.push(part);
                continue;
            }
            if (segments.length === 0) return;
            segments.pop();
        }
        return segments.join('/');
    } catch {
        return;
    }
}

function withoutCredentials(base: string): string {
    if (!/^https?:\/\//iu.test(base)) return base;
    const url = new URL(base);
    if (!url.username && !url.password) return base;
    url.username = '';
    url.password = '';
    return url.href;
}
