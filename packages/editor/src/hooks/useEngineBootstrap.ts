import type { CharacterDefinition, Engine, EngineConfig, GameManifest, ItemManifestEntry, SceneMap, Script } from '@zeffuro/zerith-core';
import type { RefObject } from 'react';

import { bootstrapEngine, createDesktopAnnouncementQueue, EngineConfigSchema, type EvidenceItem, FlowManager, installGameplayAccessibility } from '@zeffuro/zerith-core';
import { voiceConventionSourceUnits } from '@zeffuro/zerith-core/source';
import { createDesktopSaveStorage } from '@zeffuro/zerith-core/utils/DesktopSaveStorage';
import { createLocaleFontOwner } from '@zeffuro/zerith-core/utils/Localization';
import { useEffect, useRef } from 'react';

import { fsJoin, fsReadDirectory, fsReadTextFile } from '../services/fs';
import { createGamePreviewLogger } from '../services/gamePreviewLoggerBridge';
import { createPreviewFontOwner } from '../services/previewFont';
import { bindPreviewLocalization, createPreviewLocalizationGateway, previewLocalizationSnapshot } from '../services/previewLocalization';
import { bindPreviewReadScope, createPreviewReadScope } from '../services/previewReadScope';
import { createPreviewSceneNavigationHandler } from '../services/previewSceneNavigation';
import { getPreviewSourceGate, subscribePreviewSourceGate } from '../services/previewSourceGate';
import { createPreviewAnnouncements } from '../services/previewVisualDescriptions';
import { releaseEditorAssetUrl, resolveProjectAssetUrl } from '../services/runtime/assetUrls';
import { createProjectAssetResolver } from '../services/runtime/assetUrls';
import { isTauriRuntime } from '../services/runtime/runtimeEnvironment';
import { readVoiceMatchingInventory } from '../services/voiceMatchingInventory';
import { useProjectStore } from '../store/storeBootstrap';
import { useEditorStore } from '../store/useEditorStore';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { usePlaytestStore } from '../store/usePlaytestStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { useDebugBridge } from './useDebugBridge';
import { shouldFocusPreviewPlayback, startPreviewPlayback } from './usePlaybackControl';

export type EngineLifecycleProjectData = {
    characters: Record<string, CharacterDefinition>;
    items: Record<string, ItemManifestEntry>;
    macros: Record<string, Script>;
    scenes: SceneMap;
};

type WritableReference<T> = { current: T };

const resetNativePreviewFlow = Reflect.get(FlowManager.prototype, 'reset');

const PreviewDefaultEngineConfig: EngineConfig = {
    audio: {
        muted: false,
    },
    display: {
        height: 720,
        scaleMode: 'fit',
        width: 1280,
    },
    theme: {
        boxColor: 0x00_00_33,
        fontFamily: 'Arial',
        fontSize: 24,
    },
};

export function useEngineBootstrap({
    activeFileReference,
    canvasKey,
    canvasReference,
    containerReference,
    localizationReloadKey,
    manifest,
    playbackRequestIdReference,
    projectDataReference,
    projectPath,
    reloadToken,
    scriptReference,
    setPreviewLogCaptureEnabled,
}: {
    activeFileReference: RefObject<string | undefined>;
    canvasKey: string;
    canvasReference: RefObject<HTMLCanvasElement | null>;
    containerReference: RefObject<HTMLDivElement | null>;
    localizationReloadKey: string;
    manifest: GameManifest | undefined;
    playbackRequestIdReference: WritableReference<number>;
    projectDataReference: WritableReference<EngineLifecycleProjectData>;
    projectPath: string | undefined;
    reloadToken: number;
    scriptReference: WritableReference<Script>;
    setPreviewLogCaptureEnabled: (enabled: boolean) => void;
}): WritableReference<Engine | undefined> {
    const engineReference = useRef<Engine | undefined>(undefined);
    const projectGeneration = useProjectStore(state => state.projectGeneration);
    const { attachDebugBridge } = useDebugBridge();

    useEffect(() => {
        if (!canvasReference.current || !projectPath || !manifest) return;

        let destroyed = false;
        const controller = new AbortController();
        const canvas = canvasReference.current;
        const { previewRevision: bootstrapPreviewRevision, scenes: bootstrapScenes } = useProjectStore.getState();
        let voiceInventory: readonly string[] | undefined;
        let ownedEngine: Engine | undefined;
        let detachFlowListeners: (() => void) | undefined;
        let detachLocalization: (() => void) | undefined;
        let detachReadScope: (() => void) | undefined;
        let detachAccessibility: (() => void) | undefined;
        let scopeCurrent = () => true;
        let retiredEngine: Engine | undefined;
        const {
            characters: bootstrapCharacters,
            items: bootstrapItems,
            macros: bootstrapMacros,
        } = projectDataReference.current;
        const retireEngine = () => {
            if (ownedEngine && retiredEngine === ownedEngine) return;
            retiredEngine = ownedEngine;
            const failures: unknown[] = [];
            const cleanup = [detachFlowListeners, detachLocalization, detachReadScope, detachAccessibility];
            detachFlowListeners = undefined;
            detachLocalization = undefined;
            detachReadScope = undefined;
            detachAccessibility = undefined;
            for (const detach of cleanup) {
                try { detach?.(); } catch (error) { failures.push(error); }
            }
            if (engineReference.current === ownedEngine) engineReference.current = undefined;
            try {
                if (ownedEngine && useEngineBridgeStore.getState().engine === ownedEngine) useEngineBridgeStore.getState().setEngine(undefined);
            } catch (error) { failures.push(error); }
            try {
                if (ownedEngine?.flow instanceof FlowManager) resetNativePreviewFlow.call(ownedEngine.flow);
            } catch (error) { failures.push(error); }
            try { ownedEngine?.destroy(); } catch (error) { failures.push(error); }
            if (failures.length > 0) { try { console.warn('[preview] Preview retirement failed:', new AggregateError(failures, 'Preview retirement failed.')); } catch { /* Preserve project subscriber delivery when warning callbacks fail. */ } }
        };
        const isCurrent = () => !destroyed
            && !controller.signal.aborted
            && canvasReference.current === canvas
            && useProjectStore.getState().characters === bootstrapCharacters
            && useProjectStore.getState().manifest === manifest
            && useProjectStore.getState().macros === bootstrapMacros
            && useProjectStore.getState().projectPath === projectPath
            && useProjectStore.getState().projectGeneration === projectGeneration
            && (!manifest.voiceMatching || useProjectStore.getState().previewRevision === bootstrapPreviewRevision);
        let fontFamilies: Record<string, string> = {};
        const localeFontOwner = createLocaleFontOwner(url => resolveProjectAssetUrl(url, projectPath), isCurrent, releaseEditorAssetUrl);
        const localization = createPreviewLocalizationGateway(script => {
            const project = useProjectStore.getState();
            return previewLocalizationSnapshot({ ...projectDataReference.current, activeFile: activeFileReference.current,
                defaultLocale: project.manifest?.localization?.defaultLocale, fontFamilies, locales: project.locales,
                macroNamespaces: project.manifest?.localization?.macroNamespaces,
                previewLocale: useEditorStore.getState().previewLocale, profiles: project.manifest?.localization?.profiles,
                sceneNamespaces: project.sceneNamespaces, scenePaths: project.scenePaths,
                voiceInventory, voiceMatching: manifest.voiceMatching }, script);
        }, isCurrent);
        localization.refresh(scriptReference.current);
        const fontOwner = createPreviewFontOwner(projectPath, isCurrent);
        let assetResolver: ReturnType<typeof createProjectAssetResolver> | undefined;

        const unsubscribeProject = useProjectStore.subscribe(() => {
            if (isCurrent() && scopeCurrent()) return;
            retireEngine();
            controller.abort();
        });

        void (async () => {
            if (manifest.voiceMatching) {
                const units = voiceConventionSourceUnits({ macroNamespaces: manifest.localization?.macroNamespaces, macros: bootstrapMacros,
                    sceneNamespaces: useProjectStore.getState().sceneNamespaces, scenes: bootstrapScenes });
                voiceInventory = await readVoiceMatchingInventory(projectPath, manifest.voiceMatching, units, fsReadDirectory, isCurrent);
            }
            if (!isCurrent()) return;
            const readScope = await createPreviewReadScope(projectPath, manifest, isCurrent);
            if (!readScope || !readScope.current()) return;
            scopeCurrent = readScope.current;
            const loadedEngineConfig = await loadProjectEngineConfig(projectPath);
            if (!isCurrent()) return;
            const useDisplayConfigInPreview = loadedEngineConfig?.preview?.useDisplayConfig !== false;

            const resolvedDisplayConfig = useDisplayConfigInPreview
                ? {
                    ...PreviewDefaultEngineConfig.display,
                    ...loadedEngineConfig?.display,
                }
                : PreviewDefaultEngineConfig.display;

            const resolvedTheme = {
                ...PreviewDefaultEngineConfig.theme,
                ...loadedEngineConfig?.theme,
            };

            if (resolvedTheme.fontFamily && typeof loadedEngineConfig?.preview?.fontAssetUrl === 'string') {
                await fontOwner.load(resolvedTheme.fontFamily, loadedEngineConfig.preview.fontAssetUrl);
            }
            if (!isCurrent()) return;
            fontFamilies = await localeFontOwner.load(manifest.localization?.profiles);
            if (!isCurrent()) return;
            localization.refresh(scriptReference.current);

            const container = containerReference.current;
            const desktopStorage = !loadedEngineConfig?.storage && isTauriRuntime() ? globalThis.localStorage : undefined;
            const effectiveConfig: EngineConfig = {
                ...PreviewDefaultEngineConfig,
                ...loadedEngineConfig,
                audio: {
                    ...PreviewDefaultEngineConfig.audio,
                    ...loadedEngineConfig?.audio,
                    muted: useSettingsStore.getState().isMuted,
                },
                display: {
                    ...resolvedDisplayConfig,
                },
                onSceneNavigation: createPreviewSceneNavigationHandler(bootstrapScenes),
                theme: {
                    ...resolvedTheme,
                },
            };

            assetResolver = createProjectAssetResolver(projectPath);
            if (!readScope.current()) { assetResolver.dispose(); return; }

            const engine = ownedEngine = await bootstrapEngine({
                ...readScope.options,
                assetResolver: assetResolver.resolve,
                canvas,
                characters: bootstrapCharacters,
                config: effectiveConfig,
                ...(desktopStorage && { defaultStorage: createDesktopSaveStorage(desktopStorage, '') }),
                items: toEvidenceDefinitions(bootstrapItems),
                localization: localization.resolve,
                macros: bootstrapMacros,
                manifest,
                presentationResources: localization.resources,
                scenes: bootstrapScenes,
                signal: controller.signal,
            });

            const view = container?.ownerDocument?.defaultView;
            const nativeAnnouncements = readScope.current() && view ? await createDesktopAnnouncementQueue(view) : undefined;
            if (!readScope.current()) {
                nativeAnnouncements?.dispose();
                retireEngine();
                fontOwner.dispose();
                localeFontOwner.dispose();
                assetResolver.dispose();
                return;
            }

            detachReadScope = bindPreviewReadScope(engine, readScope);
            detachLocalization = bindPreviewLocalization(engine, localization);
            if (container?.ownerDocument) {
                const detachAnnouncements = createPreviewAnnouncements(engine.events, container, effectiveConfig.accessibility?.captions !== false, nativeAnnouncements);
                detachAccessibility = detachAnnouncements;
                const gameplay = installGameplayAccessibility(engine, {
                    canActivate: () => readScope.current() && !getPreviewSourceGate().blocked && container.dataset.stagePlacement !== 'true',
                    container,
                    focusTarget: container,
                });
                const syncStoryControls = () => { gameplay.setSuspended(getPreviewSourceGate().blocked); };
                const detachGate = subscribePreviewSourceGate(syncStoryControls);
                syncStoryControls();
                detachAccessibility = () => { detachGate(); try { gameplay.dispose(); } finally { detachAnnouncements(); } };
            }
            engine.logger = createGamePreviewLogger();
            setPreviewLogCaptureEnabled(true);
            engine.stateManager.setPersistent('projectPath', projectPath);
            if (!readScope.current()) return;
            if (useProjectStore.getState().previewRevision !== bootstrapPreviewRevision) {
                retireEngine();
                assetResolver.dispose();
                fontOwner.dispose();
                localeFontOwner.dispose();
                return;
            }
            engineReference.current = engine;
            useEngineBridgeStore.getState().setEngine(engine, bootstrapPreviewRevision);
            if (!readScope.current()) return;
            engine.setInputEnabled(!!container?.ownerDocument && container.contains(container.ownerDocument.activeElement)
                && !getPreviewSourceGate().blocked && container.dataset.stagePlacement !== 'true');

            detachFlowListeners = attachDebugBridge(engine, activeFileReference);

            const playtest = usePlaytestStore.getState().request;
            if (playtest?.projectPath === projectPath && playtest.generation === useProjectStore.getState().projectGeneration) return;

            const playbackState = useEditorStore.getState();
            const shouldAutoplay = playbackState.playTrigger > playbackState.stopTrigger;
            if (shouldAutoplay) {
                if (getPreviewSourceGate().blocked) return;
                const requestId = nextPlaybackRequestId(playbackRequestIdReference);
                void startPreviewPlayback(
                    engine,
                    scriptReference.current,
                    playbackState.playFromIndex,
                    requestId,
                    () => playbackRequestIdReference.current,
                );
                if (shouldFocusPreviewPlayback(container)) container?.focus();
            }
        })().catch((caughtError: unknown) => {
            retireEngine();
            if (isCurrent()) setPreviewLogCaptureEnabled(false);
            assetResolver?.dispose();
            fontOwner.dispose();
            localeFontOwner.dispose();
            if (isCurrent() || caughtError instanceof AggregateError) console.warn('[preview] Failed to bootstrap preview:', caughtError);
        });

        return () => {
            destroyed = true;
            unsubscribeProject();
            retireEngine();
            fontOwner.dispose();
            localeFontOwner.dispose();
            controller.abort();
            setPreviewLogCaptureEnabled(false);
            useEditorStore.getState().clearActiveExecutionPath();
            useEditorStore.getState().setPlaybackPaused(false);
            assetResolver?.dispose();
        };
    }, [
        activeFileReference,
        attachDebugBridge,
        canvasKey,
        canvasReference,
        containerReference,
        localizationReloadKey,
        manifest,
        playbackRequestIdReference,
        projectDataReference,
        projectGeneration,
        projectPath,
        reloadToken,
        scriptReference,
        setPreviewLogCaptureEnabled,
    ]);

    return engineReference;
}

function isLikelyMissingFileError(caughtError: unknown): boolean {
    if (!(caughtError instanceof Error)) return false;
    const message = caughtError.message.toLowerCase();
    return message.includes('cannot find') || message.includes('no such file') || message.includes('not found');
}

async function loadProjectEngineConfig(projectPath: string): Promise<EngineConfig | undefined> {
    try {
        const configPath = await fsJoin(projectPath, 'engine.config.json');
        const contents = await fsReadTextFile(configPath);
        const parsed: unknown = JSON.parse(contents);
        const result = EngineConfigSchema.safeParse(parsed);

        if (!result.success) {
            console.warn('[preview] Ignoring invalid engine.config.json:', result.error.issues[0]?.message ?? 'schema validation failed');
            return;
        }

        return result.data as EngineConfig;
    } catch (caughtError: unknown) {
        if (!isLikelyMissingFileError(caughtError)) {
            console.warn('[preview] Failed to load engine.config.json:', caughtError);
        }
        return;
    }
}

function nextPlaybackRequestId(reference: WritableReference<number>): number {
    const nextValue = reference.current + 1;
    reference.current = nextValue;
    return nextValue;
}

function toEvidenceDefinitions(
    items: Record<string, ItemManifestEntry>
): Record<string, Omit<EvidenceItem, 'id'>> {
    const next: Record<string, Omit<EvidenceItem, 'id'>> = {};
    for (const [key, item] of Object.entries(items)) {
        next[key] = {
            ...item,
            type: item.type === 'profile' ? 'profile' : 'evidence',
        };
    }
    return next;
}
