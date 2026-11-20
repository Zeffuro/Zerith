import type { ProjectState } from '../store/project/types';

type ExportProjectState = { sceneDocuments?: ProjectState['sceneDocuments'] } & Pick<ProjectState, 'dirtyFiles' | 'projectGeneration' | 'projectPath' | 'saveAllDirtyFiles'>;

export async function saveProjectBeforeExport(projectPath: string, getState: () => ExportProjectState): Promise<void> {
    const initial = getState();
    if (initial.projectPath !== projectPath) throw new Error('The project changed. Start export again.');
    const generation = initial.projectGeneration;

    const result = await initial.saveAllDirtyFiles();
    const current = getState();
    if (current.projectPath !== projectPath || current.projectGeneration !== generation) {
        throw new Error('The project changed while saving. Start export again.');
    }
    if (result.failed.length > 0 || result.skipped.length > 0) {
        const files = [...new Set([...result.failed, ...result.skipped])];
        throw new Error(`Save did not complete for ${files.join(', ')}. Save these files before exporting.`);
    }
    if (current.dirtyFiles.size > 0) {
        throw new Error('Some edits changed while saving. Save them before exporting.');
    }
    if (Object.keys(current.sceneDocuments ?? {}).length > 0) {
        const { flushProjectSceneDocuments } = await import('./sceneDocuments/compilation');
        const { currentSceneDocumentErrors } = await import('./sceneDocuments/authority');
        flushProjectSceneDocuments('export');
        const settled = getState();
        if (settled.projectPath !== projectPath || settled.projectGeneration !== generation) throw new Error('The project changed while validating. Start export again.');
        if (settled.dirtyFiles.size > 0) throw new Error('Some edits changed while validating. Save them before exporting.');
        const sourceErrors = currentSceneDocumentErrors();
        if (sourceErrors.length > 0) throw new Error(sourceErrors.join('\n'));
    }
}
