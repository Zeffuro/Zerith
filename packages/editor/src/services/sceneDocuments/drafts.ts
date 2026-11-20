import type { SceneDocumentRecord } from './types';

import { useProjectStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { currentSceneDocument, publishSceneDocument } from './authority';
import { sceneDocumentEpoch, scheduleSceneDocumentCompilation } from './compilation';
import { closeSceneDocumentHistoryGroup, recordSceneDocumentHistory } from './history';
import { sceneDocumentKey } from './reader';

export function queueSceneDocumentText(path: string, text: string, boundary: 'composition' | 'isolated' | 'typing' = 'typing', historyMode: 'none' | 'record' | 'redo' | 'undo' = 'record'): SceneDocumentRecord {
    const previous = currentSceneDocument(path);
    const project = useProjectStore.getState();
    const tab = useWorkbenchStore.getState().tabs.find(entry => sceneDocumentKey(entry.path) === sceneDocumentKey(path));
    if (!previous || !tab) throw new Error('The source document is no longer open. Reopen it before editing.');
    if (previous.text === text) return previous;
    recordSceneDocumentHistory(path, previous.text, text, historyMode, boundary !== 'isolated', boundary === 'composition');
    const record: SceneDocumentRecord = { epoch: sceneDocumentEpoch(path), path, revision: previous.revision + 1, status: 'pending', text };
    // Acquire the source gate before publishing a tab change to synchronous subscribers.
    publishSceneDocument(record);
    if (useProjectStore.getState().projectGeneration !== project.projectGeneration || useProjectStore.getState().sceneDocuments[sceneDocumentKey(path)] !== record) return record;
    useWorkbenchStore.getState().updateTabContent(tab.id, text, { markDirty: text !== tab.savedTextContent });
    if (currentSceneDocument(path) === record) scheduleSceneDocumentCompilation(record);
    if (boundary === 'isolated') closeSceneDocumentHistoryGroup(path);
    return record;
}
