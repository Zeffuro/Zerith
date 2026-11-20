import type { ScriptSlice, ScriptState } from '../types';

import { normalizeScript } from '../helpers';
import { commitSceneMutation } from '../sourceBridge';

type RootScriptSlice = Pick<ScriptState, 'loadProjection' | 'rootScript' | 'setScript'>;

export const createRootScriptSlice: ScriptSlice<RootScriptSlice> = (set, get) => ({
    loadProjection: (script, options) =>
        set(state => ({
            future: [],
            past: [],
            rootScript: normalizeScript(script),
            scopePath: options?.preserveSelection ? state.scopePath : [],
            selectedNodeIndex: options?.preserveSelection ? state.selectedNodeIndex : undefined,
            selectedNodePath: options?.preserveSelection ? state.selectedNodePath : undefined,
        })),

    rootScript: [],
    setScript: script => {
        if (commitSceneMutation({ kind: 'unsupported', operation: 'Replacing the compiled command array' })) return;
        get().loadProjection(script);
    },
});
