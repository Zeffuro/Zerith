import type { ScriptSlice, ScriptState } from '../types';

import { getNestedArray, updateDeepScript } from '../../../utils/scriptUtilities';
import { MAX_HISTORY } from '../constants';
import { commitSceneMutation } from '../sourceBridge';

type ListOpsSlice = Pick<
    ScriptState,
    'addNode' | 'deleteNode' | 'getActiveScript' | 'moveNode' | 'updateActiveScript'
>;

export const createListOpsSlice: ScriptSlice<ListOpsSlice> = (set, get) => ({
    addNode: (node) => {
        const { getActiveScript, selectedNodeIndex, updateActiveScript } = get();
        const currentList = getActiveScript();

        const index = selectedNodeIndex === undefined ? currentList.length : selectedNodeIndex + 1;
        if (commitSceneMutation({ index, kind: 'insert', node, parentPath: get().scopePath })) return;
        const newList = [...currentList];
        newList.splice(index, 0, node);

        updateActiveScript(newList);

        const scope = get().scopePath;
        set({
            selectedNodeIndex: index,
            selectedNodePath: [...scope, index],
        });
    },

    deleteNode: (index) => {
        const { getActiveScript, selectedNodeIndex, updateActiveScript } = get();
        if (commitSceneMutation({ kind: 'delete', paths: [[...get().scopePath, index]] })) return;
        const newList = getActiveScript().filter((_, index_) => index_ !== index);

        updateActiveScript(newList);

        const nextIndex =
            selectedNodeIndex === index
                ? undefined
                : (selectedNodeIndex !== undefined && selectedNodeIndex > index
                    ? selectedNodeIndex - 1
                    : selectedNodeIndex);

        const scope = get().scopePath;
        set({
            selectedNodeIndex: nextIndex,
            selectedNodePath: nextIndex === undefined ? undefined : [...scope, nextIndex],
        });
    },

    getActiveScript: () => {
        const { rootScript, scopePath } = get();
        return getNestedArray(rootScript, scopePath);
    },

    moveNode: (index, direction) => {
        const { getActiveScript, updateActiveScript } = get();
        const currentList = getActiveScript();

        if (index < 0 || index >= currentList.length) return;
        const newIndex = direction === 'up' ? index - 1 : index + 1;
        if (newIndex < 0 || newIndex >= currentList.length) return;
        if (commitSceneMutation({ index: direction === 'down' ? index + 2 : index - 1, kind: 'move', parentPath: get().scopePath, paths: [[...get().scopePath, index]] })) return;

        const newList = [...currentList];
        [newList[index], newList[newIndex]] = [newList[newIndex], newList[index]];
        updateActiveScript(newList);

        const scope = get().scopePath;
        set({
            selectedNodeIndex: newIndex,
            selectedNodePath: [...scope, newIndex],
        });
    },

    updateActiveScript: (newSubArray) => {
        if (commitSceneMutation({ kind: 'unsupported', operation: 'Replacing a branch array' })) return;
        set((state) => ({
            future: [],
            past: [...state.past, state.rootScript].slice(-MAX_HISTORY),
            rootScript: updateDeepScript(state.rootScript, state.scopePath, newSubArray),
        }));
    },
});
