import { useProjectStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { saveWorkbenchTextFile } from '../saveWorkbenchFile';
import { flushSceneDocument } from './compilation';
import { closeSceneDocumentHistoryGroup } from './history';
import { materializeSceneIds } from './mutations';
import { sceneDocumentKey } from './reader';

export async function saveWriterSceneDocument(path: string): Promise<void> {
    const project = useProjectStore.getState();
    const { projectGeneration, projectPath } = project;
    closeSceneDocumentHistoryGroup(path);
    const document = flushSceneDocument(path, 'save');
    if (document?.status === 'settled' && document.result.success) materializeSceneIds(path, document);
    const workbench = useWorkbenchStore.getState();
    const tab = workbench.tabs.find(entry => sceneDocumentKey(entry.path) === sceneDocumentKey(path));
    if (!tab || tab.textContent === undefined) throw new Error('Open the writer source before saving it.');
    const text = tab.textContent;
    let closed = false;
    const unsubscribe = useWorkbenchStore.subscribe(state => {
        if (!state.tabs.some(entry => entry.id === tab.id && entry.path === tab.path)) closed = true;
    });
    const current = () => !closed && useProjectStore.getState().projectGeneration === projectGeneration
        && useProjectStore.getState().projectPath === projectPath;
    try {
        await saveWorkbenchTextFile(path, text, current);
        if (!current()) throw new Error('The source document changed while saving.');
        const saved = useWorkbenchStore.getState().tabs.find(entry => entry.id === tab.id);
        if (saved?.textContent !== text) throw new Error('Earlier revision saved. Newer edits remain unsaved.');
        useWorkbenchStore.getState().updateTabContent(tab.id, text, { markDirty: false });
    } finally { unsubscribe(); }
}
