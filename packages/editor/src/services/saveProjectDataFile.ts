import type { ProjectGet, ProjectState } from '../store/project/types';
import type { WorkbenchTab } from '../store/workbench/types';

import { parseProjectCharacters, resolveDeclaredCharactersPath } from '../store/project/projectPreparation';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { canonicalPathForComparison } from '../utils/pathComparison';
import { fsWriteTextFile } from './fs';
import { isProjectManifestPath, validateLocalizationFileSnapshot } from './localizationFileSnapshot';

export function isProjectDataFile(path: string, project: Pick<ProjectState, 'manifest' | 'projectPath'>): boolean {
    if (isProjectManifestPath(path, project.projectPath)) return true;
    const charactersPath = resolveDeclaredCharactersPath(project.projectPath, project.manifest);
    return charactersPath !== undefined && canonicalPathForComparison(path) === canonicalPathForComparison(charactersPath);
}

export async function saveProjectDataFile(
    getProject: ProjectGet,
    tab: WorkbenchTab,
    options?: { deferManifestRefresh?: (path: string) => void; isSourceCurrent?: () => boolean },
): Promise<boolean> {
    const project = getProject();
    const { projectGeneration, projectPath } = project;
    const { id, path, savedTextContent, textContent } = tab;
    const isManifest = isProjectManifestPath(path, projectPath);
    const isCharacterFile = !isManifest && (tab.kind === 'characters' || isProjectDataFile(path, project));
    const projectCurrent = () => {
        const current = getProject();
        return current.projectGeneration === projectGeneration && current.projectPath === projectPath;
    };
    const findTab = (tabs = useWorkbenchStore.getState().tabs) => tabs.find(entry => entry.id === id && entry.path === path);
    if (findTab() !== tab || savedTextContent === undefined || textContent === undefined) {
        throw new Error('The file editor changed before saving. Review the current edit.');
    }
    validateLocalizationFileSnapshot(path, textContent, project);
    if (isCharacterFile) {
        parseProjectCharacters(JSON.parse(textContent));
    }

    let closed = false;
    const unsubscribe = useWorkbenchStore.subscribe(state => { if (!findTab(state.tabs)) closed = true; });
    const sourceCurrent = () => !closed && options?.isSourceCurrent?.() !== false;
    try {
        await fsWriteTextFile(path, textContent, { expectedContent: savedTextContent }, () =>
            sourceCurrent() && projectCurrent() && findTab()?.savedTextContent === savedTextContent);
        if (!projectCurrent()) return false;
        if (isCharacterFile) getProject().recordSavedCharacters(path, textContent);

        if (sourceCurrent() && projectCurrent()) {
            useWorkbenchStore.setState(state => {
                const current = findTab(state.tabs);
                if (!current || current.savedTextContent !== savedTextContent) return state;
                const saved = { ...current, dirty: current.textContent !== textContent, savedTextContent: textContent };
                return { tabs: state.tabs.map(entry => entry === current ? saved : entry) };
            });
        }

        const tabSaved = () => {
            if (!sourceCurrent() || !projectCurrent()) return false;
            const current = findTab();
            return current?.textContent === textContent && current.savedTextContent === textContent && !current.dirty;
        };
        if (tabSaved()) getProject().clearFileDirty(path);
        if (isManifest && projectCurrent()) {
            if (options?.deferManifestRefresh) options.deferManifestRefresh(path);
            else if (!await getProject().loadManifest(path) && projectCurrent()) {
                throw new Error('File saved, but refreshing the project failed.');
            }
        }
        return tabSaved();
    } finally {
        unsubscribe();
    }
}
