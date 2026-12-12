import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { useDismissiblePopup } from '../../../hooks/useDismissiblePopup';
import { usePlaytestRunning } from '../../../hooks/usePlaytestRunning';
import { useRecentProjects } from '../../../hooks/useRecentProjects';
import { runSavedContentMigration } from '../../../services/contentMigrationRun';
import { confirmEditorAction } from '../../../services/editorDialogs';
import {
    createEditorUpdateInstallPrompt,
    formatEditorUpdateFlowResult,
    getEditorUpdateFlowResultTone,
    runEditorUpdateCheck,
} from '../../../services/editorUpdateClient';
import { openFirstVnGuide } from '../../../services/firstVn/guide';
import { fsPickDirectory, fsPickProjectManifest } from '../../../services/fs';
import { openLocalizationWorkbenchTab } from '../../../services/localizationWorkbench';
import { openProjectEntry } from '../../../services/openProjectEntry';
import { canContinuePreview, getPreviewSourceGate, subscribePreviewSourceGate } from '../../../services/previewSourceGate';
import { isTauriRuntime } from '../../../services/runtime/runtimeEnvironment';
import { closeEditorWindow, openExternalUrl } from '../../../services/runtime/windowControls';
import { joinSavedProjectPath } from '../../../services/savedProjectInventory';
import { saveAndOpenProjectAs } from '../../../store/actions/projectDestinationActions';
import { beginProjectOpenRequest, executeCloseProjectAction, executeOpenProjectInCurrentWindow } from '../../../store/actions/projectOpenActions';
import { useProjectStore } from '../../../store/storeBootstrap';
import { useScriptStore } from '../../../store/storeBootstrap';
import { useEditorStore } from '../../../store/useEditorStore';
import { useSettingsStore } from '../../../store/useSettingsStore';
import { editorTheme as t } from '../../../theme/editorTheme';
import { openInitialProjectEntry as openInitialProjectEntryModel } from '../../tools/commandPaletteModel';
import { MenuButton } from './MenuButton';
import { MenuDropdown, type MenuItem } from './MenuDropdown';

const REPOSITORY_URL = 'https://github.com/Zeffuro/Zerith';

type MenuKey = 'Debug' | 'Edit' | 'File' | 'Help' | 'Run' | 'View';

export function MenuBar({ uiScale }: { uiScale: number }) {
    const rootReference = useRef<HTMLDivElement>(null);
    const sourceGate = useSyncExternalStore(subscribePreviewSourceGate, getPreviewSourceGate);
    const [openMenu, setOpenMenu] = useState<MenuKey | undefined>();

    const {
        announceOperationStatus,
        captureDockLayoutJson,
        clearAllBreakpoints,
        isPlaybackPaused,
        markManualSave,
        openCommandPalette,
        openExportGameModal,
        openGlobalSearchPopup,
        openGlobalSearchReplacePopup,
        openNewProjectModal,
        openReleaseNotesModal,
        openSettingsModal,
        playTrigger,
        resetDockLayout,
        setDockLayoutJson,
        setUiScale,
        stopTrigger,
        toggleBreakpoint,
        triggerPause,
        triggerPlay,
        triggerResume,
        triggerStep,
        triggerStop,
        uiScale: currentScale,
    } = useEditorStore();
    const { addRecentProject, clearRecentProjects, openRecentProject, recentProjects, supportsRecentProjects } = useRecentProjects();
    const activeDockLayoutPresetId = useSettingsStore((state) => state.activeDockLayoutPresetId);
    const deleteDockLayoutPreset = useSettingsStore((state) => state.deleteDockLayoutPreset);
    const dockLayoutPresets = useSettingsStore((state) => state.dockLayoutPresets);
    const saveDockLayoutPreset = useSettingsStore((state) => state.saveDockLayoutPreset);
    const setActiveDockLayoutPresetId = useSettingsStore((state) => state.setActiveDockLayoutPresetId);

    const {
        activeFile,
        dirtyFiles,
        projectGeneration,
        projectPath,
        saveActiveFileFromCurrentScript,
        saveAllDirtyFiles,
    } = useProjectStore();

    const handleOpenInitialProjectEntry = useCallback(async () => {
        const { expandToPath, manifest, projectPath: currentProjectPath } = useProjectStore.getState();
        await openInitialProjectEntryModel({
            expandToPath,
            manifest,
            openProjectEntry,
            projectPath: currentProjectPath,
        });
    }, []);

    const selectedNodePaths = useEditorStore((state) => state.selectedNodePaths);
    const canRedo = useScriptStore((state) => state.future.length > 0);
    const canUndo = useScriptStore((state) => state.past.length > 0);
    const redo = useScriptStore((state) => state.redo);
    const undo = useScriptStore((state) => state.undo);

    useDismissiblePopup(!!openMenu, rootReference, () => setOpenMenu(undefined));

    const closeMenuAndRestoreFocus = (key: MenuKey) => {
        rootReference.current?.querySelector<HTMLElement>(`[data-menu-button="${CSS.escape(key)}"]`)?.focus();
        setOpenMenu(undefined);
    };

    const handleOpenProject = useCallback(async () => {
        try {
            const selectedProject = await fsPickProjectManifest();

            if (selectedProject) {
                const opened = await executeOpenProjectInCurrentWindow(selectedProject.manifestPath);
                if (opened.status === 'cancelled') return;
                if (supportsRecentProjects) addRecentProject(selectedProject.manifestPath);
                if (opened.status === 'opened-current') await handleOpenInitialProjectEntry();
            }
        } catch (error) {
            console.error('Failed to open project dialog:', error);
        }
    }, [addRecentProject, handleOpenInitialProjectEntry, supportsRecentProjects]);

    const handleOpenRecentProject = useCallback(async (manifestPath: string) => {
        try {
            const opened = await openRecentProject(manifestPath);
            if (opened.status === 'cancelled') return;
            if (supportsRecentProjects) addRecentProject(manifestPath);
            if (opened.status === 'opened-current') await handleOpenInitialProjectEntry();
        } catch (error) {
            console.error('Failed to open recent project:', error);
        }
    }, [addRecentProject, handleOpenInitialProjectEntry, openRecentProject, supportsRecentProjects]);

    const handleRecoverAssetMove = useCallback(async () => {
        const request = beginProjectOpenRequest();
        try {
            const directory = await fsPickDirectory('Select the project folder with the interrupted asset move');
            if (!directory || !request.isCurrent()) return;
            const { promptPendingAssetRefactor } = await import('../../../services/assetRefactorActions');
            if (!request.isCurrent()) return;
            const recovery = await promptPendingAssetRefactor(directory, request.isCurrent);
            if (recovery === 'none') {
                announceOperationStatus('No interrupted asset move was found in that project.');
                return;
            }
            if (recovery !== 'recovered') return;
            const manifestPath = joinSavedProjectPath(directory, 'game.json');
            const opened = await executeOpenProjectInCurrentWindow(manifestPath, { request });
            if (opened.status === 'cancelled') return;
            if (supportsRecentProjects) addRecentProject(manifestPath);
            if (opened.status === 'opened-current') await handleOpenInitialProjectEntry();
        } catch (error) {
            if (request.isCurrent()) announceOperationStatus(error instanceof Error ? error.message : String(error), 'error');
        }
    }, [addRecentProject, announceOperationStatus, handleOpenInitialProjectEntry, supportsRecentProjects]);

    const handleSave = useCallback(async () => {
        if (!activeFile) return;
        markManualSave();
        await saveActiveFileFromCurrentScript();
    }, [activeFile, markManualSave, saveActiveFileFromCurrentScript]);

    const handleSaveAll = useCallback(async () => {
        markManualSave();
        await saveAllDirtyFiles();
    }, [markManualSave, saveAllDirtyFiles]);

    const handleSaveProjectAs = useCallback(async () => {
        if (!projectPath) return;

        try {
            const result = await saveAndOpenProjectAs();
            if (!result) return;

            if (supportsRecentProjects) addRecentProject(result.manifestPath);
            await handleOpenInitialProjectEntry();
        } catch (error) {
            console.error('Failed to save project as:', error);
            announceOperationStatus(error instanceof Error ? error.message : String(error), 'error');
        }
    }, [
        addRecentProject,
        announceOperationStatus,
        handleOpenInitialProjectEntry,
        projectPath,
        supportsRecentProjects,
    ]);

    const handleMigrateProjectContent = useCallback(() => {
        void runSavedContentMigration({ projectGeneration, projectPath });
    }, [projectGeneration, projectPath]);

    const handleExit = useCallback(() => {
        void closeEditorWindow();
    }, []);

    const handleOpenRepository = useCallback(async () => {
        await openExternalUrl(REPOSITORY_URL);
    }, []);

    const handleCheckForUpdates = useCallback(async () => {
        try {
            announceOperationStatus('Checking for editor updates...');
            const result = await runEditorUpdateCheck({
                confirmInstall: async (update) => confirmEditorAction({
                    cancelText: 'Later',
                    confirmText: 'Install',
                    message: await createEditorUpdateInstallPrompt(update),
                    title: 'Install Editor Update',
                }),
                onProgress: ({ downloadedBytes, totalBytes }) => {
                    if (!totalBytes) return;
                    const percent = Math.min(100, Math.round((downloadedBytes / totalBytes) * 100));
                    announceOperationStatus(`Downloading editor update... ${percent}%`);
                },
            });
            announceOperationStatus(formatEditorUpdateFlowResult(result), getEditorUpdateFlowResultTone(result));
        } catch (error) {
            console.error('Editor update check failed:', error);
            announceOperationStatus(`Editor update check failed: ${error instanceof Error ? error.message : String(error)}`, 'error');
        }
    }, [announceOperationStatus]);

    const isPlaytestRunning = usePlaytestRunning();
    const isRunning = playTrigger > stopTrigger || isPlaytestRunning;
    const canContinue = canContinuePreview(sourceGate, isRunning, isPlaybackPaused);
    const canStep = canContinuePreview(sourceGate, isRunning, isPlaybackPaused, false);
            const handleSaveLayoutPreset = useCallback(() => {
                const layoutName = globalThis.prompt('Save current layout as preset', 'My Layout')?.trim();
                if (!layoutName) return;
                const layoutJson = captureDockLayoutJson();
                if (!layoutJson || typeof layoutJson !== 'object') return;
                saveDockLayoutPreset(layoutName, layoutJson);
            }, [captureDockLayoutJson, saveDockLayoutPreset]);

            const handleLoadLayoutPreset = useCallback((presetId: string) => {
                const preset = dockLayoutPresets.find((entry) => entry.id === presetId);
                if (!preset) return;
                setDockLayoutJson(preset.layoutJson);
                setActiveDockLayoutPresetId(preset.id);
            }, [dockLayoutPresets, setActiveDockLayoutPresetId, setDockLayoutJson]);

            const handleResetLayout = useCallback(() => {
                resetDockLayout();
                setActiveDockLayoutPresetId(undefined);
            }, [resetDockLayout, setActiveDockLayoutPresetId]);

            const handleOpenLocalizationEditor = useCallback(() => {
                openLocalizationWorkbenchTab({ query: '' });
            }, []);

    const selectedRootIndex = selectedNodePaths[0]?.length === 1
        && typeof selectedNodePaths[0][0] === 'number'
        ? selectedNodePaths[0][0]
        : undefined;

    const fileItems: MenuItem[] = (() => {
        const hasDirtyFiles = dirtyFiles.size > 0;
        const safeRecentProjects = recentProjects ?? [];
        const openRecentItems: MenuItem[] = safeRecentProjects.length === 0
            ? [{ disabled: true, label: 'No recent projects' }]
            : safeRecentProjects.map((project) => ({
                label: isTauriRuntime() ? `${project.name} - ${project.path}` : project.name,
                onClick: () => { void handleOpenRecentProject(project.path); },
            }));

        const openRecentChildren: MenuItem[] = safeRecentProjects.length === 0
            ? openRecentItems
            : [
                ...openRecentItems,
                { label: 'sep-recent-clear', separator: true },
                { label: 'Clear Recent Projects', onClick: clearRecentProjects },
            ];

        return [
            { label: 'New Project…', onClick: openNewProjectModal, shortcut: 'Ctrl+Shift+N' },
            { label: 'Open Project…', onClick: () => { void handleOpenProject(); }, shortcut: 'Ctrl+O' },
            ...(isTauriRuntime() ? [{ label: 'Recover Asset Move…', onClick: () => { void handleRecoverAssetMove(); } }] : []),
            ...(supportsRecentProjects
                ? [{ children: openRecentChildren, label: `Open Recent (${safeRecentProjects.length})` }]
                : []),
            { label: 'sep-0', separator: true },
            { disabled: !activeFile, label: 'Save', onClick: () => { void handleSave(); }, shortcut: 'Ctrl+S' },
            { disabled: !hasDirtyFiles, label: 'Save All', onClick: () => { void handleSaveAll(); }, shortcut: 'Ctrl+Shift+S' },
            {
                disabled: !projectPath,
                label: 'Save Project As...',
                onClick: () => { void handleSaveProjectAs(); },
                shortcut: 'Ctrl+Alt+Shift+S',
            },
            {
                disabled: !projectPath,
                label: 'Migrate Content Schema...',
                onClick: () => { void handleMigrateProjectContent(); },
            },
            { disabled: !projectPath, label: 'Close Project', onClick: executeCloseProjectAction },
            { label: 'sep-1', separator: true },
            { label: 'Settings…', onClick: openSettingsModal, shortcut: 'Ctrl+Alt+S' },
            { label: 'sep-1a', separator: true },
            { disabled: !projectPath, label: 'Export Game…', onClick: openExportGameModal },
            { label: 'sep-1b', separator: true },
            { label: 'Reset Layout', onClick: handleResetLayout },
            { label: 'sep-1c', separator: true },
            { label: 'Exit', onClick: handleExit },
        ];
    })();

    const editItems = useMemo<MenuItem[]>(
        () =>[
            { disabled: !canUndo, label: 'Undo', onClick: undo, shortcut: 'Ctrl+Z' },
            { disabled: !canRedo, label: 'Redo', onClick: redo, shortcut: 'Ctrl+Y' },
            { label: 'sep-2', separator: true },
            { disabled: false, label: 'Copy', shortcut: 'Ctrl+C' },
            { disabled: false, label: 'Paste', shortcut: 'Ctrl+V' },
        ],[canRedo, canUndo, redo, undo]
    );

    const viewItems = useMemo<MenuItem[]>(
        () =>[
            { label: 'Find in Project…', onClick: openGlobalSearchPopup, shortcut: 'Ctrl+Shift+F' },
            { label: 'Find and Replace in Project…', onClick: openGlobalSearchReplacePopup, shortcut: 'Ctrl+Shift+G' },
            { label: 'Command Palette…', onClick: openCommandPalette, shortcut: 'Ctrl+Shift+P' },
            { disabled: !projectPath, label: 'Localization', onClick: handleOpenLocalizationEditor },
            { disabled: !projectPath, label: 'Playtests', onClick: () => globalThis.dispatchEvent(new CustomEvent('zerith:dock-select', { detail: 'playtests' })) },
            { disabled: !projectPath, label: 'Story map', onClick: () => globalThis.dispatchEvent(new CustomEvent('zerith:dock-select', { detail: 'story_map' })) },
            { label: 'sep-3', separator: true },
            { label: 'Save Layout Preset…', onClick: handleSaveLayoutPreset },
            {
                children: dockLayoutPresets.length === 0
                    ? [{ disabled: true, label: 'No saved presets' }]
                    : dockLayoutPresets.map((preset) => ({
                        label: preset.id === activeDockLayoutPresetId ? `${preset.name} (Active)` : preset.name,
                        onClick: () => handleLoadLayoutPreset(preset.id),
                    })),
                label: 'Load Layout Preset',
            },
            {
                children: dockLayoutPresets.length === 0
                    ? [{ disabled: true, label: 'No saved presets' }]
                    : dockLayoutPresets.map((preset) => ({
                        danger: true,
                        label: preset.name,
                        onClick: () => deleteDockLayoutPreset(preset.id),
                    })),
                label: 'Delete Layout Preset',
            },
            { label: 'Reset Layout to Default', onClick: handleResetLayout },
            { label: 'sep-3a', separator: true },
            { label: 'Zoom In', onClick: () => setUiScale(Math.min(1.5, currentScale + 0.1)), shortcut: 'Ctrl+=' },
            { label: 'Zoom Out', onClick: () => setUiScale(Math.max(0.8, currentScale - 0.1)), shortcut: 'Ctrl+-' },
            { label: 'Reset Zoom', onClick: () => setUiScale(1), shortcut: 'Ctrl+0' },
        ],
        [
            activeDockLayoutPresetId,
            currentScale,
            deleteDockLayoutPreset,
            dockLayoutPresets,
            handleLoadLayoutPreset,
            handleOpenLocalizationEditor,
            handleResetLayout,
            handleSaveLayoutPreset,
            openCommandPalette,
            openGlobalSearchPopup,
            openGlobalSearchReplacePopup,
            projectPath,
            setUiScale,
        ]
    );

    const runItems = useMemo<MenuItem[]>(
        () =>[
            { disabled: sourceGate.transferring, label: 'Play', onClick: triggerPlay },
            { label: 'Stop', onClick: triggerStop, shortcut: 'Shift+F5' },
        ],
        [sourceGate.transferring, triggerPlay, triggerStop]
    );

    const debugItems: MenuItem[] = [
        {
            disabled: !canContinue,
            label: 'Continue',
            onClick: triggerResume,
            shortcut: 'F5',
        },
        {
            disabled: !isRunning || isPlaybackPaused || sourceGate.blocked,
            label: 'Pause',
            onClick: triggerPause,
            shortcut: 'F6',
        },
        {
            disabled: !canStep,
            label: 'Step Over',
            onClick: triggerStep,
            shortcut: 'F10',
        },
        {
            disabled: true,
            label: 'Step Into',
            shortcut: 'F11',
        },
        {
            disabled: true,
            label: 'Step Out',
            shortcut: 'Shift+F11',
        },
        {
            disabled: !activeFile || selectedRootIndex === undefined,
            label: 'Toggle Breakpoint',
            onClick: () => {
                if (!activeFile || selectedRootIndex === undefined) return;
                toggleBreakpoint(activeFile, selectedRootIndex);
            },
            shortcut: 'F9',
        },
        { label: 'Clear All Breakpoints', onClick: clearAllBreakpoints },
        { label: 'sep-debug-1', separator: true },
        { disabled: sourceGate.transferring, label: 'Start Playback', onClick: triggerPlay },
        { disabled: !isRunning, label: 'Stop Playback', onClick: triggerStop, shortcut: 'Shift+F5' },
    ];

    const helpItems = useMemo<MenuItem[]>(
        () =>[
            { label: 'Your First Visual Novel', onClick: openFirstVnGuide },
            { label: 'GitHub Repository', onClick: () => { void handleOpenRepository(); } },
            {
                disabled: !isTauriRuntime(),
                label: 'Check for Updates...',
                onClick: () => { void handleCheckForUpdates(); },
            },
            { label: 'Release Notes...', onClick: openReleaseNotesModal },
            { disabled: true, label: 'About Zerith Editor' },
        ],
        [handleCheckForUpdates, handleOpenRepository, openReleaseNotesModal]
    );

    const menuMap: Record<MenuKey, MenuItem[]> = {
        Debug: debugItems,
        Edit: editItems,
        File: fileItems,
        Help: helpItems,
        Run: runItems,
        View: viewItems,
    };

    const keys: MenuKey[] =['File', 'Edit', 'View', 'Run', 'Debug', 'Help'];

    return (
        <div
            onKeyDown={(event) => {
                if (!openMenu || event.key !== 'Escape') return;
                event.preventDefault();
                event.stopPropagation();
                closeMenuAndRestoreFocus(openMenu);
            }}
            ref={rootReference}
            style={{
                alignItems: 'center',
                background: t.bg.panelAlt,
                borderBottom: `1px solid ${t.border.subtle}`,
                display: 'flex',
                gap: `${2 * uiScale}px`,
                height: `${28 * uiScale}px`,
                minHeight: `${28 * uiScale}px`,
                padding: `0 ${8 * uiScale}px`,
                position: 'relative',
                zIndex: 3000,
            }}
        >
            {keys.map((k) => (
                <MenuButton
                    active={openMenu === k}
                    key={k}
                    label={k}
                    onClick={() => setOpenMenu((previous) => (previous === k ? undefined : k))}
                    onMouseEnter={() => {
                        setOpenMenu((current) => (current && current !== k ? k : current));
                    }}
                    uiScale={uiScale}
                >
                    <MenuDropdown
                        items={menuMap[k]}
                        onItemSelected={() => closeMenuAndRestoreFocus(k)}
                        uiScale={uiScale}
                    />
                </MenuButton>
            ))}
        </div>
    );
}


