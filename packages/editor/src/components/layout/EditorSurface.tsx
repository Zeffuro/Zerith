import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';

import type { ScriptViewMode, WorkbenchResourceKind, WorkbenchTab } from '../../store/workbench/types';

import { currentSceneDocument } from '../../services/sceneDocuments/authority';
import { flushSceneDocument } from '../../services/sceneDocuments/compilation';
import { closeSceneDocumentHistoryGroup } from '../../services/sceneDocuments/history';
import { isWriterScenePath } from '../../services/sceneDocuments/reader';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { resolveComponentScale, editorTheme as t } from '../../theme/editorTheme';
import { AssetPreviewPanel } from '../tools/AssetPreviewPanel';
import { LocalizationPanel } from '../tools/LocalizationPanel';
import { Timeline } from './timeline/Timeline';
import { GitDiffViewer } from './workbench/GitDiffViewer';

const NarrativeSourceEditor = lazy(() => import('./workbench/NarrativeSourceEditor').then(m => ({ default: m.NarrativeSourceEditor })));
const ScriptJsonEditor = lazy(() => import('./workbench/ScriptJsonEditor').then((m) => ({ default: m.ScriptJsonEditor })));
const SceneSourceEditor = lazy(() => import('./workbench/SceneSourceEditor').then(m => ({ default: m.SceneSourceEditor })));
const ManifestEditor = lazy(() => import('./workbench/ManifestEditor').then((m) => ({ default: m.ManifestEditor })));
const EngineConfigEditor = lazy(() => import('./workbench/EngineConfigEditor').then((m) => ({ default: m.EngineConfigEditor })));
const ItemsEditor = lazy(() => import('./workbench/ItemsEditor').then((m) => ({ default: m.ItemsEditor })));
const CharactersEditor = lazy(() => import('./workbench/CharactersEditor').then((m) => ({ default: m.CharactersEditor })));
const FirstVnGuide = lazy(() => import('../project/FirstVnGuide').then(m => ({ default: m.FirstVnGuide })));
const SpritesheetEditorPanel = lazy(() => import('../editors/SpritesheetEditorPanel').then((m) => ({ default: m.SpritesheetEditorPanel })));
const AudiosheetEditorPanel = lazy(() => import('../editors/AudiosheetEditorPanel').then((m) => ({ default: m.AudiosheetEditorPanel })));

type ToggleableWorkbenchKind = Extract<WorkbenchResourceKind, 'characters' | 'engineConfig' | 'items' | 'macros' | 'manifest' | 'script'>;

type ViewToggleToolbarProperties = {
    currentView: ScriptViewMode;
    onToggle: (view: ScriptViewMode) => void;
    sourceLabel?: string;
    timelineLabel?: 'Timeline' | 'Visual';
    uiScale: number;
};


export function EditorSurface() {
    const globalUiScale = useEditorStore((s) => s.uiScale);
    const editorScale = useSettingsStore((state) => state.editorScale);
    const uiScale = resolveComponentScale(globalUiScale, editorScale);
    const activeTab = useWorkbenchStore((s) => s.activeTab());
    const lastScriptView = useWorkbenchStore((s) => s.lastScriptView);
    const lastMacrosView = useWorkbenchStore((s) => s.lastMacrosView);
    const lastManifestView = useWorkbenchStore((s) => s.lastManifestView);
    const lastEngineConfigView = useWorkbenchStore((s) => s.lastEngineConfigView);
    const lastItemsView = useWorkbenchStore((s) => s.lastItemsView);
    const lastCharactersView = useWorkbenchStore((s) => s.lastCharactersView);
    const lastSpritesheetView = useWorkbenchStore((s) => s.lastSpritesheetView);
    const lastAudiosheetView = useWorkbenchStore((s) => s.lastAudiosheetView);
    const setLastScriptView = useWorkbenchStore((s) => s.setLastScriptView);
    const setLastMacrosView = useWorkbenchStore((s) => s.setLastMacrosView);
    const setLastManifestView = useWorkbenchStore((s) => s.setLastManifestView);
    const setLastEngineConfigView = useWorkbenchStore((s) => s.setLastEngineConfigView);
    const setLastItemsView = useWorkbenchStore((s) => s.setLastItemsView);
    const setLastCharactersView = useWorkbenchStore((s) => s.setLastCharactersView);
    const setLastSpritesheetView = useWorkbenchStore((s) => s.setLastSpritesheetView);
    const setLastAudiosheetView = useWorkbenchStore((s) => s.setLastAudiosheetView);

    const jsonEditor = (
        <Suspense fallback={<div style={{ opacity: 0.7, padding: 12 }}>Loading JSON editor...</div>}>
            <ScriptJsonEditor uiScale={uiScale} />
        </Suspense>
    );

    const manifestEditor = (
        <Suspense fallback={<div style={{ opacity: 0.7, padding: 12 }}>Loading Manifest editor...</div>}>
            <ManifestEditor uiScale={uiScale} />
        </Suspense>
    );

    const itemsEditor = (
        <Suspense fallback={<div style={{ opacity: 0.7, padding: 12 }}>Loading Items editor...</div>}>
            <ItemsEditor uiScale={uiScale} />
        </Suspense>
    );

    const engineConfigEditor = (
        <Suspense fallback={<div style={{ opacity: 0.7, padding: 12 }}>Loading Engine Config editor...</div>}>
            <EngineConfigEditor uiScale={uiScale} />
        </Suspense>
    );

    const charactersEditor = (
        <Suspense fallback={<div style={{ opacity: 0.7, padding: 12 }}>Loading Characters editor...</div>}>
            <CharactersEditor uiScale={uiScale} />
        </Suspense>
    );

    if (!activeTab) return <div style={{ opacity: 0.7, padding: 16 }}>Open a file from Explorer.</div>;
    if (activeTab.kind === 'firstVnGuide') return <Suspense fallback={<div>Loading tutorial...</div>}><FirstVnGuide step={activeTab.tutorialStep ?? 1} tabId={activeTab.id} uiScale={uiScale} /></Suspense>;
    if (activeTab.kind === 'narrativeSource' && activeTab.narrativeSource) return <Suspense fallback={<div>Loading source snapshot...</div>}><NarrativeSourceEditor key={activeTab.id} snapshot={activeTab.narrativeSource} /></Suspense>;
    if (activeTab.kind === 'script' && isWriterScenePath(activeTab.path)) {
        return <WriterSceneSurface tab={activeTab} uiScale={uiScale} />;
    }

    const kindEditorMap: Record<
        ToggleableWorkbenchKind,
        {
            currentView: ScriptViewMode;
            editor: ReactNode;
            onToggle: (view: ScriptViewMode) => void;
            timelineLabel: 'Timeline' | 'Visual';
        }
    > = {
        characters: {
            currentView: lastCharactersView,
            editor: charactersEditor,
            onToggle: setLastCharactersView,
            timelineLabel: 'Visual',
        },
        engineConfig: {
            currentView: lastEngineConfigView,
            editor: engineConfigEditor,
            onToggle: setLastEngineConfigView,
            timelineLabel: 'Visual',
        },
        items: {
            currentView: lastItemsView,
            editor: itemsEditor,
            onToggle: setLastItemsView,
            timelineLabel: 'Visual',
        },
        macros: {
            currentView: lastMacrosView,
            editor: <Timeline />,
            onToggle: setLastMacrosView,
            timelineLabel: 'Timeline',
        },
        manifest: {
            currentView: lastManifestView,
            editor: manifestEditor,
            onToggle: setLastManifestView,
            timelineLabel: 'Visual',
        },
        script: {
            currentView: lastScriptView,
            editor: <Timeline />,
            onToggle: setLastScriptView,
            timelineLabel: 'Timeline',
        },
    };

    if (activeTab.kind === 'asset') return <AssetPreviewPanel uiScale={uiScale} />;

    if (activeTab.kind === 'localization') {
        return (
            <LocalizationPanel
                initialLocale={activeTab.localizationInitialLocale}
                initialNamespace={activeTab.localizationInitialNamespace}
                initialQuery={activeTab.localizationFilter}
                initialStatus={activeTab.localizationInitialStatus}
            />
        );
    }

    if (activeTab.kind === 'gitDiff') {
        return <GitDiffViewer tab={activeTab} uiScale={uiScale} />;
    }

    if (activeTab.kind in kindEditorMap) {
        const kindEditor = kindEditorMap[activeTab.kind as ToggleableWorkbenchKind];

        return (
            <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%' }}>
                <ViewToggleToolbar
                    currentView={kindEditor.currentView}
                    onToggle={kindEditor.onToggle}
                    timelineLabel={kindEditor.timelineLabel}
                    uiScale={uiScale}
                />
                {kindEditor.currentView === 'json' ? jsonEditor : kindEditor.editor}
            </div>
        );
    }

    if (activeTab.kind === 'spritesheet') {
        return (
            <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%' }}>
                <ViewToggleToolbar currentView={lastSpritesheetView} onToggle={setLastSpritesheetView} timelineLabel="Visual" uiScale={uiScale} />
                {lastSpritesheetView === 'json' ? (
                    jsonEditor
                ) : (
                    <Suspense fallback={<div style={{ opacity: 0.7, padding: 12 }}>Loading Spritesheet editor...</div>}>
                        <SpritesheetEditorPanel tab={activeTab} />
                    </Suspense>
                )}
            </div>
        );
    }

    if (activeTab.kind === 'audiosheet') {
        return (
            <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%' }}>
                <ViewToggleToolbar currentView={lastAudiosheetView} onToggle={setLastAudiosheetView} timelineLabel="Visual" uiScale={uiScale} />
                {lastAudiosheetView === 'json' ? (
                    jsonEditor
                ) : (
                    <Suspense fallback={<div style={{ opacity: 0.7, padding: 12 }}>Loading Audiosheet editor...</div>}>
                        <AudiosheetEditorPanel tab={activeTab} />
                    </Suspense>
                )}
            </div>
        );
    }

    return jsonEditor;
}

function ViewToggleToolbar({ currentView, onToggle, sourceLabel = 'JSON', timelineLabel = 'Timeline', uiScale }: ViewToggleToolbarProperties) {
    const viewButton = (active: boolean) => ({
        background: active ? t.bg.selected : t.bg.panel,
        border: `1px solid ${active ? t.border.accent : t.border.button}`,
        borderRadius: t.radius.sm,
        color: active ? t.text.primary : t.text.normal,
        cursor: 'pointer',
        fontSize: `${12 * uiScale}px`,
        padding: `${4 * uiScale}px ${10 * uiScale}px`,
    });

    return (
        <div
            style={{
                alignItems: 'center',
                background: t.bg.panel,
                borderBottom: `1px solid ${t.border.subtle}`,
                display: 'flex',
                gap: `${6 * uiScale}px`,
                minWidth: 0,
                padding: `${6 * uiScale}px`,
            }}
        >
            <button aria-pressed={currentView === 'timeline'} onClick={() => onToggle('timeline')} style={viewButton(currentView === 'timeline')}>
                {timelineLabel}
            </button>
            <button aria-pressed={currentView === 'json'} onClick={() => onToggle('json')} style={viewButton(currentView === 'json')}>
                {sourceLabel}
            </button>
            <span style={{ color: t.text.muted, fontSize: `${12 * uiScale}px`, marginLeft: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                Current: {currentView}
            </span>
        </div>
    );
}

function WriterSceneSurface({ tab, uiScale }: { tab: WorkbenchTab; uiScale: number }) {
    const projectGeneration = useProjectStore(state => state.projectGeneration);
    useProjectStore(state => state.sceneDocuments);
    const lastScriptView = useWorkbenchStore(state => state.lastScriptView);
    const setLastScriptView = useWorkbenchStore(state => state.setLastScriptView);
    const document = currentSceneDocument(tab.path);
    const valid = document?.status === 'settled' && document.result.success;
    const showTimeline = valid && lastScriptView === 'timeline';
    const sourceKey = JSON.stringify([projectGeneration, tab.id, tab.path, document?.epoch ?? 0]);
    const sourceReference = useRef<HTMLDivElement>(null);
    const [heldSource, setHeldSource] = useState<{ key: string }>();
    const [sourceMount, setSourceMount] = useState({ revision: 0, timeline: showTimeline });
    if (sourceMount.timeline !== showTimeline) {
        // A returning Writer needs a fresh model, even if the hidden editor is still retiring.
        setSourceMount({ revision: sourceMount.revision + (showTimeline ? 0 : 1), timeline: showTimeline });
        if (!showTimeline) setHeldSource(undefined);
    } else if (heldSource && heldSource.key !== sourceKey) setHeldSource(undefined);
    const retainSource = showTimeline && heldSource?.key === sourceKey;

    useEffect(() => {
        if (!retainSource) return;
        const release = () => setHeldSource(current => current === heldSource ? undefined : current);
        // Let the Timeline paint before disposing Monaco, even on a focused click.
        let nextFrame = 0;
        const firstFrame = requestAnimationFrame(() => { nextFrame = requestAnimationFrame(release); });
        const timeout = setTimeout(release, 250);
        return () => {
            cancelAnimationFrame(firstFrame);
            cancelAnimationFrame(nextFrame);
            clearTimeout(timeout);
        };
    }, [heldSource, retainSource]);

    const toggleView = (view: ScriptViewMode) => {
        closeSceneDocumentHistoryGroup(tab.path);
        if (view === 'timeline') {
            const settled = flushSceneDocument(tab.path, 'visual view');
            if (settled?.status === 'settled' && settled.result.success) {
                if (!showTimeline && sourceReference.current?.hasAttribute('data-writer-ready')) setHeldSource({ key: sourceKey });
                setLastScriptView(view);
                return;
            }
            setLastScriptView('json');
        } else setLastScriptView(view);
    };

    return <div style={{ display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%' }}>
        <ViewToggleToolbar currentView={valid ? lastScriptView : 'json'} onToggle={toggleView} sourceLabel="Source" uiScale={uiScale} />
        {showTimeline && <Timeline />}
        {(!showTimeline || retainSource) && <Suspense fallback={showTimeline ? undefined : <div>Loading source editor...</div>}>
            <SceneSourceEditor hidden={showTimeline} key={`${sourceKey}:${sourceMount.revision}`} surfaceReference={sourceReference} uiScale={uiScale} />
        </Suspense>}
    </div>;
}

