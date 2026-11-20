import type { SceneDocumentRecord } from '../sceneDocuments/types';

import { useProjectStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { publishSceneDocument } from '../sceneDocuments/authority';
import { flushSceneDocument, sceneDocumentEpoch } from '../sceneDocuments/compilation';
import { recordSceneDocumentHistory } from '../sceneDocuments/history';
import { sceneDocumentKey } from '../sceneDocuments/reader';

export type WriterReplacementSession = {
    adopt: (before: string, content: string, modelCurrent: boolean) => void;
    assertCurrent: (expected: string) => void;
    isAlive: () => boolean;
};

export function captureWriterReplacementSession(path: string): WriterReplacementSession {
    const project = useProjectStore.getState();
    const key = sceneDocumentKey(path);
    const epoch = sceneDocumentEpoch(path);
    const sceneNames = Object.entries(project.scenePaths).filter(([, scenePath]) => scenePath && sceneDocumentKey(scenePath) === key).map(([name]) => name).toSorted();
    if (sceneNames.length === 0) throw new Error('The writer source mapping is unavailable. Reopen the project before replacing.');
    const tabs = useWorkbenchStore.getState().tabs.filter(tab => sceneDocumentKey(tab.path) === key);
    if (tabs.length > 1) throw new Error('Close duplicate source tabs before replacing this writer file.');
    if (project.activeFile && sceneDocumentKey(project.activeFile) === key && tabs[0]?.path !== project.activeFile) {
        throw new Error('The active writer source is not ready. Close and reopen it before replacing.');
    }
    const documentPath = tabs[0]?.path ?? project.sceneDocuments[key]?.path ?? path;
    const isAlive = () => {
        const current = useProjectStore.getState();
        const currentTabs = useWorkbenchStore.getState().tabs.filter(tab => sceneDocumentKey(tab.path) === key);
        return current.projectGeneration === project.projectGeneration && current.projectPath === project.projectPath
            && sceneDocumentEpoch(path) === epoch && currentTabs.length === tabs.length
            && JSON.stringify(Object.entries(current.scenePaths).filter(([, scenePath]) => scenePath && sceneDocumentKey(scenePath) === key).map(([name]) => name).toSorted()) === JSON.stringify(sceneNames)
            && currentTabs.every(tab => tabs.some(original => original.id === tab.id && original.path === tab.path));
    };
    const assertCurrent = (expected: string) => {
        if (!isAlive()) throw new Error('The writer document lifetime changed. Search again before replacing.');
        const record = useProjectStore.getState().sceneDocuments[key];
        if (record && record.text !== expected) throw new Error('Writer source changed since search. Search again before replacing.');
        for (const original of tabs) {
            const current = useWorkbenchStore.getState().tabs.find(tab => tab.id === original.id)!;
            if (current.dirty || current.textContent !== expected || current.savedTextContent !== original.savedTextContent
                || (current.savedTextContent !== undefined && current.savedTextContent !== expected)) {
                throw new Error('Writer source changed since search. Save or discard edits and search again.');
            }
        }
    };
    const adopt = (before: string, content: string, modelCurrent: boolean) => {
        if (!isAlive()) return;
        const stored = useProjectStore.getState().sceneDocuments[key];
        const clean = modelCurrent && (!stored || stored.text === before) && ![...useProjectStore.getState().dirtyFiles].some(dirty => sceneDocumentKey(dirty) === key)
            && tabs.every(original => {
                const current = useWorkbenchStore.getState().tabs.find(tab => tab.id === original.id);
                return current?.textContent === before && !current.dirty && current.savedTextContent === original.savedTextContent;
            });
        if (!clean) {
            for (const original of tabs) {
                if (!isAlive()) return;
                const current = useWorkbenchStore.getState().tabs.find(tab => tab.id === original.id);
                if (!current || current.savedTextContent !== original.savedTextContent) continue;
                useWorkbenchStore.getState().setTabSavedContent(current.id, content);
                const latest = useWorkbenchStore.getState().tabs.find(tab => tab.id === original.id);
                if (!isAlive() || !latest || latest.textContent === undefined) continue;
                if (latest.textContent === content) useWorkbenchStore.getState().updateTabContent(latest.id, content, { markDirty: false });
                else if (!latest.dirty) useWorkbenchStore.getState().updateTabContent(latest.id, latest.textContent);
            }
            return;
        }
        const pending: SceneDocumentRecord = { epoch, path: documentPath, revision: (stored?.revision ?? -1) + 1, status: 'pending', text: content };
        const owns = () => isAlive() && [pending, stored].includes(useProjectStore.getState().sceneDocuments[key])
            && tabs.every(original => useWorkbenchStore.getState().tabs.find(tab => tab.id === original.id)?.textContent === before);
        publishSceneDocument(pending, false, owns);
        if (!owns() || useProjectStore.getState().sceneDocuments[key] !== pending) return;
        if (before !== content) recordSceneDocumentHistory(path, before, content, 'record');
        for (const original of tabs) {
            if (!isAlive() || useProjectStore.getState().sceneDocuments[key] !== pending) return;
            useWorkbenchStore.getState().updateTabContent(original.id, content, { markDirty: false });
        }
        if (isAlive() && useProjectStore.getState().sceneDocuments[key] === pending) flushSceneDocument(documentPath, 'replacement adoption');
    };
    return { adopt, assertCurrent, isAlive };
}
