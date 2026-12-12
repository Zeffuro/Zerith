import { Focus, FolderOpen, Languages, MonitorDot, Pause, Play, Save, SkipForward, Square, Volume2, VolumeX, ZoomIn, ZoomOut } from 'lucide-react';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { usePlaytestRunning } from '../../hooks/usePlaytestRunning';
import { fsPickProjectManifest } from '../../services/fs';
import { SOURCE_PREVIEW_LOCALE } from '../../services/localizationPreview';
import { openProjectEntry } from '../../services/openProjectEntry';
import { canContinuePreview, getPreviewSourceGate, subscribePreviewSourceGate } from '../../services/previewSourceGate';
import { isTauriRuntime } from '../../services/runtime/runtimeEnvironment';
import { executeOpenProjectInCurrentWindow } from '../../store/actions/projectOpenActions';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { editorTheme as t } from '../../theme/editorTheme';
import { GAME_PREVIEW_STAGE_ID } from '../gamePreviewAccessibility';
import { openInitialProjectEntry as openInitialProjectEntryModel } from '../tools/commandPaletteModel';
import { ThemeMenu } from './menus/ThemeMenu';

export function Toolbar() {
    const isPlaytestRunning = usePlaytestRunning();
    const sourceGate = useSyncExternalStore(subscribePreviewSourceGate, getPreviewSourceGate);
    const { activeFile, locales, manifest, saveActiveFileFromCurrentScript } = useProjectStore();
    const isMuted = useSettingsStore((state) => state.isMuted);
    const setIsMuted = useSettingsStore((state) => state.setIsMuted);
    const setThemeKey = useSettingsStore((state) => state.setThemeKey);
    const customThemes = useSettingsStore((state) => state.customThemes);
    const themeKey = useSettingsStore((state) => state.themeKey);
    const {
        addRecentProject,
        isPlaybackPaused,
        playTrigger,
        resetDockLayout,
        setUiScale,
        stopTrigger,
        triggerPause,
        triggerPlay,
        triggerResume,
        triggerStep,
        triggerStop,
        uiScale,
    } = useEditorStore();
    const previewLocale = useEditorStore((state) => state.previewLocale);
    const setPreviewLocale = useEditorStore((state) => state.setPreviewLocale);

    const handleOpenInitialProjectEntry = async () => {
        const { expandToPath, manifest, projectPath } = useProjectStore.getState();
        await openInitialProjectEntryModel({
            expandToPath,
            manifest,
            openProjectEntry,
            projectPath,
        });
    };

    const handleOpenProject = async () => {
        try {
            const selectedProject = await fsPickProjectManifest();

            if (selectedProject) {
                const opened = await executeOpenProjectInCurrentWindow(selectedProject.manifestPath);
                if (opened.status === 'cancelled') return;
                if (isTauriRuntime()) addRecentProject(selectedProject.manifestPath);
                if (opened.status === 'opened-current') await handleOpenInitialProjectEntry();
            }
        } catch (error) {
            console.error('Failed to open project dialog:', error);
        }
    };

    const handleSave = async () => {
        if (!activeFile) return;
        await saveActiveFileFromCurrentScript();
    };

    const pad = `${6 * uiScale}px`;
    const iconSize = 16 * uiScale;
    const isRunning = playTrigger > stopTrigger || isPlaytestRunning;
    const canContinue = canContinuePreview(sourceGate, isRunning, isPlaybackPaused);
    const canStep = canContinuePreview(sourceGate, isRunning, isPlaybackPaused, false);
    const pauseReference = useRef<HTMLButtonElement>(null);
    const resumeReference = useRef<HTMLButtonElement>(null);
    const playReference = useRef<HTMLButtonElement>(null);
    const focusAfterPlaybackChange = useRef<'pause' | 'resume' | undefined>(undefined);
    useLayoutEffect(() => {
        const request = focusAfterPlaybackChange.current;
        if (!request || sourceGate.transferring || (isRunning && !sourceGate.blocked && (request === 'resume') !== isPlaybackPaused)) return;
        focusAfterPlaybackChange.current = undefined;
        const previous = request === 'pause' ? resumeReference.current : pauseReference.current;
        const next = isRunning && !sourceGate.blocked ? (request === 'pause' ? pauseReference.current : resumeReference.current) : playReference.current;
        if (document.activeElement === previous || document.activeElement === document.body) next?.focus();
    }, [isPlaybackPaused, isRunning, sourceGate.blocked, sourceGate.transferring]);
    const toggleMute = () => setIsMuted(!isMuted);
    const focusPreview = () => {
        globalThis.dispatchEvent(new CustomEvent('zerith:dock-select', { detail: 'preview' }));
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`#${GAME_PREVIEW_STAGE_ID}`)?.focus());
    };
    const localeIds = Object.keys(locales).toSorted((left, right) => left.localeCompare(right));
    const manifestDefaultLocale = manifest?.localization?.defaultLocale;
    const selectedPreviewLocale = previewLocale
        ?? (manifestDefaultLocale && localeIds.includes(manifestDefaultLocale) ? manifestDefaultLocale : SOURCE_PREVIEW_LOCALE);

    return (
        <div
            style={{
                alignItems: 'center',
                backgroundColor: t.bg.panelAlt,
                borderBottom: `1px solid ${t.border.input}`,
                boxSizing: 'border-box',
                display: 'flex',
                gap: `${6 * uiScale}px`,
                height: '100%',
                overflowX: 'auto',
                padding: `0 ${10 * uiScale}px`,
                scrollbarWidth: 'none',
                width: '100%',
            }}
        >
            <strong style={{ color: t.text.primary, fontSize: '0.95em', marginRight: `${8 * uiScale}px`, whiteSpace: 'nowrap' }}>
                Zerith Editor
            </strong>

            <button className="toolbar-btn" onClick={() => { void handleOpenProject(); }} style={{ padding: pad }} title="Open Project">
                <FolderOpen size={iconSize} />
            </button>
            <button className="toolbar-btn" onClick={() => { void handleSave(); }} style={{ padding: pad }} title="Save Active File">
                <Save size={iconSize} />
            </button>

            <button className="toolbar-btn" onClick={resetDockLayout} style={{ padding: pad }} title="Reset UI Layout">
                <MonitorDot size={iconSize} />
            </button>


            <div style={{ alignItems: 'center', display: 'flex', marginLeft: '4px' }}>
                <ThemeMenu customThemes={customThemes} onSelect={setThemeKey} selectedKey={themeKey} uiScale={uiScale} />
            </div>

            <div aria-label="Preview controls" data-preview-toolbar role="group" style={{ display: 'flex', gap: '4px', marginLeft: 'auto' }}>
                <label
                    style={{
                        alignItems: 'center',
                        display: 'inline-flex',
                        gap: `${4 * uiScale}px`,
                        marginRight: `${4 * uiScale}px`,
                    }}
                    title="Preview locale"
                >
                    <Languages color={t.text.muted} size={iconSize} />
                    <select
                        aria-label="Preview locale"
                        disabled={localeIds.length === 0}
                        onChange={(event) => setPreviewLocale(event.currentTarget.value)}
                        style={{
                            background: t.bg.input,
                            border: `1px solid ${t.border.input}`,
                            borderRadius: t.radius.sm,
                            color: t.text.primary,
                            fontSize: `${12 * uiScale}px`,
                            maxWidth: `${120 * uiScale}px`,
                            minWidth: `${84 * uiScale}px`,
                            padding: `${5 * uiScale}px ${6 * uiScale}px`,
                        }}
                        value={selectedPreviewLocale}
                    >
                        <option value={SOURCE_PREVIEW_LOCALE}>Source text</option>
                        {localeIds.map((locale) => (
                            <option key={locale} value={locale}>{locale}</option>
                        ))}
                    </select>
                </label>
                <button className="toolbar-btn" onClick={toggleMute} style={{ padding: pad }} title={isMuted ? 'Unmute Audio' : 'Mute Audio'}>
                    {isMuted ? <VolumeX color={t.accent.red} size={iconSize} /> : <Volume2 size={iconSize} />}
                </button>
                <button
                    aria-label="Pause Preview"
                    className="toolbar-btn"
                    disabled={!isRunning || isPlaybackPaused || sourceGate.blocked}
                    onClick={(event) => {
                        if (event.currentTarget.matches(':focus-visible')) focusAfterPlaybackChange.current = 'resume';
                        triggerPause();
                    }}
                    ref={pauseReference}
                    style={{ padding: pad }}
                    title="Pause Preview"
                >
                    <Pause size={iconSize} />
                </button>
                <button
                    aria-label="Resume Preview"
                    className="toolbar-btn"
                    disabled={!canContinue}
                    onClick={(event) => {
                        if (event.currentTarget.matches(':focus-visible')) focusAfterPlaybackChange.current = 'pause';
                        triggerResume();
                    }}
                    ref={resumeReference}
                    style={{ padding: pad }}
                    title="Resume Preview"
                >
                    <Play size={iconSize} />
                </button>
                <button
                    aria-label="Step Over"
                    className="toolbar-btn"
                    disabled={!canStep}
                    onClick={triggerStep}
                    style={{ padding: pad }}
                    title="Step Over"
                >
                    <SkipForward size={iconSize} />
                </button>
                <button aria-label="Stop Preview" className="toolbar-btn danger" onClick={triggerStop} style={{ padding: pad }} title="Stop Preview">
                    <Square fill="currentColor" size={iconSize} />
                </button>
                <button aria-label="Play Preview" className="toolbar-btn primary" disabled={sourceGate.transferring || (sourceGate.waitingForRuntime && !sourceGate.pending && sourceGate.errors.length === 0)} onClick={triggerPlay} ref={playReference} style={{ padding: pad }} title="Play Preview">
                    <Play fill="currentColor" size={iconSize} />
                </button>
                <button aria-controls={GAME_PREVIEW_STAGE_ID} aria-label="Focus Preview" className="toolbar-btn" onClick={focusPreview} style={{ padding: pad }} title="Focus Preview">
                    <Focus size={iconSize} />
                </button>
            </div>

            <div
                style={{
                    alignItems: 'center',
                    borderLeft: `1px solid ${t.border.subtle}`,
                    display: 'flex',
                    gap: '2px',
                    marginLeft: `${10 * uiScale}px`,
                    paddingLeft: `${10 * uiScale}px`,
                }}
            >
                <button className="toolbar-btn" onClick={() => setUiScale(Math.max(0.8, uiScale - 0.1))} style={{ padding: pad }} title="Zoom Out UI">
                    <ZoomOut size={iconSize} />
                </button>
                <span style={{ color: t.text.normal, fontSize: '0.85em', minWidth: `${34 * uiScale}px`, textAlign: 'center' }}>
                    {Math.round(uiScale * 100)}%
                </span>
                <button className="toolbar-btn" onClick={() => setUiScale(Math.min(1.5, uiScale + 0.1))} style={{ padding: pad }} title="Zoom In UI">
                    <ZoomIn size={iconSize} />
                </button>
            </div>
        </div>
    );
}
