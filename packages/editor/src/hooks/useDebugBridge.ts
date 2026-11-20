import type { Engine } from '@zeffuro/zerith-core';
import type { RefObject } from 'react';

import { DOCK_PANELS } from '../components/layout/dock/dockPanelIds';
import { debugExecutionEpoch, isDebugExecutionOwned } from '../services/debugExecutionScope';
import { openJsonEntry } from '../services/openProjectEntry';
import { openWriterSceneDocument } from '../services/sceneDocuments/open';
import { isWriterScenePath } from '../services/sceneDocuments/reader';
import { useProjectStore } from '../store/storeBootstrap';
import { useEditorStore } from '../store/useEditorStore';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';

export function attachLegacyDebugBridge(engine: Engine, activeFileReference: RefObject<string | undefined>) {
    let disposed = false, publication = 0, retired = false, sequence = 0;
    const events = engine.events, flow = engine.flow;
    let previousProject = useProjectStore.getState();
    const projectOwner = previousProject;
    const active = () => {
        const project = useProjectStore.getState();
        if (engine.flow !== flow || engine.events !== events || useEngineBridgeStore.getState().engine !== engine
            || project.projectGeneration !== projectOwner.projectGeneration || project.projectPath !== projectOwner.projectPath || project.manifest !== projectOwner.manifest) retired = true;
        return !disposed && !retired;
    };
    const invalidateSource = () => {
        const project = useProjectStore.getState();
        if (project.projectGeneration !== projectOwner.projectGeneration || project.projectPath !== projectOwner.projectPath || project.manifest !== projectOwner.manifest) retired = true;
        if (project.projectGeneration !== previousProject.projectGeneration || project.projectPath !== previousProject.projectPath
            || project.manifest !== previousProject.manifest || project.treeRevision !== previousProject.treeRevision) sequence++;
        previousProject = project;
    };
    const unsubscribeProject = useProjectStore.subscribe(invalidateSource);
    const unsubscribeEngine = useEngineBridgeStore.subscribe(() => { if (useEngineBridgeStore.getState().engine !== engine) { retired = true; sequence++; } });
    const onFlowCommand = (sceneName: string, index: number) => {
        if (!active() || isDebugExecutionOwned(engine) || flow.isRestoringPresentation) return;
        const epoch = debugExecutionEpoch(engine), notification = ++publication;
        const editorState = useEditorStore.getState();
        editorState.setActiveExecutionPath([index]);
        if (!active() || notification !== publication || epoch !== debugExecutionEpoch(engine) || isDebugExecutionOwned(engine)) return;

        const breakpointFilePath = getSceneDebugFilePath(sceneName, activeFileReference.current);
        if (breakpointFilePath && editorState.breakpoints[breakpointFilePath]?.includes(index)) {
            engine.pause();
        }
    };

    const onFlowPaused = (_sceneName: string, index: number) => {
        if (!active() || isDebugExecutionOwned(engine) || flow.isRestoringPresentation) return;
        const epoch = debugExecutionEpoch(engine), notification = ++publication;
        useEditorStore.getState().setActiveExecutionPath([index]);
        if (active() && notification === publication && epoch === debugExecutionEpoch(engine) && !isDebugExecutionOwned(engine)) useEditorStore.getState().setPlaybackPaused(true);
    };

    const onFlowResumed = (_sceneName: string, index: number) => {
        if (!active() || isDebugExecutionOwned(engine) || flow.isRestoringPresentation) return;
        const epoch = debugExecutionEpoch(engine), notification = ++publication;
        useEditorStore.getState().setActiveExecutionPath([index]);
        if (active() && notification === publication && epoch === debugExecutionEpoch(engine) && !isDebugExecutionOwned(engine)) useEditorStore.getState().setPlaybackPaused(false);
    };

    const onFlowSceneEntered = (sceneName: string, index: number) => {
        const request = ++sequence;
        if (!active() || isDebugExecutionOwned(engine) || flow.isRestoringPresentation) return;
        const epoch = debugExecutionEpoch(engine), notification = ++publication, project = useProjectStore.getState();
        useEditorStore.getState().setActiveExecutionPath([index]);
        if (sceneName === 'preview' || notification !== publication) return;
        const owns = () => active() && request === sequence && debugExecutionEpoch(engine) === epoch && !isDebugExecutionOwned(engine)
            && useProjectStore.getState().projectGeneration === project.projectGeneration && useProjectStore.getState().projectPath === project.projectPath
            && useProjectStore.getState().manifest === project.manifest && useProjectStore.getState().treeRevision === project.treeRevision;
        void syncEditorToEnteredScene(sceneName, owns).catch(() => {});
    };

    events.on('flow:command', onFlowCommand);
    events.on('flow:paused', onFlowPaused);
    events.on('flow:resumed', onFlowResumed);
    events.on('flow:scene_entered', onFlowSceneEntered);

    return () => {
        disposed = true; sequence++;
        unsubscribeProject(); unsubscribeEngine();
        events.off('flow:command', onFlowCommand);
        events.off('flow:paused', onFlowPaused);
        events.off('flow:resumed', onFlowResumed);
        events.off('flow:scene_entered', onFlowSceneEntered);
    };
}

export function useDebugBridge() { return { attachDebugBridge: attachLegacyDebugBridge }; }

function getSceneDebugFilePath(sceneName: string, fallbackActiveFile?: string): string | undefined {
    if (sceneName === 'preview') {
        return fallbackActiveFile;
    }

    const { manifest, projectPath } = useProjectStore.getState();
    const scenePathFromManifest = manifest?.scenes?.[sceneName];
    if (projectPath && typeof scenePathFromManifest === 'string') {
        return resolveProjectPath(projectPath, scenePathFromManifest);
    }

    if (!projectPath || !/\.(?:json|zerith)$/iu.test(sceneName)) return undefined;
    return resolveProjectPath(projectPath, sceneName);
}

function resolveProjectPath(projectPath: string, targetPath: string): string {
    if (targetPath.startsWith('/') || targetPath.startsWith('\\')) {
        return `${projectPath}${targetPath}`;
    }
    return `${projectPath}/${targetPath}`;
}

async function syncEditorToEnteredScene(sceneName: string, owns: () => boolean): Promise<void> {
    if (!owns()) return;
    const scenePath = getSceneDebugFilePath(sceneName);
    if (!scenePath) return;

    const project = useProjectStore.getState();
    if (project.activeFile !== scenePath) {
        project.expandToPath(scenePath);
        if (!owns()) return;
        if (isWriterScenePath(scenePath)) {
            const opened = await openWriterSceneDocument(scenePath, 'timeline', owns);
            if (opened && owns() && typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
                globalThis.dispatchEvent(new globalThis.CustomEvent('zerith:dock-select', { detail: DOCK_PANELS.editor }));
            }
        } else await openJsonEntry(scenePath, { forceView: 'timeline', jsonHintKind: 'script' }, owns);
    }
}

