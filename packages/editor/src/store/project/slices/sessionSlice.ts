import type { FsDirectoryEntry } from '../../../services/fs';
import type { EditorNode } from '../../../types/EditorNode';
import type { ProjectGet, ProjectScriptBridge, ProjectSessionSlice, ProjectSet } from '../types';

export function createProjectSessionSlice(
    set: ProjectSet,
    get: ProjectGet,
    scriptBridge: ProjectScriptBridge,
): ProjectSessionSlice {
    return {
        activeFile: undefined,
        bumpTreeRevision: () => set((s) => ({ previewRevision: s.previewRevision + 1, treeRevision: s.treeRevision + 1 })),
        clearActiveFile: () => {
            set({
                activeFile: undefined,
                activeMacroName: undefined,
                editingAllMacrosFile: false,
                macroEntries: [],
            });
            scriptBridge.setScript([]);
        },
        clearAllDirtyFiles: () => set({ dirtyFiles: new Set<string>() }),
        clearFileDirty: (filePath: string) =>
            set((state) => {
                if (!state.dirtyFiles.has(filePath)) return {};
                const nextDirty = new Set(state.dirtyFiles);
                nextDirty.delete(filePath);
                return { dirtyFiles: nextDirty };
            }),
        dirtyFiles: new Set<string>(),
        expandedPaths: [],
        expandToPath: (targetPath: string) =>
            set((state) => {
                const normalized = targetPath.replaceAll('\\', '/');
                const pieces = normalized.split('/').filter((piece) => piece.length > 0);

                if (pieces.length <= 1) return {};

                const nextExpanded = new Set(state.expandedPaths);
                const prefix = normalized.startsWith('/') ? '/' : '';

                for (let index = 0; index < pieces.length - 1; index += 1) {
                    const candidate = `${prefix}${pieces.slice(0, index + 1).join('/')}`;
                    nextExpanded.add(candidate);
                }

                const expandedPaths = [...nextExpanded];
                if (expandedPaths.length === state.expandedPaths.length) return {};
                return { expandedPaths };
            }),
        files: [],
        isFileDirty: (filePath: string) => get().dirtyFiles.has(filePath),
        markFileDirty: (filePath: string) =>
            set((state) => {
                if (!filePath || state.dirtyFiles.has(filePath)) return {};
                return { dirtyFiles: new Set([...state.dirtyFiles, filePath]) };
            }),
        previewRevision: 0,
        projectGeneration: 0,
        projectPath: undefined,

        setActiveFile: (file: string, content: EditorNode[]) => {
            set({ activeFile: file });
            scriptBridge.setScript(content);
        },

        setPathExpanded: (path: string, expanded: boolean) =>
            set((state) => {
                const hasPath = state.expandedPaths.includes(path);
                if (expanded && !hasPath) {
                    return { expandedPaths: [...state.expandedPaths, path] };
                }

                if (!expanded && hasPath) {
                    return { expandedPaths: state.expandedPaths.filter((expandedPath) => expandedPath !== path) };
                }

                return {};
            }),


        setProject: (path, files, manifestData) => {
            scriptBridge.setScript([]);
            set({
                activeFile: undefined,
                activeMacroName: undefined,
                characters: {},
                dirtyFiles: new Set<string>(),
                editingAllMacrosFile: false,
                expandedPaths: [],
                files,
                items: {},
                localePaths: {},
                locales: {},
                macroEntries: [],
                macros: {},
                manifest: undefined,
                previewRevision: 0,
                projectGeneration: get().projectGeneration + 1,
                projectPath: path,
                sceneDocuments: {},
                sceneNamespaces: {},
                scenePaths: {},
                scenes: {},
                treeRevision: 0,
                ...manifestData,
            });
        },

        setProjectFiles: (files: FsDirectoryEntry[], preservePreview = false) =>
            set((state) => ({
                files,
                previewRevision: state.previewRevision + (preservePreview ? 0 : 1),
                treeRevision: state.treeRevision + 1,
            })),

        treeRevision: 0,
    };
}
