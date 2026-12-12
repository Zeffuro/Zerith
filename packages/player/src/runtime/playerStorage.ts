import type { EngineConfig, GameManifest } from '@zeffuro/zerith-core';

import { createDesktopSaveStorage as createQuotaAwareSaveStorage } from '@zeffuro/zerith-core/utils/DesktopSaveStorage';

export function createPlayerStorage(manifest: GameManifest, configured?: EngineConfig['storage']): NonNullable<EngineConfig['storage']> {
    if (configured) return configured;
    const seed = manifest.id?.trim() || manifest.title?.trim() || 'Game';
    const prefix = `zerith:web:${encodeURIComponent(seed)}:`;
    let storage: Storage | undefined;
    try { storage = globalThis.localStorage; } catch { /* Storage may be unavailable in embedded browsers. */ }
    if (storage) return createQuotaAwareSaveStorage(storage, prefix);

    const memory = new Map<string, string>();
    return {
        getItem: key => memory.get(key),
        removeItem: key => { memory.delete(key); },
        setItem: (key, value) => { memory.set(key, value); },
    };
}

