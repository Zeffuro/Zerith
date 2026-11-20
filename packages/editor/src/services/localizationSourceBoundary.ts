import { resolveProjectFilePath } from '../store/project/projectPreparation';
import { useProjectStore } from '../store/storeBootstrap';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { canonicalPathForComparison } from '../utils/pathComparison';
import { currentSceneDocument } from './sceneDocuments/authority';
import { flushProjectSceneDocuments } from './sceneDocuments/compilation';
import { isWriterScenePath } from './sceneDocuments/reader';

export function localizationSourceProblem(): string | undefined {
    const project = useProjectStore.getState();
    if (!project.projectPath) return 'Open a project to review localization.';
    const paths = [...Object.values(project.scenePaths).filter((path): path is string => typeof path === 'string')];
    if (typeof project.manifest?.macros === 'string') paths.push(resolveProjectFilePath(project.projectPath, project.manifest.macros));
    const tabs = useWorkbenchStore.getState().tabs;
    for (const path of paths) {
        if (isWriterScenePath(path)) {
            const record = currentSceneDocument(path);
            if (!record || record.status !== 'settled' || !record.result.success) return 'Resolve pending or invalid writer source before reviewing localization.';
        } else if ([...project.dirtyFiles].some(dirty => samePath(dirty, path))
            || tabs.some(tab => samePath(tab.path, path) && (tab.dirty || tab.jsonEditorDraft || (tab.textContent !== undefined && tab.textContent !== tab.savedTextContent)))) {
            return 'Save changed JSON source before reviewing localization.';
        }
    }
    const manifestPath = resolveProjectFilePath(project.projectPath, 'game.json');
    const manifestTabs = tabs.filter(entry => samePath(entry.path, manifestPath));
    if (manifestTabs.length === 0 && [...project.dirtyFiles].some(path => samePath(path, manifestPath))) return 'Save changed manifest source before reviewing localization.';
    for (const tab of manifestTabs) {
        try {
            if (sourceManifest(tab.textContent) !== sourceManifest(tab.savedTextContent)) return 'Save changed manifest source before reviewing localization.';
        } catch { return 'Resolve invalid manifest JSON before reviewing localization.'; }
    }
    return undefined;
}

export function prepareLocalizationSources(): void {
    const { projectGeneration, projectPath } = useProjectStore.getState();
    flushProjectSceneDocuments('localization review');
    const current = useProjectStore.getState();
    if (current.projectGeneration !== projectGeneration || current.projectPath !== projectPath) throw new Error('Project changed while preparing localization source.');
    const problem = localizationSourceProblem();
    if (problem) throw new Error(problem);
}

function samePath(left: string, right: string): boolean {
    return canonicalPathForComparison(left) === canonicalPathForComparison(right);
}

function sourceManifest(text: string | undefined): string {
    const value = JSON.parse(text ?? '') as { localization?: { macroNamespaces?: unknown }; macros?: unknown; scenes?: unknown; };
    return JSON.stringify([value.scenes, value.macros, value.localization?.macroNamespaces]);
}
