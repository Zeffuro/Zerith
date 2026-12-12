import type { FsDirectoryEntry } from '../../services/fs';
import type { ProjectState } from '../project/types';

import { fsReadDirectory, fsReadTextFile } from '../../services/fs';
import { joinSavedProjectPath } from '../../services/savedProjectInventory';
import { currentSceneDocument } from '../../services/sceneDocuments/authority';
import { matchingWriterSave } from '../../services/sceneDocuments/pendingSaves';
import { isWriterScenePath } from '../../services/sceneDocuments/reader';
import { normalizePathForComparison } from '../../utils/pathComparison';
import { useProjectStore } from '../storeBootstrap';
import { useWorkbenchStore } from '../useWorkbenchStore';

export async function executeExternalProjectTreeRefreshAction(path: string, changedPaths?: readonly string[]): Promise<void> {
    const project = useProjectStore.getState();
    if (project.projectPath !== path) return;
    const generation = project.projectGeneration;

    const entries = await fsReadDirectory(path);
    const current = () => useProjectStore.getState().projectPath === path && useProjectStore.getState().projectGeneration === generation;
    if (!current()) return;
    const preservePreview = await changedWriterSourcesMatch(useProjectStore.getState(), path, changedPaths);
    if (!current()) return;
    sortEntries(entries);
    useProjectStore.getState().setProjectFiles(entries, preservePreview);
}

export function executeProjectTreeRefreshAction(path: string, entries: FsDirectoryEntry[]): void {
    sortEntries(entries);

    const project = useProjectStore.getState();
    if (project.projectPath === path) {
        project.setProjectFiles(entries);
        return;
    }

    project.setProject(path, entries);
}


export function getCurrentProjectPath(): string | undefined {
    return useProjectStore.getState().projectPath;
}

async function changedWriterSourcesMatch(project: ProjectState, root: string, changedPaths?: readonly string[]): Promise<boolean> {
    if (!changedPaths?.length || changedPaths.some(path => !isWriterScenePath(path) || path.includes('\\')
        || path.split('/').some(part => !part || part === '.' || part === '..'))) return false;
    const { activeFile, projectGeneration, scenePaths: declaredScenes } = project;
    const windows = /^(?:[a-z]:[\\/]|\\\\)/iu.test(root);
    const compare = (path: string) => windows ? normalizePathForComparison(path, true) : path;
    const scenePaths = new Map([activeFile, ...Object.values(declaredScenes)]
        .filter((path): path is string => isWriterScenePath(path)).map(path => [compare(path), path]));
    const sources: { actualPath: string; declaredPath: string; key: string }[] = [];
    for (const relativePath of changedPaths) {
        const actualPath = joinSavedProjectPath(root, relativePath);
        const key = compare(actualPath);
        const declaredPath = scenePaths.get(key);
        if (!declaredPath) return false;
        sources.push({ actualPath, declaredPath, key });
    }
    const expectedSources = () => {
        const { tabs } = useWorkbenchStore.getState();
        return sources.map(({ declaredPath, key }) => {
            const tab = tabs.find(tab => tab.kind === 'script' && compare(tab.path) === key);
            if (tab) return tab.savedTextContent;
            const record = currentSceneDocument(declaredPath);
            return record?.status === 'settled' && record.result.success ? record.text : undefined;
        });
    };
    const readSources = () => Promise.all(sources.map(async ({ actualPath }) => {
        try { return await fsReadTextFile(actualPath); }
        catch { return; }
    }));
    const ownsSources = () => {
        const current = useProjectStore.getState();
        return current.projectGeneration === projectGeneration && current.projectPath === root
            && current.scenePaths === declaredScenes && current.activeFile === activeFile;
    };
    let canRetryChangedBaseline = true;
    for (;;) {
        const beforeRead = expectedSources();
        const disk = await readSources();
        if (!ownsSources()) return false;
        const expected = expectedSources();
        const writes = new Set<Promise<boolean>>();
        let baselineChanged = false;
        for (const [index, source] of sources.entries()) {
            const text = expected[index];
            if (text === undefined) return false;
            const observed = disk[index];
            if (text === observed) continue;
            const pending = observed === undefined ? undefined : matchingWriterSave(source.declaredPath, observed);
            if (pending) writes.add(pending);
            else if (canRetryChangedBaseline && text !== beforeRead[index]) baselineChanged = true;
            else return false;
        }
        if (writes.size === 0 && !baselineChanged) return true;
        if (baselineChanged) canRetryChangedBaseline = false;
        // The native write may be visible before the tab has acknowledged the save.
        const acknowledged = await Promise.all(writes);
        if (!ownsSources() || acknowledged.some(saved => !saved)) return false;
    }
}

function sortEntries(entries: FsDirectoryEntry[]) {
    entries.sort((a, b) => {
        if (a.isDirectory && !b.isDirectory) return -1;
        if (!a.isDirectory && b.isDirectory) return 1;
        return a.name.localeCompare(b.name);
    });
}

