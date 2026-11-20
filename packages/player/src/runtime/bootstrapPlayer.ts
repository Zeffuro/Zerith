import {
    bootstrapEngine,
    type CharacterDefinition,
    createDesktopAnnouncementQueue,
    type Engine,
    type EngineConfig,
    EngineConfigSchema,
    type GameManifest,
    installGameplayAccessibility,
    parseSceneFile,
    registerEngineDisposal,
    resolveManifestValue,
    resolveScenes,
    type Script,
} from '@zeffuro/zerith-core';
import { LocalizationConfigSchema } from '@zeffuro/zerith-core/schemas';
import { resolveCompiledVoiceMatching } from '@zeffuro/zerith-core/utils/ContentCompiler';
import { createLocaleFontOwner, createRuntimeLocalization } from '@zeffuro/zerith-core/utils/Localization';

import { openAndroidPlayerSaves } from './androidPlayerSaves';
import { mergeEngineConfigs } from './bootstrapConfig';
import {
    createRuntimeContentPrefetcher,
    loadCompiledContentManifest,
} from './compiledContentPrefetch';
import { createPlayerDisplayControls } from './desktopDisplayControls';
import { resolveDesktopPlayer } from './desktopPlayer';
import { configurePlayerAccessibilityShell } from './playerAccessibility';
import { resolvePlayerBaseUrl } from './playerBaseUrl';
import { loadPlayerLocales } from './playerLocalization';
import { createDefaultPlayerPreferences, createPlayerPreferenceConfig, readPlayerPreferences } from './playerPreferences';
import { createDefaultPlayerShell, type PlayerShell, type PlayerShellContext } from './playerShell';
import { normalizePlayerButtonArt, normalizePlayerShellConfig } from './playerShellConfig';
import { createPlayerStorage } from './playerStorage';

const defaultConfig: EngineConfig = {
    audio: {
        bgmVolume: 0.8,
        masterVolume: 1,
        sfxVolume: 1,
        voiceVolume: 1,
    },
    display: { height: 720, scaleMode: 'fit', width: 1280 },
    startScreen: {
        backgroundAlpha: 0.9,
        backgroundColor: 0x00_00_00,
        text: 'CLICK TO START',
    },
    theme: {
        accentColor: 0xFF_AA_AA,
        borderColor: 0xAA_AA_FF,
        borderWidth: 4,
        boxAlpha: 0.9,
        boxColor: 0x00_00_33,
        fontFamily: 'Arial',
        fontSize: 24,
        hoverColor: 0x33_33_99,
    },
};

export interface PlayerBootstrapOptions {
    baseUrl?: string;
    canvas: HTMLCanvasElement;
    compiledContentUrl?: false | string;
    config?: EngineConfig;
    configUrl?: false | string;
    defaultBlipUrl?: null | string;
    manifestUrl?: string;
    prefetchCompiledAssets?: boolean;
    preloadAssets?: boolean;
    shell?: ((context: PlayerShellContext) => PlayerShell) | false;
}

export async function bootstrapPlayer(options: PlayerBootstrapOptions): Promise<Engine> {
    const {
        baseUrl = resolvePlayerBaseUrl(),
        canvas,
        compiledContentUrl = 'zerith.content.json',
        config,
        configUrl = 'engine.config.json',
        defaultBlipUrl,
        manifestUrl = 'game.json',
        prefetchCompiledAssets = true,
        preloadAssets = true,
    } = options;

    const manifest = await loadManifest(resolveRuntimeUrl(manifestUrl, baseUrl));
    const parsedLocalization = LocalizationConfigSchema.safeParse(manifest.localization ?? {});
    const localeConfig = parsedLocalization.success ? parsedLocalization.data : undefined;
    const compiledContent = compiledContentUrl === false
        ? undefined
        : await loadCompiledContentManifest(resolveRuntimeUrl(compiledContentUrl, baseUrl));
    const loadedConfig = configUrl === false
        ? undefined
        : await loadEngineConfig(resolveRuntimeUrl(configUrl, baseUrl));
    const authoredConfig = mergeEngineConfigs(defaultConfig, loadedConfig, config);
    const shellConfig = normalizePlayerShellConfig(authoredConfig.player, manifest.title);
    const useShell = options.shell !== false && shellConfig.enabled;
    const defaults = createDefaultPlayerPreferences(authoredConfig);
    const storage = createPlayerStorage(manifest, authoredConfig.storage);
    const androidSaves = useShell && !options.shell && !authoredConfig.storage ? await openAndroidPlayerSaves(storage) : undefined;
    authoredConfig.storage = androidSaves?.storage ?? storage;
    const savedPreferences = readPlayerPreferences(useShell && shellConfig.rememberSettings ? authoredConfig.storage : undefined, defaults);
    const effectiveConfig = useShell ? createPlayerPreferenceConfig(authoredConfig, savedPreferences.preferences) : authoredConfig;
    await loadPlayerFont(effectiveConfig, baseUrl);

    const resolvedCharacters = typeof manifest.characters === 'string'
        ? resolveRuntimeUrl(manifest.characters, baseUrl)
        : manifest.characters;
    const resolvedItems = typeof manifest.items === 'string'
        ? resolveRuntimeUrl(manifest.items, baseUrl)
        : manifest.items;
    const resolvedMacros = typeof manifest.macros === 'string'
        ? resolveRuntimeUrl(manifest.macros, baseUrl)
        : manifest.macros;
    const resolvedScenes = manifest.scenes
        ? Object.fromEntries(Object.entries(manifest.scenes).map(([name, scene]) => [
            name,
            typeof scene === 'string' ? resolveRuntimeUrl(scene, baseUrl) : scene,
        ]))
        : undefined;

    const [characters, items, macroDocument, scenes, locales] = await Promise.all([
        resolvedCharacters ? resolveManifestValue<Record<string, CharacterDefinition>>(resolvedCharacters) : Promise.resolve<Record<string, CharacterDefinition>>({}),
        resolvedItems ? resolveManifestValue(resolvedItems) : Promise.resolve({}),
        resolvedMacros ? resolveManifestValue<Record<string, Script>>(resolvedMacros) : Promise.resolve<Record<string, Script>>({}),
        resolvedScenes ? resolveScenes(resolvedScenes) : Promise.resolve({}),
        loadPlayerLocales(manifest.localization, path => resolveRuntimeUrl(path, baseUrl)),
    ]);

    const macros = Object.fromEntries(Object.entries(macroDocument).filter(([name]) => !name.startsWith('$')));
    const parsedScenes = Object.entries(scenes).map(([name, sceneFile]) => [name, parseSceneFile(sceneFile, { sceneName: name })] as const);
    const validatedScenes: Record<string, Script> = Object.fromEntries(parsedScenes.map(([name, scene]) => [name, scene.commands]));
    const sceneNamespaces = Object.fromEntries(parsedScenes.map(([name, scene]) => [name, typeof scene.metadata?.localeNamespace === 'string' ? scene.metadata.localeNamespace : undefined]));
    const voiceIndex = resolveCompiledVoiceMatching({ macros, manifest, scenes }, compiledContent);
    let resourceOwner = true;
    const localeFonts = createLocaleFontOwner(url => resolveRuntimeUrl(url, baseUrl), () => resourceOwner);
    const fontFamilies = await localeFonts.load(localeConfig?.profiles);
    const localization = createRuntimeLocalization({ ...(voiceIndex ? { autoVoice: { index: voiceIndex } } : {}), defaultLocale: localeConfig?.defaultLocale, fontFamilies,
        locales, macroNamespaces: localeConfig?.macroNamespaces, macros, profiles: localeConfig?.profiles, sceneNamespaces, scenes: validatedScenes }, useShell ? savedPreferences.preferences.locale : undefined);

    const nativeAnnouncements = await createDesktopAnnouncementQueue(canvas.ownerDocument?.defaultView);
    const accessibilityShell = configurePlayerAccessibilityShell(canvas, effectiveConfig, {
        alwaysCreateLiveRegion: useShell,
        label: manifest.title,
        nativeAnnouncements,
    });
    let engine: Engine;
    try { engine = await bootstrapEngine({
        assetResolver: (url) => resolveRuntimeUrl(url, baseUrl),
        canvas,
        characters,
        config: accessibilityShell.config,
        defaultBlipUrl: defaultBlipUrl === undefined || defaultBlipUrl === null
            ? defaultBlipUrl
            : resolveRuntimeUrl(defaultBlipUrl, baseUrl),
        items,
        localization: localization.resolve,
        macros,
        manifest,
        preloadAssets,
        presentationResources: localization.resources,
        scenes: validatedScenes,
    }); } catch (error) { resourceOwner = false; localeFonts.dispose(); accessibilityShell.dispose(); throw error; }

    const startScene = manifest.startScene ?? 'intro';
    const prefetcher = prefetchCompiledAssets && compiledContent
        ? createRuntimeContentPrefetcher({
            compiledContent,
            resolveAssetUrl: (assetUrl) => resolveRuntimeUrl(assetUrl, baseUrl),
            scripts: validatedScenes,
        })
        : undefined;
    const onSceneLoaded = (sceneName: string) => {
        prefetcher?.prefetchLikelyNextScenes(sceneName);
    };

    prefetcher?.prefetchGlobalAndScene(startScene);
    engine.events.on('scene:loaded', onSceneLoaded);
    const clearVisualAnnouncements = accessibilityShell.clearVisualAnnouncements;
    if (clearVisualAnnouncements) {
        engine.events.on('presentation:cleared', clearVisualAnnouncements);
        engine.events.on('state:loaded', clearVisualAnnouncements);
        registerEngineDisposal(engine, () => {
            engine.events.off('presentation:cleared', clearVisualAnnouncements);
            engine.events.off('state:loaded', clearVisualAnnouncements);
        });
    }
    const display = typeof document === 'undefined' ? undefined : createPlayerDisplayControls(resolveDesktopPlayer(globalThis));
    let shell: PlayerShell | undefined;
    const gameplay = canvas.parentElement?.ownerDocument && installGameplayAccessibility(engine, {
        container: canvas.parentElement,
        focusTarget: canvas,
        ...(useShell && display && !options.shell ? { openMenu: () => shell?.openMenu?.() } : {}),
    });
    if (gameplay) accessibilityShell.placeVisualDescriptions?.(gameplay.root);
    registerEngineDisposal(engine, () => { resourceOwner = false; localeFonts.dispose(); });
    registerEngineDisposal(engine, () => shell?.dispose());
    registerEngineDisposal(engine, () => display?.dispose());
    registerEngineDisposal(engine, () => { engine.events.off('scene:loaded', onSceneLoaded); });
    registerEngineDisposal(engine, () => prefetcher?.dispose());
    registerEngineDisposal(engine, () => accessibilityShell.dispose());
    registerEngineDisposal(engine, () => gameplay?.dispose());

    try {
        if (useShell && display) {
            shell = (options.shell || createDefaultPlayerShell)({
                androidTouchControls: androidSaves !== undefined, baseUrl, canvas, characters: Object.fromEntries(Object.entries(characters ?? {}).map(([id, character]) =>
                    [id, character?.displayName || character?.name || id])), commitSave: androidSaves?.commitSave, config: shellConfig, defaults, display, engine, gameplayControls: gameplay?.root,
                localization, preferences: savedPreferences.preferences, setGameplaySuspended: gameplay?.setSuspended,
                startScene, stopAccessibilitySpeech: accessibilityShell.stopSpeech, warning: savedPreferences.warning,
            });
            await shell.start();
        } else {
            await engine.startScreen.show(startScene);
            engine.start();
        }
    } catch (error) { engine.destroy(); throw error; }

    return engine;
}

export async function loadEngineConfig(configUrl: string): Promise<EngineConfig | undefined> {
    const response = await fetch(configUrl);

    if (response.status === 404) {
        return undefined;
    }

    if (!response.ok) {
        throw new Error(`Failed to load engine config from ${configUrl} (${response.status}).`);
    }

    const input = await response.json() as { player?: { buttonArt?: unknown } } | null;
    let result = EngineConfigSchema.safeParse(input);
    if (!result.success && input?.player && Object.hasOwn(input.player, 'buttonArt')) {
        const buttonArt = normalizePlayerButtonArt(input.player.buttonArt);
        result = EngineConfigSchema.safeParse({ ...input, player: { ...input.player, buttonArt } });
    }
    if (!result.success) {
        console.warn('[player] Ignoring invalid engine.config.json:', result.error.issues[0]?.message ?? 'schema validation failed');
        return undefined;
    }

    return result.data as EngineConfig;
}

export async function loadManifest(manifestUrl: string): Promise<GameManifest> {
    const response = await fetch(manifestUrl);
    if (!response.ok) {
        throw new Error(`Failed to load game manifest from ${manifestUrl} (${response.status}).`);
    }

    return response.json() as Promise<GameManifest>;
}

async function loadPlayerFont(config: EngineConfig, baseUrl: string): Promise<void> {
    const family = config.theme?.fontFamily;
    const asset = config.preview?.fontAssetUrl;
    if (!family || !asset || typeof FontFace === 'undefined') return;
    try {
        const font = new FontFace(family, `url(${JSON.stringify(resolveRuntimeUrl(asset, baseUrl))})`);
        document.fonts.add(await font.load());
    } catch { console.warn('[player] The game font could not be loaded. Using a fallback font.'); }
}

function resolveRuntimeUrl(assetPath: string, baseUrl: string): string {
    if (/^(?:[a-z]+:)?\/\//i.test(assetPath) || assetPath.startsWith('data:')) {
        return assetPath;
    }

    const sanitizedPath = assetPath.startsWith('/') ? assetPath.slice(1) : assetPath;
    const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    return new URL(sanitizedPath, normalizedBase).toString();
}
