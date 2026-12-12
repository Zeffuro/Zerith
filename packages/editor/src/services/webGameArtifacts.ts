import type {
    CharacterDefinition,
    CompiledAssetDependencies,
    CompiledContentCacheEntry,
    CompiledContentManifest,
    GameManifest,
    ItemManifestEntry,
    LocaleBundle,
    SceneFile,
    Script,
} from '@zeffuro/zerith-core';
import type { ExportFileHash, ReleaseReadiness } from '@zeffuro/zerith-core/utils/ReleaseReadiness';
import type { Zippable } from 'fflate';

import { collectCompiledContentCacheSources, collectDependencyPaths, collectLocaleResourceDependencies, compileContentManifest, mergeAssetDependencies } from '@zeffuro/zerith-core';
import { parseSceneSource } from '@zeffuro/zerith-core/source';
import { assertReceiptPathAvailable, assertReleaseReady, collectReleaseReadiness, createExportReceipt, EXPORT_RECEIPT_FILE, releaseLocaleReadError, validateReleaseContent } from '@zeffuro/zerith-core/utils/ReleaseReadiness';
import { strToU8 } from 'fflate';

import type { BrowserDesktopExportArtifactManifest } from './browserParityReport';
import type { ExportGameOptions } from './exportGame';

import { createBrowserDesktopExportArtifactManifest } from './browserParityReport';
import { fsReadBinaryFile, fsReadTextFile } from './fs';
import { walkSavedProjectEntries } from './savedProjectInventory';

declare const __ZERITH_PLAYER_VERSION__: string;

const PLAYER_TEMPLATE_FILES = import.meta.glob<string>(
    '../../../player/dist/{index.html,assets/*.js,assets/*.css,zerith-player/*.svg,zerith-player/THIRD_PARTY_NOTICES.txt}',
    {
        eager: true,
        import: 'default',
        query: '?raw',
    },
);

export type NativeProjectFile = { path: string; sha256?: string; sourcePath: string };

export type WebGameArtifacts = {
    artifactManifest: BrowserDesktopExportArtifactManifest;
    files: Record<string, Uint8Array>;
    nativeFiles: NativeProjectFile[];
    playerFileCount: number;
    projectFiles: string[];
    readiness?: ReleaseReadiness;
};

type PrepareWebGameDependencies = {
    nativeProjectFiles?: boolean;
};

type ReadProjectText = (path: string) => Promise<string> | string;

export async function checkWebRelease(gamePath: string): Promise<ReleaseReadiness> {
    const files = Object.create(null) as Zippable;
    const projectFiles = await addProjectFiles(files, gamePath, []);
    const readText = createInventoryTextReader(gamePath, new Set(projectFiles));
    const { readiness } = await compileWebProject(readText, gamePath, projectFiles);
    return readiness;
}

export async function prepareWebGameArtifacts(
    gamePath: string,
    options: ExportGameOptions = {},
    dependencies: PrepareWebGameDependencies = {},
): Promise<WebGameArtifacts> {
    const files: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
    const playerFileCount = addPlayerTemplateFiles(files, options.base ?? './');
    const nativeFiles: NativeProjectFile[] = [];
    const projectFiles = await addProjectFiles(files, gamePath, dependencies.nativeProjectFiles ? nativeFiles : undefined);
    const inventory = new Set(projectFiles);
    const textHashes = new Map<string, string>();
    const readSource = createInventoryTextReader(gamePath, inventory);
    const readText: ReadProjectText = dependencies.nativeProjectFiles
        ? async path => {
            const text = await readSource(path);
            const relative = toProjectZipPath(gamePath, path);
            if (inventory.has(relative)) {
                const hash = await sha256Hex(strToU8(text));
                if (textHashes.has(relative) && textHashes.get(relative) !== hash) throw new Error(`Export source changed during preparation: ${relative}`);
                textHashes.set(relative, hash);
            }
            return text;
        }
        : createBufferedTextReader(gamePath, files, inventory);
    const { compiled, manifest, readiness } = await compileWebProject(readText, gamePath, projectFiles);
    assertReleaseReady(readiness);
    const sourceHashes = dependencies.nativeProjectFiles ? await hashNativeSources(gamePath, projectFiles) : undefined;
    if (sourceHashes) {
        for (const [path, hash] of textHashes) {
            if (sourceHashes[path].hash !== hash) throw new Error(`Export source changed during preparation: ${path}`);
        }
        for (const file of nativeFiles) file.sha256 = sourceHashes[file.path].hash;
    }
    const cachePolicy = options.cachePolicy ?? 'hashed';
    const exported = cachePolicy === 'none'
        ? compiled
        : await attachCacheManifest(gamePath, manifest, compiled, sourceHashes ? undefined : { inventory, zipEntries: files }, sourceHashes);
    files['zerith.content.json'] = strToU8(`${JSON.stringify(exported, undefined, 2)}\n`);
    const hashes = { ...sourceHashes, ...await hashBufferedFiles(files) };
    const receipt = createExportReceipt(readiness, {
        base: options.base ?? './', cachePolicy,
        playerVersion: typeof __ZERITH_PLAYER_VERSION__ === 'string' ? __ZERITH_PLAYER_VERSION__ : undefined,
        profile: options.profile ?? 'itch-html5',
    }, projectFiles, hashes);
    files[EXPORT_RECEIPT_FILE] = strToU8(`${JSON.stringify(receipt, undefined, 2)}\n`);
    const artifactManifest = createBrowserDesktopExportArtifactManifest([...Object.keys(files), ...nativeFiles.map(file => file.path)], {
        fileHashes: { 'zerith.content.json': hashes['zerith.content.json'].hash },
        projectFiles,
    });
    return { artifactManifest, files, nativeFiles, playerFileCount, projectFiles, readiness };
}

function addPlayerTemplateFiles(zipEntries: Zippable, base: string): number {
    const templateEntries = Object.entries(PLAYER_TEMPLATE_FILES);
    if (templateEntries.length === 0) {
        throw new Error('Player template is missing. Rebuild the editor with its player template.');
    }

    let fileCount = 0;
    for (const [sourcePath, contents] of templateEntries) {
        const zipPath = toPlayerTemplateZipPath(sourcePath);
        zipEntries[zipPath] = strToU8(zipPath === 'index.html' ? rewritePlayerIndex(contents, base) : contents);
        fileCount += 1;
    }

    return fileCount;
}

async function addProjectFiles(zipEntries: Zippable, gamePath: string, nativeFiles?: NativeProjectFile[]): Promise<string[]> {
    const projectFiles: string[] = [];

    for await (const { isDirectory, isFile, path, relativePath } of walkSavedProjectEntries(gamePath)) {
        assertReceiptPathAvailable(relativePath);
        if (isDirectory || !isFile) continue;
        if (relativePath === 'index.html' || relativePath === 'zerith.content.json' || relativePath.startsWith('zerith-player/')) {
            throw new Error(`Project file conflicts with player output: ${relativePath}`);
        }
        if (nativeFiles) nativeFiles.push({ path: relativePath, sourcePath: path });
        else zipEntries[relativePath] = await fsReadBinaryFile(path);
        projectFiles.push(relativePath);
    }
    return projectFiles;
}

async function attachCacheManifest(
    gamePath: string,
    manifest: GameManifest,
    compiled: CompiledContentManifest,
    buffered: { inventory: ReadonlySet<string>; zipEntries: Zippable } | undefined,
    sourceHashes?: Record<string, ExportFileHash>,
): Promise<CompiledContentManifest> {
    const entries: Record<string, CompiledContentCacheEntry> = {};
    const sources = [
        ...collectCompiledContentCacheSources(manifest, compiled),
        { kind: 'content' as const, path: 'engine.config.json' },
    ];

    if (buffered) {
        await Promise.all(sources.map(async (source) => {
            if (entries[source.path]) return;

            const bytes = readBufferedCacheSource(gamePath, source.path, buffered.zipEntries, buffered.inventory);
            if (!bytes) return;

            entries[source.path] = {
                hash: await sha256Hex(bytes),
                kind: source.kind,
                size: bytes.byteLength,
            };
        }));
    } else {
        const { invoke } = await import('@tauri-apps/api/core');
        const localSources = sources.filter((source) => !isExternalAssetPath(source.path));
        const sourcePaths = localSources.map((source) => toProjectZipPath(gamePath, resolveProjectFilePath(gamePath, source.path)));
        const hashes = sourceHashes ?? await invoke<Record<string, ExportFileHash>>('hash_export_sources', {
            gamePath,
            paths: [...new Set(sourcePaths)],
        });
        for (const [index, source] of localSources.entries()) {
            const hash = hashes[sourcePaths[index]];
            if (hash) entries[source.path] = { hash: hash.hash, kind: source.kind, size: hash.size };
        }
    }

    return {
        ...compiled,
        cache: {
            algorithm: 'sha256',
            entries: sortCacheEntries(entries),
        },
    };
}

function cloneDependencies(dependencies: CompiledAssetDependencies): CompiledAssetDependencies {
    return {
        audio: [...dependencies.audio],
        ...(dependencies.fonts ? { fonts: [...dependencies.fonts] } : {}),
        audiosheets: [...dependencies.audiosheets],
        spritesheets: [...dependencies.spritesheets],
        textures: [...dependencies.textures],
    };
}

async function compileWebProject(
    readText: ReadProjectText,
    gamePath: string,
    projectFiles: string[],
) {
    const manifest = await readJson<GameManifest>(readText, joinVirtualPath(gamePath, 'game.json'));
    const characters = await readManifestValue<Record<string, CharacterDefinition>>(readText, gamePath, manifest.characters, {});
    const items = await readManifestValue<Record<string, ItemManifestEntry>>(readText, gamePath, manifest.items, {});
    const macros = await readManifestValue<Record<string, Script>>(readText, gamePath, manifest.macros, {});
    const scenes = await readScenes(readText, gamePath, manifest.scenes ?? {});
    const locales = await readLocales(readText, gamePath, manifest.localization?.locales ?? {});
    const releaseLocales = validateReleaseContent(manifest, locales);
    const compiled = compileContentManifest({
        characters,
        items,
        locales,
        macros,
        manifest,
        projectFiles,
        scenes,
    });
    const hydrated = await hydrateCompiledDescriptorSources(readText, gamePath, compiled, manifest, new Set(projectFiles));
    return { compiled: hydrated, manifest, readiness: collectReleaseReadiness(manifest, scenes, hydrated, projectFiles, { locales: releaseLocales, macros }) };
}

function createBufferedTextReader(gamePath: string, zipEntries: Zippable, inventory: ReadonlySet<string>): ReadProjectText {
    const decoder = new TextDecoder();
    return path => {
        const relative = toProjectZipPath(gamePath, path);
        const bytes = inventory.has(relative) ? toHashableBytes(zipEntries[relative]) : undefined;
        if (!bytes) throw new Error(`Project file is unavailable: ${relative}`);
        return decoder.decode(bytes);
    };
}

function createInventoryTextReader(gamePath: string, inventory: ReadonlySet<string>): ReadProjectText {
    return path => {
        const relative = toProjectZipPath(gamePath, path);
        if (!inventory.has(relative)) throw new Error(`Project file is unavailable: ${relative}`);
        return fsReadTextFile(path);
    };
}

async function hashBufferedFiles(files: Record<string, Uint8Array>): Promise<Record<string, ExportFileHash>> {
    const hashes = Object.create(null) as Record<string, ExportFileHash>;
    for (const [path, bytes] of Object.entries(files)) {
        hashes[path] = { hash: await sha256Hex(bytes), size: bytes.byteLength };
    }
    return hashes;
}

async function hashNativeSources(gamePath: string, paths: string[]): Promise<Record<string, ExportFileHash>> {
    const { invoke } = await import('@tauri-apps/api/core');
    const hashes = await invoke<Record<string, ExportFileHash>>('hash_export_sources', { gamePath, paths });
    for (const path of paths) {
        if (!Object.hasOwn(hashes, path)) throw new Error(`Export source disappeared: ${path}`);
    }
    return hashes;
}

async function hydrateCompiledDescriptorSources(
    readText: ReadProjectText,
    gamePath: string,
    compiled: CompiledContentManifest,
    manifest: GameManifest,
    projectFiles: ReadonlySet<string>,
): Promise<CompiledContentManifest> {
    const [audiosheetSources, spritesheetSources] = await Promise.all([
        readSheetSources(readText, gamePath, compiled.assets.all.audiosheets, 'audio'),
        readSheetSources(readText, gamePath, compiled.assets.all.spritesheets, 'texture'),
    ]);
    const required = collectLocaleResourceDependencies(manifest);
    for (const sheet of required.audiosheets) if (!isExternalAssetPath(sheet) && !audiosheetSources[sheet]) throw new Error(`game.json#localization.profiles: Locale voice descriptor is unavailable or invalid: ${sheet}`);
    for (const resource of collectDependencyPaths(hydrateDependencies(required, audiosheetSources, spritesheetSources))) {
        if (isExternalAssetPath(resource)) continue;
        const local = decodeURIComponent(resource.split(/[?#]/u, 1)[0]);
        const path = toProjectZipPath(gamePath, resolveProjectFilePath(gamePath, local));
        if (!projectFiles.has(path)) throw new Error(`game.json#localization.profiles: Locale resource is unavailable: ${resource}`);
    }
    const byScene = Object.fromEntries(
        Object.entries(compiled.assets.byScene).map(([sceneName, dependencies]) => [
            sceneName,
            hydrateDependencies(dependencies, audiosheetSources, spritesheetSources),
        ]),
    );
    const global = hydrateDependencies(compiled.assets.global, audiosheetSources, spritesheetSources);
    const all = mergeAssetDependencies(compiled.assets.all, global, ...Object.values(byScene));

    return {
        ...compiled,
        assets: {
            all,
            byScene,
            global,
        },
        scenes: Object.fromEntries(Object.entries(compiled.scenes).map(([sceneName, scene]) => {
            const dependencies = byScene[sceneName] ?? scene.dependencies;
            return [
                sceneName,
                {
                    ...scene,
                    dependencies,
                },
            ];
        })),
    };
}

function hydrateDependencies(
    dependencies: CompiledAssetDependencies,
    audiosheetSources: Record<string, string>,
    spritesheetSources: Record<string, string>,
): CompiledAssetDependencies {
    const next = cloneDependencies(dependencies);

    for (const sheetUrl of dependencies.audiosheets) {
        const source = audiosheetSources[sheetUrl];
        if (source) next.audio.push(source);
    }

    for (const sheetUrl of dependencies.spritesheets) {
        const source = spritesheetSources[sheetUrl];
        if (source) next.textures.push(source);
    }

    return {
        audio: uniqueSorted(next.audio),
        ...(next.fonts ? { fonts: uniqueSorted(next.fonts) } : {}),
        audiosheets: uniqueSorted(next.audiosheets),
        spritesheets: uniqueSorted(next.spritesheets),
        textures: uniqueSorted(next.textures),
    };
}

function isExternalAssetPath(assetPath: string): boolean {
    return /^(?:[a-z]+:)?\/\//iu.test(assetPath) || assetPath.startsWith('data:');
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function joinVirtualPath(directoryPath: string, name: string): string {
    return `${directoryPath.replaceAll(/\/+$/gu, '')}/${name}`;
}

function readBufferedCacheSource(gamePath: string, assetPath: string, zipEntries: Zippable, inventory: ReadonlySet<string>): Uint8Array | undefined {
    if (isExternalAssetPath(assetPath)) {
        return;
    }

    try {
        const path = toProjectZipPath(gamePath, resolveProjectFilePath(gamePath, assetPath));
        return inventory.has(path) ? toHashableBytes(zipEntries[path]) : undefined;
    } catch {
        return;
    }
}

async function readJson<T>(readText: ReadProjectText, path: string): Promise<T> {
    const source = await readText(path);
    return JSON.parse(source.replace(/^\uFEFF/u, '')) as T;
}

async function readLocales(
    readText: ReadProjectText,
    gamePath: string,
    locales: Record<string, LocaleBundle | string>,
): Promise<Record<string, LocaleBundle>> {
    const entries = await Promise.allSettled(Object.entries(locales).map(async ([locale, value]) => {
        if (typeof value !== 'string') return [locale, value] as const;
        const path = resolveProjectFilePath(gamePath, value);
        try { return [locale, await readJson<LocaleBundle>(readText, path)] as const; }
        catch { throw releaseLocaleReadError(value, locale); }
    }));

    return Object.fromEntries(entries.map(entry => {
        if (entry.status === 'rejected') throw entry.reason as Error;
        return entry.value;
    }));
}

async function readManifestValue<T>(readText: ReadProjectText, gamePath: string, value: string | T | undefined, fallback: T): Promise<T> {
    if (typeof value === 'string') {
        return readJson<T>(readText, resolveProjectFilePath(gamePath, value));
    }

    return value ?? fallback;
}

async function readScene(readText: ReadProjectText, gamePath: string, source: string, sceneName: string): Promise<SceneFile | Script> {
    const path = resolveProjectFilePath(gamePath, source);
    if (!/\.zerith(?:[?#].*)?$/iu.test(source)) return readJson<SceneFile | Script>(readText, path);
    const text = await readText(path);
    const result = parseSceneSource(text.replace(/^\uFEFF/u, ''), { path: source, sceneName });
    if (!result.success) {
        throw new TypeError(result.diagnostics.filter(diagnostic => diagnostic.severity === 'error')
            .map(diagnostic => `${source}:${diagnostic.span.start.line}:${diagnostic.span.start.column}: ${diagnostic.message}`).join('\n'));
    }
    return result.scene;
}

async function readScenes(
    readText: ReadProjectText,
    gamePath: string,
    scenes: Record<string, SceneFile | Script | string>,
): Promise<Record<string, SceneFile | Script>> {
    const entries = await Promise.all(Object.entries(scenes).map(async ([sceneName, scene]) => [
        sceneName,
        typeof scene === 'string'
            ? await readScene(readText, gamePath, scene, sceneName)
            : scene,
    ] as const));

    return Object.fromEntries(entries);
}

async function readSheetSources(
    readText: ReadProjectText,
    gamePath: string,
    sheetUrls: string[],
    sourceKind: 'audio' | 'texture',
): Promise<Record<string, string>> {
    const sources = Object.create(null) as Record<string, string>;

    await Promise.all(sheetUrls.map(async (sheetUrl) => {
        if (isExternalAssetPath(sheetUrl)) return;

        const descriptorPath = resolveProjectFilePath(gamePath, sheetUrl);

        try {
            const descriptor = await readJson<unknown>(readText, descriptorPath);
            let source = isRecord(descriptor) && typeof descriptor.source === 'string'
                ? descriptor.source
                : undefined;
            if (
                !source
                && sourceKind === 'texture'
                && isRecord(descriptor)
                && isRecord(descriptor.meta)
                && typeof descriptor.meta.image === 'string'
            ) {
                source = descriptor.meta.image;
            }
            if (source) {
                sources[sheetUrl] = resolveSheetSource(sheetUrl, source);
            }
        } catch {
            // External or missing descriptors are still listed as descriptor dependencies.
        }
    }));

    return sources;
}

function resolveProjectFilePath(gamePath: string, assetPath: string): string {
    if (isExternalAssetPath(assetPath)) return assetPath;
    const segments: string[] = [];
    for (const segment of assetPath.replaceAll('\\', '/').split('/')) {
        if (!segment || segment === '.') continue;
        if (segment.toLowerCase() === '.dev_docs') throw new Error('Private project files cannot be exported.');
        if (segment === '..') {
            if (segments.length === 0) throw new Error(`Project reference escapes its directory: ${assetPath}`);
            segments.pop();
        } else {
            if (segment.includes(':')) throw new Error(`Invalid project reference: ${assetPath}`);
            segments.push(segment);
        }
    }
    return joinVirtualPath(gamePath, segments.join('/'));
}

function resolveSheetSource(sheetUrl: string, source: string): string {
    if (source.startsWith('/') || isExternalAssetPath(source)) {
        return source;
    }

    const directory = sheetUrl.slice(0, Math.max(0, sheetUrl.lastIndexOf('/') + 1));
    return `${directory}${source}`;
}

function rewritePlayerIndex(contents: string, base: string): string {
    if (!/^(?:\.\/|\/(?!\/)|https?:\/\/)/iu.test(base) || /[\s<>"'`\\?#]/u.test(base)
        || [...base].some(character => character.codePointAt(0)! < 32)) {
        throw new Error('Export base must be ./, a host path, or an http(s) directory URL without whitespace, query, or fragment.');
    }
    try { new URL(base, 'https://export.invalid/'); } catch {
        throw new Error('Export base must be a valid path or http(s) URL.');
    }
    const prefix = base.endsWith('/') ? base : `${base}/`;
    const htmlPrefix = prefix.replaceAll('&', '&amp;');
    return contents.replace('<head>', `<head>\n  <meta name="zerith-base-url" content="${htmlPrefix}" />`)
        .replaceAll('./assets/', `${htmlPrefix}zerith-player/`);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
    if (!globalThis.crypto?.subtle) {
        throw new Error('Browser export requires Web Crypto support to hash compiled content.');
    }

    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
}

function sortCacheEntries(
    entries: Record<string, CompiledContentCacheEntry>,
): Record<string, CompiledContentCacheEntry> {
    return Object.fromEntries(
        Object.entries(entries)
            .toSorted(([left], [right]) => left.localeCompare(right)),
    );
}

function toHashableBytes(value: unknown): Uint8Array | undefined {
    if (value instanceof Uint8Array) return value;
    if (typeof value === 'string') return strToU8(value);

    return undefined;
}

function toPlayerTemplateZipPath(sourcePath: string): string {
    const normalizedPath = sourcePath.replaceAll('\\', '/');
    const relativePath = normalizedPath.slice(normalizedPath.lastIndexOf('/dist/') + '/dist/'.length);
    if (relativePath === 'index.html') return 'index.html';
    return relativePath.replace(/^assets\//u, 'zerith-player/');
}

function toProjectZipPath(rootPath: string, filePath: string): string {
    const normalizedRoot = rootPath.replaceAll('\\', '/').replaceAll(/\/+$/gu, '');
    const normalizedFile = filePath.replaceAll('\\', '/');
    const relativePath = normalizedFile.startsWith(`${normalizedRoot}/`)
        ? normalizedFile.slice(normalizedRoot.length + 1)
        : normalizedFile;
    return relativePath.replaceAll(/^\/+/gu, '');
}

function uniqueSorted(values: string[]): string[] {
    return [...new Set(values)].toSorted((left, right) => left.localeCompare(right));
}
