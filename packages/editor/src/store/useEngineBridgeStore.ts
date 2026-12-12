import type { Engine } from '@zeffuro/zerith-core';

import { create } from 'zustand';

type EngineBridgeState = {
    engine: Engine | undefined;
    previewRevision: number | undefined;
    previewSourceFile: string | undefined;
    setEngine: (engine: Engine | undefined, previewRevision?: number) => void;
    setPreviewSourceFile: (engine: Engine, path: string | undefined) => void;
};

export const useEngineBridgeStore = create<EngineBridgeState>((set) => ({
    engine: undefined,
    previewRevision: undefined,
    previewSourceFile: undefined,
    setEngine: (engine, previewRevision) => set({ engine, previewRevision, previewSourceFile: undefined }),
    setPreviewSourceFile: (engine, path) => set(state => state.engine === engine ? { previewSourceFile: path } : {}),
}));

