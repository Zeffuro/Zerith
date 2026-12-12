import type { WorkbenchTab } from '../store/workbench/types';

import { useProjectStore } from '../store/storeBootstrap';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { canonicalPathForComparison } from '../utils/pathComparison';
import { fsReadTextFile } from './fs';
import { joinSavedProjectPath } from './savedProjectInventory';
import { publishSceneDocument, resetSceneDocumentHistory } from './sceneDocuments/authority';
import { sceneDocumentEpoch } from './sceneDocuments/compilation';
import { compileSceneDocument, isWriterScenePath, sceneDocumentKey } from './sceneDocuments/reader';

export async function refreshAssetRefactorFiles(projectPath: string, relativePaths: readonly string[], owns: () => boolean): Promise<void> {
    if (!owns()) return;
    const keys = new Set(relativePaths.map(path => canonicalPathForComparison(joinSavedProjectPath(projectPath, path))));
    const tabs = useWorkbenchStore.getState().tabs.filter(tab => keys.has(canonicalPathForComparison(tab.path)));
    const before = useProjectStore.getState().sceneDocuments;
    if (relativePaths.includes('game.json') && !await useProjectStore.getState().loadManifest() && owns()) {
        throw new Error('Could not refresh the saved project.');
    }
    for (const tab of tabs) {
        if (!currentCleanTab(tab, owns)) continue;
        if (isWriterScenePath(tab.path)) {
            const key = sceneDocumentKey(tab.path);
            const record = useProjectStore.getState().sceneDocuments[key];
            if (!record) throw new Error(`Could not refresh the saved Writer scene. ${tab.title}`);
            const epoch = sceneDocumentEpoch(tab.path);
            const revision = (before[key]?.revision ?? 0) + 1;
            const updated = record.path === tab.path ? { ...record, epoch, revision } : compileSceneDocument(tab.path, record.text, revision, epoch);
            if (!currentCleanTab(tab, owns) || useProjectStore.getState().sceneDocuments[key] !== record) continue;
            useWorkbenchStore.getState().updateTabContent(tab.id, record.text, { markDirty: false });
            const adopted = useWorkbenchStore.getState().tabs.find(entry => entry.id === tab.id);
            const current = () => adopted !== undefined && currentCleanTab(adopted, owns) && adopted.textContent === record.text;
            if (current()) {
                resetSceneDocumentHistory(tab.path);
                publishSceneDocument(updated, false, current, { preserveSelection: true, refreshProjection: true });
            }
        } else {
            const text = await fsReadTextFile(tab.path);
            if (currentCleanTab(tab, owns)) useWorkbenchStore.getState().updateTabContent(tab.id, text, { markDirty: false });
        }
    }
}

function currentCleanTab(tab: WorkbenchTab, owns: () => boolean): boolean {
    return owns() && !tab.dirty && tab.jsonEditorDraft === undefined
        && useWorkbenchStore.getState().tabs.includes(tab)
        && ![...useProjectStore.getState().dirtyFiles].some(path => canonicalPathForComparison(path) === canonicalPathForComparison(tab.path));
}
