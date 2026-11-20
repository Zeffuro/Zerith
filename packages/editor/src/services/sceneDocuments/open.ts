import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { ScriptPath } from '../../utils/scriptPathUtilities';

import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { makeTabId, useWorkbenchStore } from '../../store/useWorkbenchStore';
import { fsReadTextFile } from '../fs';
import { currentSceneDocument, publishSceneDocument, resetSceneDocumentHistory } from './authority';
import { flushSceneDocument, invalidateSceneDocumentLifetime, sceneDocumentEpoch } from './compilation';
import { closeSceneDocumentHistoryGroup } from './history';
import { compileSceneDocument, sceneDocumentKey } from './reader';

let openSequence = 0;

export async function openWriterSceneDocument(requestedPath: string, forceView?: 'json' | 'timeline', owner: () => boolean = () => true, selectionPath?: ScriptPath): Promise<boolean> {
    const sequence = ++openSequence;
    const jsonSelectionPath = selectionPath ? [...selectionPath] : undefined;
    const { projectGeneration, projectPath } = useProjectStore.getState();
    const workbench = useWorkbenchStore.getState();
    const activeTab = workbench.activeTabId;
    let existing = workbench.tabs.find(tab => sceneDocumentKey(tab.path) === sceneDocumentKey(requestedPath));
    const path = existing?.path ?? requestedPath;
    const epoch = sceneDocumentEpoch(path);
    const disk = existing?.dirty ? undefined : await fsReadTextFile(path);
    const current = useProjectStore.getState();
    if (!owner() || sequence !== openSequence || current.projectGeneration !== projectGeneration || current.projectPath !== projectPath
        || useWorkbenchStore.getState().activeTabId !== activeTab || sceneDocumentEpoch(path) !== epoch) return false;
    if (existing) {
        const latest = useWorkbenchStore.getState().tabs.find(tab => tab.id === existing?.id && tab.path === existing.path);
        if (!latest) return false;
        existing = latest;
    }
    const text = existing?.dirty ? existing.textContent ?? existing.savedTextContent : disk;
    if (text === undefined) throw new Error('The writer source could not be read.');
    const previous = currentSceneDocument(path);
    const reusable = existing?.dirty && previous?.text === text ? previous : undefined;
    const id = existing?.id ?? makeTabId('script', path);
    if (!reusable) { invalidateSceneDocumentLifetime(path); resetSceneDocumentHistory(path); }
    if (!owner() || sequence !== openSequence || useProjectStore.getState().projectGeneration !== projectGeneration
        || useProjectStore.getState().projectPath !== projectPath || useWorkbenchStore.getState().activeTabId !== activeTab
        || useWorkbenchStore.getState().tabs.find(entry => sceneDocumentKey(entry.path) === sceneDocumentKey(path)) !== existing) return false;
    const adoptionEpoch = sceneDocumentEpoch(path);
    useWorkbenchStore.getState().openOrFocusTab({ id, kind: 'script', path,
        savedTextContent: existing?.dirty ? existing.savedTextContent ?? text : disk ?? text, textContent: text,
        title: path.split(/[\\/]/u).at(-1) ?? path });
    const tab = useWorkbenchStore.getState().tabs.find(entry => entry.id === id);
    const baseline = useProjectStore.getState().sceneDocuments[sceneDocumentKey(path)];
    const activeFile = useProjectStore.getState().activeFile;
    const ownsTab = () => {
        if (!owner()) return false;
        const project = useProjectStore.getState();
        const workbench = useWorkbenchStore.getState();
        return sequence === openSequence && project.projectGeneration === projectGeneration && project.projectPath === projectPath
            && sceneDocumentEpoch(path) === adoptionEpoch && workbench.activeTabId === id
            && workbench.tabs.find(entry => entry.id === id) === tab && tab?.path === path && tab.textContent === text;
    };
    if (!ownsTab()) return false;
    const record = reusable ?? compileSceneDocument(path, text, (current.sceneDocuments?.[sceneDocumentKey(path)]?.revision ?? -1) + 1, adoptionEpoch);
    if (!ownsTab() || useProjectStore.getState().activeFile !== activeFile
        || useProjectStore.getState().sceneDocuments[sceneDocumentKey(path)] !== baseline
        || (record.status === 'settled' && record.schemaRevision !== SchemaRegistry.revision)) return false;
    const ownsPublication = () => ownsTab() && [activeFile, path].includes(useProjectStore.getState().activeFile)
        && [baseline, record].includes(useProjectStore.getState().sceneDocuments[sceneDocumentKey(path)])
        && (record.status !== 'settled' || record.schemaRevision === SchemaRegistry.revision);
    publishSceneDocument(record, true, ownsPublication);
    if (!ownsPublication() || useProjectStore.getState().sceneDocuments[sceneDocumentKey(path)] !== record) return false;
    const view = forceView ?? workbench.lastScriptView;
    if (view === 'timeline') {
        closeSceneDocumentHistoryGroup(path);
        const settled = reusable ? flushSceneDocument(path, 'visual view') : record;
        if (!ownsTab() || currentSceneDocument(path) !== settled) return false;
        useWorkbenchStore.getState().setLastScriptView(settled?.status === 'settled' && settled.result.success ? view : 'json');
    } else useWorkbenchStore.getState().setLastScriptView('json');
    if (jsonSelectionPath && ownsTab()) {
        useScriptStore.getState().setSelectedNodePath(jsonSelectionPath);
        if (!ownsTab()) return false;
        const workbench = useWorkbenchStore.getState();
        const selectedTab = { ...tab!, jsonSelectionPath };
        useWorkbenchStore.setState(state => state === workbench ? {
            tabs: state.tabs.map(entry => entry === tab ? selectedTab : entry),
        } : {});
        if (!owner()) return false;
        const current = useWorkbenchStore.getState();
        const project = useProjectStore.getState();
        return sequence === openSequence && project.projectGeneration === projectGeneration && project.projectPath === projectPath
            && sceneDocumentEpoch(path) === adoptionEpoch && current.activeTabId === id && current.tabs.find(entry => entry.id === id) === selectedTab;
    }
    return ownsTab();
}

