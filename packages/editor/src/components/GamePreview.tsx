import type { Script } from '@zeffuro/zerith-core';
import type { FocusEvent } from 'react';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { useEngineLifecycle } from '../hooks/useEngineLifecycle';
import { useEngineMute } from '../hooks/useEngineMute';
import { usePlaybackControl } from '../hooks/usePlaybackControl';
import { usePlaytestPlayback } from '../hooks/usePlaytestPlayback';
import { usePlaytestRunning } from '../hooks/usePlaytestRunning';
import { resolvePreviewLocaleBundle } from '../services/localizationPreview';
import { getPreviewSourceGate, subscribePreviewSourceGate } from '../services/previewSourceGate';
import { useProjectStore } from '../store/storeBootstrap';
import { useConsoleStore } from '../store/useConsoleStore';
import { useEditorStore } from '../store/useEditorStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { editorTheme as t } from '../theme/editorTheme';
import { createGamePreviewAccessibilityAttributes, GAME_PREVIEW_STAGE_ID } from './gamePreviewAccessibility';
import { StagePlacementOverlay } from './StagePlacementOverlay';

export function GamePreview({ script, toolsHost }: { script: Script; toolsHost?: HTMLDivElement }) {
    const { errors } = useSyncExternalStore(subscribePreviewSourceGate, getPreviewSourceGate);
    if (errors.length > 0) return <div id={GAME_PREVIEW_STAGE_ID} role="alert" style={{ color: t.accent.red, padding: 12, whiteSpace: 'pre-wrap' }} tabIndex={-1}>Fix scene source before previewing.{'\n'}{errors.join('\n')}</div>;
    return <ReadyGamePreview script={script} toolsHost={toolsHost} />;
}

function ReadyGamePreview({ script, toolsHost }: { script: Script; toolsHost?: HTMLDivElement }) {
    const sourceGate = useSyncExternalStore(subscribePreviewSourceGate, getPreviewSourceGate);
    // Manifest data
    const {
        activeFile,
        characters,
        items,
        localePaths,
        locales,
        macros,
        manifest,
        projectPath,
        scenePaths,
        scenes,
        treeRevision,
    } = useProjectStore();
    const isMuted = useSettingsStore((state) => state.isMuted);
    // Triggers
    const {
        pauseTrigger,
        playFromIndex,
        playTrigger,
        resumeTrigger,
        stepTrigger,
        stopTrigger,
    } = useEditorStore();
    const previewLocale = useEditorStore((state) => state.previewLocale);
    const setPreviewLogCaptureEnabled = useConsoleStore((state) => state.setPreviewLogCaptureEnabled);

    const canvasReference = useRef<HTMLCanvasElement>(null);
    const containerReference = useRef<HTMLDivElement>(null);
    const [isFocused, setIsFocused] = useState(false);
    const [isPlacing, setIsPlacing] = useState(false);
    const isPlaytestRunning = usePlaytestRunning();
    const isStarted = playTrigger > stopTrigger || isPlaytestRunning;
    const previewAccessibility = useMemo(
        () => createGamePreviewAccessibilityAttributes({ isFocused, isStarted }),
        [isFocused, isStarted],
    );
    const playbackRequestIdReference = useRef(0);
    const { bundle: previewLocaleBundle, locale: resolvedPreviewLocale } = useMemo(
        () => resolvePreviewLocaleBundle(locales, previewLocale, manifest?.localization?.defaultLocale),
        [locales, manifest?.localization?.defaultLocale, previewLocale],
    );
    const localizationReloadKey = useMemo(
        () => `${resolvedPreviewLocale ?? 'source'}:${Object.keys(localePaths).length}:${JSON.stringify(previewLocaleBundle?.namespaces ?? {})}`,
        [localePaths, previewLocaleBundle?.namespaces, resolvedPreviewLocale],
    );
    const scriptReference = useRef(script);
    const projectDataReference = useRef({ characters, items, macros, scenes });
    const activeFileReference = useRef(activeFile);

    const handleFocus = (event: FocusEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setIsFocused(true);
        engineReference.current?.setInputEnabled(!isPlacing && !getPreviewSourceGate().blocked);
    };

    const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        setIsFocused(false);
        engineReference.current?.setInputEnabled(false);
    };

    useEffect(() => {
        scriptReference.current = script;
    }, [script]);

    useEffect(() => {
        projectDataReference.current = {
            characters,
            items,
            macros,
            scenes,
        };
    }, [characters, items, macros, scenes]);

    useEffect(() => {
        activeFileReference.current = activeFile;
    }, [activeFile]);

    const { canvasKey, engineReference } = useEngineLifecycle({
        activeFileReference,
        canvasReference,
        containerReference,
        localizationReloadKey,
        manifest,
        playbackRequestIdReference,
        projectDataReference,
        projectPath,
        scriptReference,
        setPreviewLogCaptureEnabled,
        treeRevision,
    });

    useEngineMute({ engineReferenceRef: engineReference, isMuted });
    const previewSceneName = Object.keys(scenePaths).find(name => scenePaths[name] === activeFile);
    usePlaytestPlayback(projectPath, previewSceneName ? { ...scenes, [previewSceneName]: script } : scenes);

    usePlaybackControl({
        containerReference,
        engineReference,
        pauseTrigger,
        playbackRequestIdRef: playbackRequestIdReference,
        playFromIndex,
        playTrigger,
        resumeTrigger,
        scriptRef: scriptReference,
        stepTrigger,
        stopTrigger,
    });


    return (
        <div
            {...previewAccessibility.container}
            data-stage-placement={isPlacing}
            id={GAME_PREVIEW_STAGE_ID}
            onBlur={handleBlur}
            onFocus={handleFocus}
            ref={containerReference}
            style={{
                backgroundColor: t.bg.preview,
                border: isFocused ? `2px solid ${t.border.focus}` : '2px solid transparent',
                flex: 1,
                height: '100%',
                minHeight: 0,
                outline: 'none',
                overflow: 'hidden',
                position: 'relative',
                transition: 'border-color 0.2s',
                width: '100%',
            }}
        >
            <canvas {...previewAccessibility.canvas} key={canvasKey} ref={canvasReference} />
            {!sourceGate.blocked && <StagePlacementOverlay canvas={canvasReference} container={containerReference} onActiveChange={setIsPlacing} tools={toolsHost} />}
            {sourceGate.blocked && (
                <div role="status" style={{ background: 'rgba(0,0,0,0.75)', color: t.text.muted, left: 0, padding: 8, position: 'absolute', top: 0 }}>
                    {sourceGate.pending ? 'Checking scene source… Preview paused.' : 'Scene source checked. Resume to continue.'}
                </div>
            )}
            {!isFocused && isStarted && !isPlacing && (
                <div
                    {...previewAccessibility.focusHint}
                    style={{
                        background: 'rgba(0,0,0,0.6)',
                        borderRadius: '4px',
                        bottom: 10,
                        color: t.text.muted,
                        fontSize: '10px',
                        padding: '4px 8px',
                        pointerEvents: 'none',
                        position: 'absolute',
                        right: 10,
                    }}
                >
                    Focus Preview to use story controls
                </div>
            )}
        </div>
    );
}
