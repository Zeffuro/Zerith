import type { WorkbenchGet, WorkbenchSet, WorkbenchTab, WorkbenchTabsSlice } from '../types';

import { isWriterScenePath } from '../../../services/sceneDocuments/reader';
import { canonicalPathForComparison } from '../../../utils/pathComparison';
import { useProjectStore } from '../../storeBootstrap';

const LINKED_EDITOR_TAB_KINDS = new Set<WorkbenchTab['kind']>(['macros', 'script']);

export function createWorkbenchTabsSlice(set: WorkbenchSet, get: WorkbenchGet): WorkbenchTabsSlice {
    function closeTabs(removed: WorkbenchTab[], tabs: WorkbenchTab[], activeTabId?: string) {
        const { projectGeneration, projectPath } = useProjectStore.getState();
        const ownsProject = () => {
            const current = useProjectStore.getState();
            return current.projectGeneration === projectGeneration && current.projectPath === projectPath;
        };
        set({ activeTabId, tabs });
        if (!ownsProject()) return;
        clearLinkedEditorIfRemoved(removed, get().tabs);

        // Writer documents retain their source after the editor tab closes.
        const paths = new Set(removed.filter(tab => tab.dirty && !isWriterScenePath(tab.path)).map(tab => tab.path));
        for (const path of paths) {
            if (!ownsProject()) return;
            const project = useProjectStore.getState();
            if (project.activeFile && samePath(project.activeFile, path)) continue;
            if (get().tabs.some(tab => tab.path === path && tab.dirty)) continue;
            project.clearFileDirty(path);
        }
    }

    return {
        activeTab: () => {
            const s = get();
            return s.tabs.find((t: WorkbenchTab) => t.id === s.activeTabId);
        },
        activeTabId: undefined,
        clearTabs: () => closeTabs(get().tabs, []),
        closeOthers: (tabId) => {
            const { tabs } = get();
            const keep = tabs.find(tab => tab.id === tabId);
            if (keep) closeTabs(tabs.filter(tab => tab.id !== tabId), [keep], tabId);
        },
        closeTab: (tabId) => {
            const { activeTabId, tabs } = get();
            const index = tabs.findIndex(tab => tab.id === tabId);
            if (index === -1) return;
            const kept = tabs.filter(tab => tab.id !== tabId);
            closeTabs([tabs[index]], kept, activeTabId === tabId ? kept[Math.max(0, index - 1)]?.id : activeTabId);
        },
        closeToRight: (tabId) => {
            const { activeTabId, tabs } = get();
            const index = tabs.findIndex(tab => tab.id === tabId);
            if (index === -1) return;
            const kept = tabs.slice(0, index + 1);
            closeTabs(tabs.slice(index + 1), kept, kept.some(tab => tab.id === activeTabId) ? activeTabId : tabId);
        },
        openOrFocusTab: (tab) =>
            set((state) => {
                const loadedTab = { ...tab, savedTextContent: tab.savedTextContent ?? tab.textContent };
                const existing = state.tabs.find((t: WorkbenchTab) => t.id === tab.id);
                if (existing) {
                    const merged = { ...existing, ...loadedTab };
                    if (existing.dirty && existing.textContent !== undefined) {
                        merged.dirty = true;
                        merged.savedTextContent = existing.savedTextContent;
                        merged.textContent = existing.textContent;
                    }

                    return {
                        activeTabId: existing.id,
                        tabs: state.tabs.map((candidate) => (candidate.id === tab.id ? merged : candidate)),
                    };
                }
                return { activeTabId: tab.id, tabs: [...state.tabs, loadedTab] };
            }),

        renameTabPath: (nextPath, oldPath) =>
            set((state) => {
                const previousActive = state.tabs.find((tab) => tab.id === state.activeTabId);
                let changed = false;
                const nextTabs = state.tabs.map((tab) => {
                    if (tab.path !== oldPath) return tab;
                    changed = true;
                    return {
                        ...tab,
                        id: tabKey(tab.kind, nextPath),
                        path: nextPath,
                        title: basename(nextPath),
                    };
                });
                if (!changed) return {};

                const nextActive =
                    previousActive?.path === oldPath
                        ? tabKey(previousActive.kind, nextPath)
                        : state.activeTabId;

                return { activeTabId: nextActive, tabs: nextTabs };
            }),

        setActiveTab: (tabId) => set({ activeTabId: tabId }),
        setTabSavedContent: (tabId, content) => set((state) => ({
            tabs: state.tabs.map((tab) => tab.id === tabId ? { ...tab, savedTextContent: content } : tab),
        })),

        tabs: [],

        updateTabContent: (tabId, textContent, options) =>
            set((state) => {
                const markDirty = options?.markDirty !== false;
                const targetTab = state.tabs.find((tab) => tab.id === tabId);
                if (targetTab?.path) {
                    if (markDirty) {
                        useProjectStore.getState().markFileDirty(targetTab.path);
                    } else {
                        useProjectStore.getState().clearFileDirty(targetTab.path);
                    }
                }

                return {
                    tabs: state.tabs.map((tab) => (
                        tab.id === tabId
                            ? { ...tab, dirty: markDirty, savedTextContent: markDirty ? (tab.savedTextContent ?? tab.textContent) : textContent, textContent }
                            : tab
                    )),
                };
            }),
    };
}

function basename(path: string) {
    return path.split(/[\\/]/).pop() || path;
}

function clearLinkedEditorIfRemoved(removedTabs: WorkbenchTab[], keptTabs: WorkbenchTab[]): void {
    const project = useProjectStore.getState();
    const activeFile = project.activeFile;
    if (!activeFile) return;

    const removedLinkedActiveFile = removedTabs.some((tab) => isLinkedEditorTab(tab) && samePath(tab.path, activeFile));
    if (!removedLinkedActiveFile) return;

    const keptLinkedActiveFile = keptTabs.some((tab) => isLinkedEditorTab(tab) && samePath(tab.path, activeFile));
    if (keptLinkedActiveFile) return;

    project.clearActiveFile();
}

function isLinkedEditorTab(tab: WorkbenchTab): boolean {
    return LINKED_EDITOR_TAB_KINDS.has(tab.kind);
}

function samePath(left: string, right: string): boolean {
    return canonicalPathForComparison(left) === canonicalPathForComparison(right);
}

function tabKey(kind: WorkbenchTab['kind'], path: string) {
    return `${kind}::${path}`;
}

