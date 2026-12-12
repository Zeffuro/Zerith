import type { AssetResolver } from './Engine';
import type { EngineConfig } from './EngineConfig';
import type { IStorageProvider } from './interfaces/providers';
import type { EvidenceItem } from './managers/EvidenceManager';
import type { RuntimeLocalizationCatalog } from './runtime/presentationLocalization';
import type { CharacterDefinition, GameManifest, LocaleBundle, Script } from './types';

import { bindDefaultInputEvents } from './bootstrap/bindDefaultInputEvents';
import { createManagers } from './bootstrap/createManagers';
import { createPanels } from './bootstrap/createPanels';
import { registerHandlers } from './bootstrap/registerHandlers';
import { Engine } from './Engine';
import { READ_PROGRESS_STORAGE_KEY } from './managers/ReadProgressManager';
import { readAuthoredStorageOverride } from './runtime/authoredReadProgressCodec';
import { registerEngineDisposal } from './runtime/engineDisposal';
import { createLocaleFontOwner } from './runtime/localeFonts';
import { createRuntimeLocalization, type LocaleSelection, type PresentationResources, type PresentationTextResolver } from './runtime/presentationLocalization';
import { LocalizationConfigSchema } from './schemas/localizationSchemas';

export interface EngineBootstrapOptions {
    assetResolver?: AssetResolver;
    authoredReadStorageKey?: string;
    authoredReadTracking?: boolean;
    autoVoice?: RuntimeLocalizationCatalog['autoVoice'];
    canvas: HTMLCanvasElement;
    characters?: Record<string, CharacterDefinition>;
    config?: EngineConfig;
    defaultBlipUrl?: null | string;
    defaultStorage?: IStorageProvider;
    items?: Record<string, Omit<EvidenceItem, 'id'>>;
    locales?: Record<string, LocaleBundle>;
    localeSelection?: LocaleSelection;
    localization?: PresentationTextResolver;
    macros?: Record<string, Script>;
    manifest?: GameManifest;
    preloadAssets?: boolean;
    presentationResources?: PresentationResources;
    sceneNamespaces?: Record<string, string | undefined>;
    scenes?: Record<string, Script>;
    signal?: AbortSignal;
    untrackedReadScenes?: readonly string[];
}

export async function bootstrapEngine(options: EngineBootstrapOptions): Promise<Engine> {
    const {
        assetResolver,
        authoredReadTracking,
        autoVoice,
        canvas,
        characters = {},
        config = {},
        defaultBlipUrl,
        items = {},
        locales, localeSelection, localization, macros = {}, manifest = {},
        preloadAssets = false,
        presentationResources,
        sceneNamespaces,
        scenes = {},
        signal,
        untrackedReadScenes,
    } = options;

    signal?.throwIfAborted();

    const {
        deps,
        evidence,
        flow,
        history,
        logger,
        overlay,
        saveManager,
        sceneManager,
        state,
        theme,
    } = createManagers({
        authoredReadStorageKey: readAuthoredStorageOverride(options, 'authoredReadStorageKey'),
        config,
        contentSchemaVersion: manifest.schemaVersion,
        defaultStorage: options.defaultStorage,
        readProgressKey: `${READ_PROGRESS_STORAGE_KEY}:${encodeURIComponent(manifest.id?.trim() || manifest.title?.trim() || 'Game')}`,
    });
    const engine = new Engine(config, deps);
    let owns = true;
    const fontOwner = createLocaleFontOwner(assetResolver ?? (url => url), () => owns && !signal?.aborted);
    registerEngineDisposal(engine, () => { owns = false; fontOwner.dispose(); });
    const cancel = () => engine.destroy();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
        signal?.throwIfAborted();
        const manifestData = { ...manifest, characters };
        const effectiveDefaultBlipUrl = resolveDefaultBlipUrl(config, defaultBlipUrl);
        const parsedLocalization = LocalizationConfigSchema.safeParse(manifest.localization ?? {});
        const localeConfig = parsedLocalization.success ? parsedLocalization.data : undefined;
        const fontFamilies = presentationResources || localization ? {} : await fontOwner.load(localeConfig?.profiles);
        signal?.throwIfAborted();
        const runtimeLocalization = createRuntimeLocalization({
            autoVoice,
            defaultLocale: localeConfig?.defaultLocale, fontFamilies,
            locales: locales ?? Object.fromEntries(Object.entries(localeConfig?.locales ?? {}).filter((entry): entry is [string, LocaleBundle] => typeof entry[1] !== 'string')),
            macroNamespaces: localeConfig?.macroNamespaces, macros, profiles: localeConfig?.profiles, sceneNamespaces, scenes,
        }, localeSelection);
        const resolvePresentationText = localization ?? runtimeLocalization.resolve;
        const resources = presentationResources ?? (localization ? undefined : runtimeLocalization.resources);
        if (resources) {
            deps.assets.setImageResolver?.(url => resources.image(url), () => resources.key());
            deps.spritesheets.setImageResolver?.(url => resources.image(url), () => resources.key(), () => resources.captureImages());
        }
        const { dialogueHandler } = registerHandlers({
            accessibility: config.accessibility,
            animations: deps.animations,
            assets: deps.assets,
            audio: deps.audio,
            authoredReadTracking,
            characters,
            defaultBlipUrl: effectiveDefaultBlipUrl,
            display: deps.display,
            events: deps.events,
            evidence,
            flow,
            history,
            localization: resolvePresentationText,
            logger,
            manifestData,
            presentationAccessibility: engine.presentationAccessibility,
            presentationResources: resources,
            readProgress: deps.readProgress,
            sceneManager,
            spritesheets: deps.spritesheets,
            state,
            text: config.text,
            theme,
            untrackedReadScenes,
        });

        engine.theme = theme;
        engine.logger = logger;

        if (assetResolver) {
            engine.assetResolver = assetResolver;
        }

        engine.setManifest(manifestData);

        if (preloadAssets) {
            await deps.assets.preloadCharacterAssets(characters);
            signal?.throwIfAborted();
        }

        if (Object.keys(items).length > 0) {
            engine.items.loadDefinitions(items);
        }

        engine.registerDefaultPanels(createPanels({
            assets: deps.assets,
            dialogueHandler,
            engine,
            evidence,
            history,
            notifications: deps.notifications,
            overlay,
            saveManager,
        }));

        sceneManager.loadOwnedContent(scenes, macros);

        await engine.init(canvas);
        signal?.throwIfAborted();
        bindDefaultInputEvents(engine);
        state.loadPersistentState(saveManager.loadGlobalState());
        void engine.checkpoints;

        return engine;
    } catch (error) {
        engine.destroy();
        throw error;
    } finally {
        signal?.removeEventListener('abort', cancel);
    }
}

function resolveDefaultBlipUrl(config: EngineConfig, override: null | string | undefined): string | undefined {
    if (override !== undefined) {
        return override ?? undefined;
    }

    const configDefaultBlipUrl = config.audio?.defaultBlipUrl;
    if (configDefaultBlipUrl !== undefined) {
        return configDefaultBlipUrl ?? undefined;
    }

    return '/assets/sfx/blip.wav';
}
