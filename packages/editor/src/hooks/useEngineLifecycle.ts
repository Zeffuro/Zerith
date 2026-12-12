import type { GameManifest, Script } from '@zeffuro/zerith-core';
import type { RefObject } from 'react';

import { useMemo } from 'react';

import type { EngineLifecycleProjectData } from './useEngineBootstrap';

import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBootstrap } from './useEngineBootstrap';
import { useSceneHotReload } from './useSceneHotReload';

type WritableReference<T> = { current: T };

export function useEngineLifecycle({
    activeFileReference,
    canvasReference,
    containerReference,
    localizationReloadKey,
    manifest,
    playbackRequestIdReference,
    previewRevision,
    projectDataReference,
    projectPath,
    scriptReference,
    setPreviewLogCaptureEnabled,
}: {
    activeFileReference: RefObject<string | undefined>;
    canvasReference: RefObject<HTMLCanvasElement | null>;
    containerReference: RefObject<HTMLDivElement | null>;
    localizationReloadKey: string;
    manifest: GameManifest | undefined;
    playbackRequestIdReference: WritableReference<number>;
    previewRevision: number;
    projectDataReference: WritableReference<EngineLifecycleProjectData>;
    projectPath: string | undefined;
    scriptReference: WritableReference<Script>;
    setPreviewLogCaptureEnabled: (enabled: boolean) => void;
}) {
    const reloadToken = useSceneHotReload({ manifest, previewRevision, projectPath });
    const characters = useProjectStore(state => state.characters);
    const macros = useProjectStore(state => state.macros);
    const projectGeneration = useProjectStore(state => state.projectGeneration);
    const voicePreviewRevision = manifest?.voiceMatching ? previewRevision : undefined;
    const { key: canvasKey } = useMemo(() => ({ characters, key: crypto.randomUUID(), localizationReloadKey, macros, manifest, projectGeneration, projectPath, reloadToken, voicePreviewRevision }),
        [characters, localizationReloadKey, macros, manifest, projectGeneration, projectPath, reloadToken, voicePreviewRevision]);

    const engineReference = useEngineBootstrap({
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
    });
    return { canvasKey, engineReference };
}

