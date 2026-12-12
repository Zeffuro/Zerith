import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { AssetRefactorPreview } from '../../../services/assetRefactorPreview';

import { useBackdropDismissal } from '../../../hooks/useBackdropDismissal';
import { useDialogFocusTrap } from '../../../hooks/useDialogFocusTrap';
import { applyReviewedAssetRefactor, hasAssetRefactorDrafts, hashAssetRefactorSource } from '../../../services/assetRefactorActions';
import { isTauriRuntime } from '../../../services/runtime/runtimeEnvironment';
import { useProjectStore } from '../../../store/storeBootstrap';
import { editorTheme as t } from '../../../theme/editorTheme';
import { styles } from '../../../theme/styleHelpers';

export function AssetRefactorPreviewDialog({ assetUrl, onClose, projectPath, uiScale }: {
    assetUrl: string;
    onClose: () => void;
    projectPath: string;
    uiScale: number;
}) {
    const titleId = useId();
    const dialog = useRef<HTMLDivElement>(null);
    const [destination, setDestination] = useState(assetUrl);
    const [preview, setPreview] = useState<AssetRefactorPreview>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const desktop = isTauriRuntime();
    const canApply = desktop && (preview?.buttonArtOnly || preview?.backgroundMove !== undefined || preview?.localizedBackgroundSha256 !== undefined);
    const editedFiles = preview && preview.files.length - Number(!!preview.backgroundMove
        && preview.files.find(file => file.relativePath === 'game.json')?.edits.length === 1);
    const resultSummary = preview && `${preview.referenceCount} ${preview.referenceCount === 1 ? 'reference' : 'references'} in ${editedFiles} ${editedFiles === 1 ? 'file' : 'files'}.`;
    const close = () => { if (!busy) onClose(); };
    const backdrop = useBackdropDismissal(close);
    useDialogFocusTrap({ active: true, containerReference: dialog, initialFocusSelector: 'input', onEscape: close });

    const captureOwner = () => {
        const { projectGeneration, treeRevision } = useProjectStore.getState();
        return () => {
            const current = useProjectStore.getState();
            return current.projectPath === projectPath && current.projectGeneration === projectGeneration
                && current.treeRevision === treeRevision && !hasAssetRefactorDrafts();
        };
    };

    const runPreview = async () => {
        if (busy) return;
        setPreview(undefined);
        setError('');
        if (hasAssetRefactorDrafts()) {
            setError('Save open project drafts before previewing asset changes.');
            return;
        }
        const isCurrent = captureOwner();
        setBusy(true);
        try {
            const { prepareAssetRefactorPreview } = await import('../../../services/assetRefactorPreview');
            const result = await prepareAssetRefactorPreview({
                ...(desktop && { hashSource: path => hashAssetRefactorSource(projectPath, path) }),
                isCurrent,
                newAssetUrl: destination,
                oldAssetUrl: assetUrl,
                projectPath,
            });
            setPreview(result);
        } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    const apply = async () => {
        if (busy || !preview || !canApply) return;
        const isCurrent = captureOwner();
        setError('');
        setBusy(true);
        try {
            await applyReviewedAssetRefactor(projectPath, preview, isCurrent);
            onClose();
        } catch (error) {
            setPreview(undefined);
            setError(error instanceof Error ? error.message : String(error));
        } finally {
            setBusy(false);
        }
    };

    return createPortal(
        <div {...backdrop} style={{ background: 'rgba(0,0,0,.45)', display: 'grid', inset: 0, placeItems: 'center', position: 'fixed', zIndex: 2000 }}>
            <div aria-labelledby={titleId} aria-modal="true" ref={dialog} role="dialog" style={{
                background: t.bg.panel, border: `1px solid ${t.border.normal}`, borderRadius: t.radius.lg, color: t.text.primary,
                maxHeight: '85vh', overflowY: 'auto', padding: 16 * uiScale, width: 'min(640px, calc(100vw - 32px))',
            }} tabIndex={-1}>
                <h2 id={titleId} style={{ fontSize: 16 * uiScale, marginTop: 0 }}>Preview Asset Move or Rename</h2>
                <p style={{ overflowWrap: 'anywhere' }}>{assetUrl}</p>
                <form onSubmit={event => { event.preventDefault(); void runPreview(); }} style={{ display: 'grid', gap: 8 * uiScale }}>
                    <label style={{ display: 'grid', gap: 4 * uiScale }}>
                        Destination asset path
                        <input disabled={busy} onChange={event => {
                            setDestination(event.target.value);
                            setPreview(undefined);
                            setError('');
                        }} style={styles.input(uiScale)} value={destination} />
                    </label>
                    <div role="status">{busy ? (preview ? 'Applying asset move…' : 'Reading saved project files…') : resultSummary}</div>
                    {preview?.backgroundMove && <p>Apply also adds a save migration record to game.json.</p>}
                    {error && <div role="alert" style={{ color: t.accent.red, overflowWrap: 'anywhere' }}>{error}</div>}
                    {preview?.files.map(file => <details key={file.filePath}>
                        <summary style={{ overflowWrap: 'anywhere' }} tabIndex={0}>{file.relativePath} ({file.edits.length})</summary>
                        <ul>{file.edits.map(edit => <li key={edit.start} style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}><code>{edit.before ? `${edit.before} → ` : ''}{edit.after}</code></li>)}</ul>
                    </details>)}
                    {preview && !canApply && desktop && <p>
                        Apply supports Player button artwork, uniquely referenced Writer backgrounds, and their localized images.
                    </p>}
                    <div style={{ display: 'flex', gap: 8 * uiScale, justifyContent: 'flex-end' }}>
                        <button disabled={busy} onClick={close} style={styles.buttonBase(uiScale)} type="button">Close</button>
                        <button disabled={busy || destination === assetUrl} style={styles.buttonBase(uiScale)} type="submit">Preview changes</button>
                        {canApply && <button disabled={busy} onClick={() => { void apply(); }} style={styles.buttonBase(uiScale)} type="button">Apply move</button>}
                    </div>
                </form>
            </div>
        </div>, document.body,
    );
}
