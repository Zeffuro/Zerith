import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { fsReadTextFile } from './fs';
import {
    applyAssetSelection,
    applyMacrosFile,
    applyScriptFile,
    looksLikeMacrosObject,
    looksLikeSceneFile,
} from './projectOpeners';
import { isWriterScenePath } from './sceneDocuments/reader';

const FILE_BACKED_TAB_KINDS = new Set<string>(['engineConfig', 'json', 'manifest', 'text']);
const SHEET_TAB_KINDS = new Set<string>(['audiosheet', 'spritesheet']);
let activationSequence = 0;

export async function activateWorkbenchTab(tabId: string) {
    const sequence = ++activationSequence;
    const ws = useWorkbenchStore.getState();
    const tab = ws.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    const previous = ws.tabs.find(entry => entry.id === ws.activeTabId);
    if (previous && previous.id !== tabId && isWriterScenePath(previous.path)) {
        const { closeSceneDocumentHistoryGroup } = await import('./sceneDocuments/history');
        if (sequence !== activationSequence) return;
        closeSceneDocumentHistoryGroup(previous.path);
    }
    ws.setActiveTab(tabId);
    if (isWriterScenePath(tab.path)) {
        const { openWriterSceneDocument } = await import('./sceneDocuments/open');
        await openWriterSceneDocument(tab.path, undefined, () => sequence === activationSequence && useWorkbenchStore.getState().activeTabId === tabId);
        return;
    }

    if (tab.kind === 'asset') {
        if (tab.assetPath) applyAssetSelection(tab.assetPath);
        return;
    }

    if (tab.kind === 'script' || tab.kind === 'macros') {
        const text = tab.dirty && tab.textContent !== undefined ? tab.textContent : await fsReadTextFile(tab.path);
        if (sequence !== activationSequence || useWorkbenchStore.getState().activeTabId !== tabId) return;
        const data: unknown = JSON.parse(text);
        if (!tab.dirty) useWorkbenchStore.getState().setTabSavedContent(tab.id, text);

        if (looksLikeSceneFile(data)) {
            applyScriptFile(tab.path, data);
            return;
        }
        if (looksLikeMacrosObject(data)) {
            applyMacrosFile(tab.path, data);
            return;
        }

        return;
    }

    if (SHEET_TAB_KINDS.has(tab.kind)) {
        if (tab.dirty && tab.textContent !== undefined) return;
        const text = await fsReadTextFile(tab.path);
        if (sequence !== activationSequence || useWorkbenchStore.getState().activeTabId !== tabId) return;
        ws.updateTabContent(tab.id, text, { markDirty: false });
        return;
    }

    if (FILE_BACKED_TAB_KINDS.has(tab.kind)) {
        if (tab.dirty && tab.textContent !== undefined) return;
        const text = await fsReadTextFile(tab.path);
        if (sequence !== activationSequence || useWorkbenchStore.getState().activeTabId !== tabId) return;
        ws.updateTabContent(tab.id, text, { markDirty: false });
    }
}
