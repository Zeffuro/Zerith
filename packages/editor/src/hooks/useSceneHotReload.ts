import type { GameManifest } from '@zeffuro/zerith-core';

import { useEffect, useRef, useState } from 'react';

export function useSceneHotReload({
    manifest,
    previewRevision,
    projectPath,
}: {
    manifest: GameManifest | undefined;
    previewRevision: number;
    projectPath: string | undefined;
}): number {
    const [reloadToken, setReloadToken] = useState(0);
    const lastProjectPathReference = useRef<string | undefined>(undefined);
    const lastPreviewRevisionReference = useRef<number | undefined>(undefined);

    useEffect(() => {
        if (!projectPath || !manifest) {
            lastProjectPathReference.current = undefined;
            lastPreviewRevisionReference.current = undefined;
            return;
        }

        if (lastProjectPathReference.current !== projectPath) {
            lastProjectPathReference.current = projectPath;
            lastPreviewRevisionReference.current = previewRevision;
            return;
        }

        if (lastPreviewRevisionReference.current === undefined) {
            lastPreviewRevisionReference.current = previewRevision;
            return;
        }

        if (lastPreviewRevisionReference.current === previewRevision) return;

        lastPreviewRevisionReference.current = previewRevision;
        setReloadToken((current) => current + 1);
    }, [manifest, projectPath, previewRevision]);

    return reloadToken;
}

