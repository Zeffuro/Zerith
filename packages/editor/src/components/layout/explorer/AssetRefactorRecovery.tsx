import { useEffect, useState } from 'react';

import { type AssetRefactorStatus, getAssetRefactorStatus, hasAssetRefactorDrafts, recoverAssetRefactor } from '../../../services/assetRefactorActions';
import { isTauriRuntime } from '../../../services/runtime/runtimeEnvironment';
import { useProjectStore } from '../../../store/storeBootstrap';
import { styles } from '../../../theme/styleHelpers';
import { ConfirmDialog } from '../../ConfirmDialog';

export function AssetRefactorRecovery({ projectPath, treeRevision, uiScale }: { projectPath: string; treeRevision: number; uiScale: number }) {
    const [pending, setPending] = useState<AssetRefactorStatus>();
    const [confirm, setConfirm] = useState(false);
    const [recovering, setRecovering] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!isTauriRuntime()) return;
        let current = true;
        void getAssetRefactorStatus(projectPath).then(status => {
            if (current) {
                setPending(status);
                setError('');
            }
        }).catch((error: unknown) => {
            if (current) setError(error instanceof Error ? error.message : String(error));
        });
        return () => { current = false; };
    }, [projectPath, treeRevision]);

    if (!pending) return error ? <div role="alert" style={{ margin: 8 * uiScale }}>{error}</div> : undefined;
    const label = pending.committed ? 'Finish Asset Move Cleanup' : 'Recover Interrupted Asset Move';
    const recover = async () => {
        if (recovering) return;
        setConfirm(false);
        setError('');
        setRecovering(true);
        const { projectGeneration } = useProjectStore.getState();
        try {
            await recoverAssetRefactor(projectPath, () => {
                const current = useProjectStore.getState();
                return current.projectPath === projectPath && current.projectGeneration === projectGeneration && !hasAssetRefactorDrafts();
            }, pending);
            setPending(undefined);
        } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
        } finally {
            setRecovering(false);
        }
    };
    return <div style={{ display: 'grid', gap: 6 * uiScale, margin: 8 * uiScale }}>
        <button disabled={recovering} onClick={() => setConfirm(true)} style={styles.buttonBase(uiScale)} type="button">{label}</button>
        {error && <div role="alert">{error}</div>}
        <ConfirmDialog confirmText={pending.committed ? 'Finish cleanup' : 'Restore original files'} message={`${pending.source} → ${pending.destination}`} onCancel={() => setConfirm(false)} onConfirm={() => { void recover(); }} open={confirm} title={label} />
    </div>;
}
