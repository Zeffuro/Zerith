import type { AssetRefactorPreview } from './assetRefactorPreview';

import { executeExternalProjectTreeRefreshAction } from '../store/actions/projectTreeActions';
import { useProjectStore } from '../store/storeBootstrap';
import { useEditorStore } from '../store/useEditorStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { canonicalPathForComparison } from '../utils/pathComparison';
import { refreshAssetRefactorFiles } from './assetRefactorRefresh';
import { confirmEditorAction } from './editorDialogs';

export type AssetRefactorStatus = { committed: boolean; destination: string; source: string };

export async function applyReviewedAssetRefactor(projectPath: string, preview: AssetRefactorPreview, isCurrent: () => boolean): Promise<void> {
    if (!preview.buttonArtOnly && !preview.backgroundMove && !preview.localizedBackgroundSha256) throw new Error('This asset move is available as a preview.');
    const { prepareAssetRefactorPreview } = await import('./assetRefactorPreview');
    const fresh = await prepareAssetRefactorPreview({ hashSource: path => hashAssetRefactorSource(projectPath, path),
        isCurrent, newAssetUrl: preview.newAssetUrl, oldAssetUrl: preview.oldAssetUrl, projectPath });
    if (JSON.stringify(fresh) !== JSON.stringify(preview)) throw new Error('Saved project files or asset bytes changed. Preview the move again.');
    const { invoke } = await import('@tauri-apps/api/core');
    if (!isCurrent()) throw new Error('The project or its drafts changed. Preview the move again.');
    const generation = useProjectStore.getState().projectGeneration;
    const paths = fresh.files.map(file => file.relativePath);
    try {
        await invoke('apply_asset_refactor', { request: {
            destination: fresh.newAssetUrl.slice(1),
            files: fresh.files.map(({ after, before, relativePath }) => ({ after, before, path: relativePath })),
            inputs: fresh.inputs,
            projectPath,
            source: fresh.oldAssetUrl.slice(1),
            sourceSha256: fresh.backgroundMove?.sha256 ?? fresh.localizedBackgroundSha256,
        } });
    } catch (error) {
        const message = String(error);
        const committed = message.startsWith('Asset move committed.');
        if (committed) {
            try { await refreshAssetRefactorFiles(projectPath, paths, () => ownsProject(projectPath, generation)); }
            catch (refreshError) { console.error('Could not refresh saved files after the asset move.', refreshError); }
        }
        if (ownsProject(projectPath, generation)) {
            useEditorStore.getState().announceOperationStatus(committed ? message : `Asset move could not finish. ${message}`, committed ? 'warning' : 'error');
        }
        await refreshAssetRefactorTree(projectPath, generation);
        throw error;
    }
    await refreshAfterAssetRefactor(projectPath, generation, paths, 'Asset moved');
}

export async function getAssetRefactorStatus(projectPath: string): Promise<AssetRefactorStatus | undefined> {
    const { invoke } = await import('@tauri-apps/api/core');
    const status = await invoke<AssetRefactorStatus | null>('asset_refactor_status', { projectPath });
    return status ?? undefined;
}

export function hasAssetRefactorDrafts(): boolean {
    return useProjectStore.getState().dirtyFiles.size > 0
        || useWorkbenchStore.getState().tabs.some(tab => tab.dirty || tab.jsonEditorDraft !== undefined);
}

export async function hashAssetRefactorSource(projectPath: string, path: string): Promise<{ hash: string; size: number } | undefined> {
    const { invoke } = await import('@tauri-apps/api/core');
    const hashes = await invoke<Record<string, { hash: string; size: number }>>('hash_export_sources', { gamePath: projectPath, paths: [path] });
    return Object.hasOwn(hashes, path) ? hashes[path] : undefined;
}

export async function promptPendingAssetRefactor(projectPath: string, isCurrent: () => boolean): Promise<'cancelled' | 'none' | 'recovered'> {
    const expected = await getAssetRefactorStatus(projectPath);
    if (!isCurrent()) return 'cancelled';
    if (!expected) return 'none';
    const currentPath = useProjectStore.getState().projectPath;
    const currentProject = currentPath && canonicalPathForComparison(currentPath) === canonicalPathForComparison(projectPath) ? currentPath : undefined;
    const owns = () => isCurrent() && (!currentProject || !hasAssetRefactorDrafts());
    if (!owns()) throw new Error('Save open project drafts before recovering an asset move.');
    const accepted = await confirmEditorAction({
        confirmText: expected.committed ? 'Finish cleanup' : 'Restore original files',
        message: `${projectPath}\n${expected.source} → ${expected.destination}`,
        title: expected.committed ? 'Finish Asset Move Cleanup' : 'Recover Interrupted Asset Move',
    });
    if (!accepted || !isCurrent()) return 'cancelled';
    await recoverAssetRefactor(currentProject ?? projectPath, owns, expected);
    return isCurrent() ? 'recovered' : 'cancelled';
}

export async function recoverAssetRefactor(projectPath: string, isCurrent: () => boolean, expected: AssetRefactorStatus): Promise<void> {
    const { invoke } = await import('@tauri-apps/api/core');
    if (!isCurrent()) throw new Error('Save open project drafts before recovering an asset move.');
    const generation = useProjectStore.getState().projectGeneration;
    const paths = await invoke<string[]>('recover_asset_refactor', { expected, projectPath });
    await refreshAfterAssetRefactor(projectPath, generation, paths, 'Asset move recovered');
}

function ownsProject(projectPath: string, generation: number): boolean {
    const current = useProjectStore.getState();
    return current.projectPath === projectPath && current.projectGeneration === generation;
}

async function refreshAfterAssetRefactor(projectPath: string, generation: number, paths: readonly string[], label: string): Promise<void> {
    if (!ownsProject(projectPath, generation)) return;
    let message: string;
    let tone: 'success' | 'warning';
    try {
        await refreshAssetRefactorFiles(projectPath, paths, () => ownsProject(projectPath, generation));
        const { checkWebRelease } = await import('./webGameArtifacts');
        const readiness = await checkWebRelease(projectPath);
        const errors = readiness.findings.filter(finding => finding.severity === 'error');
        message = errors.length > 0 ? `${label}. Release check found ${errors.length} errors.` : `${label}. Release check passed.`;
        tone = errors.length > 0 ? 'warning' : 'success';
    } catch (error) {
        message = `${label}. Release check could not finish. ${String(error)}`;
        tone = 'warning';
    }
    await refreshAssetRefactorTree(projectPath, generation);
    if (ownsProject(projectPath, generation)) useEditorStore.getState().announceOperationStatus(message, tone);
}

async function refreshAssetRefactorTree(projectPath: string, generation: number): Promise<void> {
    if (!ownsProject(projectPath, generation)) return;
    try { await executeExternalProjectTreeRefreshAction(projectPath); }
    catch (error) { console.error('Could not refresh Explorer after the asset move.', error); }
}
