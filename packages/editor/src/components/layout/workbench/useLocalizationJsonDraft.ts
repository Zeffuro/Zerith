import { useCallback } from 'react';

import type { WorkbenchTab } from '../../../store/useWorkbenchStore';

import { saveLocalizationFileDraft } from '../../../services/localizationDrafts';
import { isProjectManifestPath } from '../../../services/localizationFileSnapshot';
import { ownLocalizationValue } from '../../../services/localizationRecords';
import { useProjectStore } from '../../../store/storeBootstrap';
import { useWorkbenchStore } from '../../../store/useWorkbenchStore';
import { canonicalPathForComparison } from '../../../utils/pathComparison';

export function useLocalizationJsonDraft(tab: undefined | WorkbenchTab, fileJson: boolean) {
    const projectPath = useProjectStore(state => state.projectPath);
    const generation = useProjectStore(state => state.projectGeneration);
    const localePaths = useProjectStore(state => state.localePaths);
    const locales = useProjectStore(state => state.locales);
    const shared = fileJson && tab !== undefined && (isProjectManifestPath(tab.path, projectPath)
        || Object.keys(locales).some(locale => {
            const path = ownLocalizationValue(localePaths, locale);
            return path !== undefined && canonicalPathForComparison(path) === canonicalPathForComparison(tab.path);
        }));
    const isCurrent = useCallback(() => {
        const state = useProjectStore.getState();
        return state.projectPath === projectPath && state.projectGeneration === generation;
    }, [generation, projectPath]);
    const currentTab = useCallback(() => {
        if (!shared || !tab || !isCurrent()) return;
        return useWorkbenchStore.getState().tabs.find(entry => entry.id === tab.id && entry.path === tab.path);
    }, [isCurrent, shared, tab]);
    const getContent = useCallback(() => currentTab()?.textContent, [currentTab]);
    const setContent = useCallback((text: string) => {
        const current = currentTab();
        if (!current || current.textContent === text) return;
        useWorkbenchStore.getState().updateTabContent(current.id, text, { markDirty: text !== current.savedTextContent });
    }, [currentTab]);
    const save = useCallback(async () => {
        const current = currentTab();
        if (!current) throw new Error('Localization editor changed while saving. Review the current draft.');
        await saveLocalizationFileDraft(current.path);
    }, [currentTab]);
    return { getContent, save, setContent, shared };
}
