import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

import { parseSceneSource } from '@zeffuro/zerith-core/source';
import { collectLocaleResourceDependencies, compileVoiceMatching } from '@zeffuro/zerith-core/utils/ContentCompiler';
import { collectReleaseReadiness, releaseLocaleReadError, validateReleaseContent } from '@zeffuro/zerith-core/utils/ReleaseReadiness';
import { analyzeStoryGraph } from '@zeffuro/zerith-core/utils/StoryGraph';

import { projectExportFiles } from './export-paths.mjs';

const COMPILED_CONTENT_FILE = 'zerith.content.json';

export function compileGameContent(gamePath, options = {}) {
    const cachePolicy = normalizeCachePolicy(options.cachePolicy);
    const copiedFiles = options.projectFiles === undefined ? undefined : new Set(options.projectFiles);
    const projectFile = assetUrl => resolveProjectFilePath(gamePath, assetUrl, copiedFiles);
    const manifest = readJson(projectFile('game.json'));
    const characters = readManifestValue(projectFile, manifest.characters, {});
    const items = readManifestValue(projectFile, manifest.items, {});
    const macros = readManifestValue(projectFile, manifest.macros, {});
    const scenes = readScenes(projectFile, manifest.scenes ?? {});
    const locales = readLocales(projectFile, manifest.localization?.locales ?? {});
    const releaseLocales = options.onReleaseCheck && validateReleaseContent(manifest, locales);

    const graph = analyzeStoryGraph(Object.fromEntries(
        Object.entries(scenes).map(([name, scene]) => [name, normalizeSceneSource(scene).commands]),
    ), { startScene: manifest.startScene });
    const nextScenes = new Map();
    for (const edge of graph.sceneEdges) {
        const targets = nextScenes.get(edge.fromScene) ?? new Set();
        targets.add(edge.targetScene);
        nextScenes.set(edge.fromScene, targets);
    }

    const required = hydrateDescriptorSources(projectFile, collectLocaleResourceDependencies(manifest));
    for (const sheet of required.audiosheets) {
        if (/^(?:[a-z]+:)?\/\//iu.test(sheet)) continue;
        const descriptor = readAssetJson(projectFile, sheet);
        if (!isRecord(descriptor) || typeof descriptor.source !== 'string' || !descriptor.source) throw new Error(`game.json#localization.profiles: Locale voice descriptor is unavailable or invalid: ${sheet}`);
    }
    for (const resource of collectDependencyPaths(required)) {
        if (/^(?:[a-z]+:)?\/\//iu.test(resource)) continue;
        const local = decodeURIComponent(resource.split(/[?#]/u, 1)[0]);
        const file = projectFile(local);
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`game.json#localization.profiles: Locale resource is unavailable: ${resource}`);
    }
    const globalAssets = hydrateDescriptorSources(projectFile, mergeAssetDependencies(
        collectCharacterAssetDependencies(characters),
        collectItemAssetDependencies(items),
        collectLocaleResourceDependencies(manifest),
    ));
    const byScene = {};
    const sceneSummaries = {};

    for (const [sceneName, scene] of Object.entries(scenes).sort(([left], [right]) => left.localeCompare(right))) {
        const sceneSource = normalizeSceneSource(scene);
        const dependencies = hydrateDescriptorSources(
            projectFile,
            extractScriptAssetDependencies(sceneSource.commands, { macros }),
        );
        byScene[sceneName] = dependencies;
        sceneSummaries[sceneName] = {
            commandCount: sceneSource.commands.length,
            dependencies,
            ...(sceneSource.localeNamespace ? { localeNamespace: sceneSource.localeNamespace } : {}),
            ...(nextScenes.has(sceneName)
                ? { nextScenes: [...nextScenes.get(sceneName)].sort((left, right) => left.localeCompare(right)) }
                : {}),
            ...(sceneSource.schemaVersion ? { schemaVersion: sceneSource.schemaVersion } : {}),
        };
    }

    const voiceMatching = Object.hasOwn(manifest, 'voiceMatching')
        ? compileVoiceMatching({ macros, manifest, scenes }, options.projectFiles ?? Array.from(projectExportFiles(gamePath), file => file.relative))
        : undefined;
    const allAssets = mergeAssetDependencies(globalAssets, ...Object.values(byScene));
    if (voiceMatching) allAssets.audio = sortAssets(new Set([...allAssets.audio, ...voiceMatching.paths]));
    const compiled = {
        $schema: 'zerith/compiled-content',
        assets: {
            all: allAssets,
            byScene,
            global: globalAssets,
        },
        compilerVersion: 1,
        ...(manifest.schemaVersion ? { contentSchemaVersion: manifest.schemaVersion } : {}),
        ...(Object.keys(locales).length > 0 ? { locales: summarizeLocales(locales) } : {}),
        scenes: sceneSummaries,
        source: {
            ...(manifest.startScene ? { startScene: manifest.startScene } : {}),
            ...(manifest.title ? { title: manifest.title } : {}),
            ...(manifest.version ? { version: manifest.version } : {}),
        },
        ...(voiceMatching ? { voiceMatching } : {}),
    };

    if (options.onReleaseCheck) {
        options.onReleaseCheck(collectReleaseReadiness(manifest, scenes, compiled, options.projectFiles ?? [], { locales: releaseLocales, macros }));
    }
    return cachePolicy === 'none'
        ? compiled
        : attachCacheManifest(projectFile, manifest, compiled);
}

export function writeCompiledContentManifest(gamePath, outputPath, options = {}) {
    const compiled = compileGameContent(gamePath, options);
    const artifactPath = path.join(outputPath, COMPILED_CONTENT_FILE);
    fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
    fs.writeFileSync(artifactPath, `${JSON.stringify(compiled, undefined, 2)}\n`);
    return { artifactPath, compiled };
}

function addAsset(target, assetUrl) {
    const normalized = normalizeAssetUrl(assetUrl);
    if (normalized) target.add(normalized);
}

function addCacheEntry(entries, projectFile, source) {
    if (entries[source.path]) return;

    const filePath = projectFile(source.path);
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        return;
    }

    const bytes = fs.readFileSync(filePath);
    entries[source.path] = {
        hash: createHash('sha256').update(bytes).digest('hex'),
        kind: source.kind,
        size: bytes.byteLength,
    };
}

function addCacheSource(sources, sourcePath, kind) {
    const normalizedPath = normalizeProjectCachePath(sourcePath);
    if (!normalizedPath) return;

    sources.set(normalizedPath, kind);
}

function addAudioReference(assets, assetUrl) {
    const cueReference = parseCueReference(assetUrl);
    if (cueReference) {
        addAsset(assets.audiosheets, cueReference.sheetUrl);
        return;
    }

    addAsset(assets.audio, assetUrl);
}

function attachCacheManifest(projectFile, manifest, compiled) {
    const entries = {};
    for (const source of collectCacheSources(manifest, compiled)) {
        addCacheEntry(entries, projectFile, source);
    }
    addCacheEntry(entries, projectFile, { kind: 'content', path: 'engine.config.json' });

    return {
        ...compiled,
        cache: {
            algorithm: 'sha256',
            entries: sortRecord(entries),
        },
    };
}

function collectCacheSources(manifest, compiled) {
    const sources = new Map();

    addCacheSource(sources, 'game.json', 'content');
    addCacheSource(sources, manifest.characters, 'content');
    addCacheSource(sources, manifest.items, 'content');
    addCacheSource(sources, manifest.macros, 'content');

    for (const scene of Object.values(isRecord(manifest.scenes) ? manifest.scenes : {})) {
        if (typeof scene === 'string') {
            addCacheSource(sources, scene, 'content');
        }
    }

    const locales = isRecord(manifest.localization) && isRecord(manifest.localization.locales)
        ? manifest.localization.locales
        : {};
    for (const locale of Object.values(locales)) {
        if (typeof locale === 'string') {
            addCacheSource(sources, locale, 'content');
        }
    }

    for (const assetPath of collectDependencyPaths(compiled.assets.all)) {
        addCacheSource(sources, assetPath, 'asset');
    }

    return [...sources.entries()]
        .map(([sourcePath, kind]) => ({ kind, path: sourcePath }))
        .sort((left, right) => left.path.localeCompare(right.path) || left.kind.localeCompare(right.kind));
}

function collectDependencyPaths(dependencies) {
    return [
        ...dependencies.audio,
        ...dependencies.fonts ?? [],
        ...dependencies.audiosheets,
        ...dependencies.spritesheets,
        ...dependencies.textures,
    ];
}

function addSpriteReference(assets, assetUrl) {
    const cueReference = parseCueReference(assetUrl);
    if (cueReference && looksLikeFileAsset(cueReference.sheetUrl)) {
        addAsset(assets.spritesheets, cueReference.sheetUrl);
        return;
    }

    if (!cueReference) {
        addAsset(assets.textures, assetUrl);
    }
}

function addVoiceReference(assets, voice) {
    if (typeof voice === 'string') {
        addAudioReference(assets, voice);
        return;
    }

    if (!isRecord(voice)) return;

    const assetUrl = typeof voice.assetUrl === 'string' ? voice.assetUrl : undefined;
    const cue = typeof voice.cue === 'string' ? voice.cue : undefined;
    addAudioReference(assets, assetUrl && cue ? `${assetUrl}:${cue}` : assetUrl);
}

function collectCharacterAssetDependencies(characters) {
    const assets = createMutableAssetDependencies();

    for (const character of Object.values(isRecord(characters) ? characters : {})) {
        if (!isRecord(character)) continue;
        addAsset(assets.textures, character.portraitUrl);
        addAsset(assets.audio, character.blipUrl);
        if (isRecord(character.spritesheet)) {
            addAsset(assets.spritesheets, character.spritesheet.atlasUrl);
        }
    }

    return freezeAssetDependencies(assets);
}

function collectItemAssetDependencies(items) {
    const assets = createMutableAssetDependencies();

    for (const item of Object.values(isRecord(items) ? items : {})) {
        if (isRecord(item)) {
            addAsset(assets.textures, item.imageUrl);
        }
    }

    return freezeAssetDependencies(assets);
}

function createMutableAssetDependencies() {
    return {
        audio: new Set(),
        audiosheets: new Set(),
        fonts: new Set(),
        spritesheets: new Set(),
        textures: new Set(),
    };
}

function extractScriptAssetDependencies(script, options = {}) {
    const assets = createMutableAssetDependencies();
    walkCommands(Array.isArray(script) ? script : [], assets, options, new Set());
    return freezeAssetDependencies(assets);
}

function freezeAssetDependencies(assets) {
    return {
        audio: sortAssets(assets.audio),
        ...(assets.fonts.size > 0 ? { fonts: sortAssets(assets.fonts) } : {}),
        audiosheets: sortAssets(assets.audiosheets),
        spritesheets: sortAssets(assets.spritesheets),
        textures: sortAssets(assets.textures),
    };
}

function hydrateDescriptorSources(projectFile, dependencies) {
    const assets = toMutableAssetDependencies(dependencies);

    for (const sheetUrl of dependencies.audiosheets) {
        const descriptor = readAssetJson(projectFile, sheetUrl);
        if (isRecord(descriptor) && typeof descriptor.source === 'string') {
            addAsset(assets.audio, resolveSheetSource(sheetUrl, descriptor.source));
        }
    }

    for (const sheetUrl of dependencies.spritesheets) {
        const descriptor = readAssetJson(projectFile, sheetUrl);
        const source = isRecord(descriptor)
            ? typeof descriptor.source === 'string'
                ? descriptor.source
                : isRecord(descriptor.meta) && typeof descriptor.meta.image === 'string'
                    ? descriptor.meta.image
                    : undefined
            : undefined;
        addAsset(assets.textures, source ? resolveSheetSource(sheetUrl, source) : undefined);
    }

    return freezeAssetDependencies(assets);
}

function isRecord(value) {
    return typeof value === 'object' && value !== null;
}

function looksLikeFileAsset(assetUrl) {
    return assetUrl.includes('/') || assetUrl.includes('\\') || assetUrl.includes('.');
}

function mergeAssetDependencies(...dependencies) {
    const assets = createMutableAssetDependencies();

    for (const dependency of dependencies) {
        for (const assetUrl of dependency.audio) assets.audio.add(assetUrl);
        for (const assetUrl of dependency.fonts ?? []) assets.fonts.add(assetUrl);
        for (const assetUrl of dependency.audiosheets) assets.audiosheets.add(assetUrl);
        for (const assetUrl of dependency.spritesheets) assets.spritesheets.add(assetUrl);
        for (const assetUrl of dependency.textures) assets.textures.add(assetUrl);
    }

    return freezeAssetDependencies(assets);
}

function normalizeAssetUrl(assetUrl) {
    const normalized = typeof assetUrl === 'string' ? assetUrl.trim() : undefined;
    return normalized && normalized.length > 0 ? normalized : undefined;
}

function normalizeCachePolicy(cachePolicy) {
    const normalized = cachePolicy ?? 'hashed';
    if (normalized === 'hashed' || normalized === 'none') {
        return normalized;
    }

    throw new Error(`Unsupported cache policy: ${String(cachePolicy)}`);
}

function normalizeProjectCachePath(sourcePath) {
    const normalized = typeof sourcePath === 'string' ? sourcePath.trim() : undefined;
    if (!normalized || /^(?:[a-z]+:)?\/\//i.test(normalized) || normalized.startsWith('data:')) {
        return undefined;
    }

    return normalized
        .replaceAll('\\', '/')
        .replaceAll(/^\/+/g, '');
}

function normalizeSceneSource(scene) {
    return Array.isArray(scene)
        ? { commands: scene }
        : scene;
}

function parseCueReference(assetUrl) {
    const normalized = normalizeAssetUrl(assetUrl);
    if (!normalized || !normalized.includes(':') || /^[a-z][a-z+.-]*:\/\//i.test(normalized) || normalized.startsWith('data:')) {
        return undefined;
    }

    const separatorIndex = normalized.lastIndexOf(':');
    if (separatorIndex <= 0 || separatorIndex >= normalized.length - 1) {
        return undefined;
    }

    const sheetUrl = normalized.slice(0, separatorIndex);
    const cueName = normalized.slice(separatorIndex + 1);
    return sheetUrl && cueName ? { cueName, sheetUrl } : undefined;
}

function readAssetJson(projectFile, assetUrl) {
    const filePath = projectFile(assetUrl);
    if (!filePath) return;
    try { return readJson(filePath); } catch { return; }
}

function readJson(filePath) {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/u, ''));
}

function readLocales(projectFile, locales) {
    if (!isRecord(locales)) return {};

    return Object.fromEntries(
        Object.entries(locales).map(([locale, value]) => {
            if (typeof value !== 'string') return [locale, value];
            const file = projectFile(value);
            try { return [locale, readJson(file)]; }
            catch { throw releaseLocaleReadError(value, locale); }
        }),
    );
}

function readManifestValue(projectFile, value, fallback) {
    if (typeof value === 'string') {
        return readJson(projectFile(value));
    }

    return value ?? fallback;
}

function readScenes(projectFile, scenes) {
    return Object.fromEntries(
        Object.entries(scenes).map(([sceneName, scene]) => [
            sceneName,
            typeof scene === 'string' ? readScene(projectFile, scene, sceneName) : scene,
        ]),
    );
}

function readScene(projectFile, source, sceneName) {
    const file = projectFile(source);
    if (!/\.zerith(?:[?#].*)?$/iu.test(source)) return readJson(file);
    const result = parseSceneSource(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''), { path: source, sceneName });
    if (!result.success) {
        throw new TypeError(result.diagnostics.filter(diagnostic => diagnostic.severity === 'error')
            .map(diagnostic => `${source}:${diagnostic.span.start.line}:${diagnostic.span.start.column}: ${diagnostic.message}`).join('\n'));
    }
    return result.scene;
}

function resolveProjectFilePath(gamePath, assetUrl, copiedFiles) {
    if (!assetUrl || /^(?:[a-z]+:)?\/\//i.test(assetUrl) || assetUrl.startsWith('data:')) {
        return undefined;
    }

    const normalized = assetUrl.startsWith('/') ? assetUrl.slice(1) : assetUrl;
    const file = path.resolve(gamePath, normalized);
    const relative = path.relative(gamePath, file);
    if (relative.split(path.sep).some((segment) => segment.toLowerCase() === '.dev_docs')) throw new Error('Private project files cannot be exported.');
    if (relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
        throw new Error(`Project reference escapes its directory: ${assetUrl}`);
    }
    if (!copiedFiles || copiedFiles.has(relative.split(path.sep).join('/'))) return file;
}

function resolveSheetSource(sheetUrl, source) {
    if (source.startsWith('/') || /^(?:[a-z]+:)?\/\//i.test(source) || source.startsWith('data:')) {
        return source;
    }

    const directory = sheetUrl.slice(0, Math.max(0, sheetUrl.lastIndexOf('/') + 1));
    return `${directory}${source}`;
}

function sortAssets(values) {
    return [...values].sort((left, right) => left.localeCompare(right));
}

function sortRecord(record) {
    return Object.fromEntries(
        Object.entries(record)
            .sort(([left], [right]) => left.localeCompare(right)),
    );
}

function summarizeLocales(locales) {
    return Object.fromEntries(
        Object.entries(locales)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([locale, bundle]) => {
                const namespaces = isRecord(bundle?.namespaces) ? bundle.namespaces : {};
                return [
                    locale,
                    {
                        entryCount: Object.values(namespaces)
                            .filter(isRecord)
                            .reduce((total, namespace) => total + Object.keys(namespace).length, 0),
                        namespaces: Object.keys(namespaces).sort((left, right) => left.localeCompare(right)),
                    },
                ];
            }),
    );
}

function toMutableAssetDependencies(dependencies) {
    return {
        audio: new Set(dependencies.audio),
        audiosheets: new Set(dependencies.audiosheets),
        fonts: new Set(dependencies.fonts),
        spritesheets: new Set(dependencies.spritesheets),
        textures: new Set(dependencies.textures),
    };
}

function walkCommand(command, assets, options, activeMacros) {
    if (!isRecord(command)) return;

    if (command.type === 'background' || command.type === 'scene_change') {
        addAsset(assets.textures, command.assetUrl);
    }

    if (command.type === 'bgm' || command.type === 'sfx') {
        addAudioReference(assets, command.assetUrl);
    }

    if (command.type === 'dialogue') {
        addVoiceReference(assets, command.voice);
        if (Array.isArray(command.presentation?.cues)) {
            for (const cue of command.presentation.cues) {
                if (cue?.effect?.type === 'sfx') addAudioReference(assets, cue.effect.assetUrl);
            }
        }
    }

    if (command.type === 'sprite') {
        addSpriteReference(assets, command.assetUrl);
    }

    if (command.type === 'call' && typeof command.name === 'string') {
        walkMacro(command.name, assets, options, activeMacros);
    }

    for (const key of ['body', 'commands', 'onFalse', 'onTrue']) {
        if (Array.isArray(command[key])) {
            walkCommands(command[key], assets, options, activeMacros);
        }
    }

    if (Array.isArray(command.options)) {
        for (const option of command.options) {
            if (isRecord(option) && Array.isArray(option.commands)) {
                walkCommands(option.commands, assets, options, activeMacros);
            }
        }
    }
}

function walkCommands(commands, assets, options, activeMacros) {
    for (const command of commands) {
        walkCommand(command, assets, options, activeMacros);
    }
}

function walkMacro(macroName, assets, options, activeMacros) {
    if (activeMacros.has(macroName)) return;

    const macro = options.macros?.[macroName];
    if (!Array.isArray(macro)) return;

    activeMacros.add(macroName);
    walkCommands(macro, assets, options, activeMacros);
    activeMacros.delete(macroName);
}
