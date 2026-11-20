import type { WorkbenchTab } from '../../workbench/types';
import type { ProjectGet, ProjectManifestSlice, ProjectSet } from '../types';

import { ownLocalizationValue, setOwnLocalizationValue } from '../../../services/localizationRecords';
import { sceneDocumentKey } from '../../../services/sceneDocuments/reader';
import { canonicalPathForComparison } from '../../../utils/pathComparison';
import {
    loadProjectManifest,
    parseProjectCharacters,
    parseProjectMacros,
    resolveDeclaredCharactersPath,
    resolveDeclaredMacrosPath,
    resolveProjectFilePath,
} from '../projectPreparation';

type ManifestLoadOutcome = 'failed' | 'loaded' | 'retired' | 'superseded';

export function createProjectManifestSlice(
    set: ProjectSet,
    get: ProjectGet,
    getOpenTabs: () => readonly WorkbenchTab[] = () => [],
): ProjectManifestSlice {
    let loadSequence = 0;
    let pendingManifestSave: { generation: number; path: string } | undefined;
    let latestLoad: { generation: number; path: string; result: Promise<ManifestLoadOutcome> } | undefined;
    let activeCharactersWrites: { files: Map<string, ProjectManifestSlice['characters']>; generation: number; path: string } | undefined;
    return {
        characters: {},
        items: {},
        loadManifest: async (savedManifestPath) => {
            const { dirtyFiles: dirtyAtRead, macros: macrosAtRead, projectGeneration, projectPath, sceneDocuments: sceneDocumentsAtRead, scenes: scenesAtRead } = get();
            const sequence = ++loadSequence;
            if (!projectPath) return false;
            const manifestPath = resolveProjectFilePath(projectPath, 'game.json');
            const savedRequest = samePath(savedManifestPath, manifestPath);
            const owner = { generation: projectGeneration, path: projectPath };
            if (savedRequest) pendingManifestSave = owner;
            const characterWrites = { ...owner, files: new Map<string, ProjectManifestSlice['characters']>() };
            activeCharactersWrites = characterWrites;
            const invalidated = () => {
                const state = get();
                if (state.projectPath !== projectPath || state.projectGeneration !== projectGeneration) return 'retired';
                return sequence === loadSequence ? undefined : 'superseded';
            };
            const result = (async (): Promise<ManifestLoadOutcome> => {
                try {
                    const { characters, items, localePaths, locales, macros, manifest, sceneDocuments, sceneNamespaces, scenePaths, scenes } = await loadProjectManifest(projectPath);

                    const expired = invalidated();
                    if (expired) return expired;
                    const current = get();
                    const dirtyPaths = new Set([...current.dirtyFiles].map((path) => canonicalPathForComparison(path)));
                    const isDirty = (path: string | undefined) => path !== undefined && dirtyPaths.has(canonicalPathForComparison(path));
                    const isDirtyManifestValue = (value: unknown) => typeof value === 'string' && isDirty(resolveProjectFilePath(projectPath, value));
                    const loadedCharactersPath = resolveDeclaredCharactersPath(projectPath, manifest);
                    const currentCharactersPath = resolveDeclaredCharactersPath(projectPath, current.manifest);
                    const sameCharactersFile = samePath(loadedCharactersPath, currentCharactersPath);
                    const recentCharacters = loadedCharactersPath && characterWrites.files.get(canonicalPathForComparison(loadedCharactersPath));
                    const loadedMacroPath = resolveDeclaredMacrosPath(projectPath, manifest);
                    const currentMacroPath = resolveDeclaredMacrosPath(projectPath, current.manifest);
                    const macrosWereSaved = current.macros !== macrosAtRead && samePath(loadedMacroPath, currentMacroPath);
                    const manifestWasSaved = pendingManifestSave?.generation === projectGeneration && pendingManifestSave.path === projectPath;
                    if (manifestWasSaved) pendingManifestSave = undefined;
                    const retainedLocalePaths = manifestWasSaved ? sameDeclaredPaths(localePaths, current.localePaths) : current.localePaths;
                    const retainedScenePaths = manifestWasSaved ? sameDeclaredPaths(scenePaths, current.scenePaths) : current.scenePaths;
                    const sameItemsFile = typeof manifest.items === 'string' && typeof current.manifest?.items === 'string'
                        && samePath(resolveProjectFilePath(projectPath, manifest.items), resolveProjectFilePath(projectPath, current.manifest.items));
                    const mergedDocuments = { ...sceneDocuments };
                    const mergedNamespaces = preserveDirtyFileValues(sceneNamespaces, current.sceneNamespaces, retainedScenePaths, isDirty);
                    const mergedScenes = preserveDirtyFileValues(scenes, current.scenes, retainedScenePaths, isDirty);
                    const openTabs = manifestWasSaved
                        ? new Map(getOpenTabs().map(tab => [sceneDocumentKey(tab.path), tab]))
                        : undefined;
                    for (const [key, record] of Object.entries(current.sceneDocuments)) {
                        const loaded = ownLocalizationValue(sceneDocuments, key);
                        const tab = openTabs?.get(key);
                        const savedDuringRead = tab && dirtyAtRead.has(tab.path) && tab.savedTextContent === record.text;
                        if (isDirty(record.path) || (tab?.textContent === record.text
                            && (!loaded || loaded.text === record.text || record !== sceneDocumentsAtRead[key] || savedDuringRead))) {
                            setOwnLocalizationValue(mergedDocuments, key, record);
                        }
                    }
                    if (manifestWasSaved) {
                        for (const [name, path] of Object.entries(scenePaths)) {
                            if (!path) continue;
                            const key = sceneDocumentKey(path);
                            const record = ownLocalizationValue(mergedDocuments, key);
                            if (record !== ownLocalizationValue(sceneDocuments, key) && record?.result?.success) {
                                setOwnLocalizationValue(mergedNamespaces, name, record.result.scene.localeNamespace);
                                setOwnLocalizationValue(mergedScenes, name, record.result.scene.commands);
                            } else if (Object.hasOwn(retainedScenePaths, name) && Object.hasOwn(current.scenes, name) && current.scenes[name] !== scenesAtRead[name]) {
                                setOwnLocalizationValue(mergedScenes, name, current.scenes[name]);
                            }
                        }
                    }
                    set({
                        characters: recentCharacters || ((!manifestWasSaved || sameCharactersFile) && isDirtyManifestValue(manifest.characters) ? current.characters : characters),
                        items: (!manifestWasSaved || sameItemsFile) && isDirtyManifestValue(manifest.items) ? current.items : items,
                        localePaths: manifestWasSaved ? localePaths : preserveDirtyFileValues(localePaths, current.localePaths, retainedLocalePaths, isDirty),
                        locales: preserveDirtyFileValues(locales, current.locales, retainedLocalePaths, isDirty),
                        macros: macrosWereSaved || ((!manifestWasSaved || samePath(loadedMacroPath, currentMacroPath)) && isDirtyManifestValue(manifest.macros))
                            ? current.macros : macros,
                        manifest: !manifestWasSaved && isDirty(manifestPath) ? current.manifest : manifest,
                        sceneDocuments: mergedDocuments,
                        sceneNamespaces: mergedNamespaces,
                        scenePaths: manifestWasSaved ? scenePaths : preserveDirtyFileValues(scenePaths, current.scenePaths, retainedScenePaths, isDirty),
                        scenes: mergedScenes,
                    });
                    return 'loaded';
                } catch (error) {
                    const expired = invalidated();
                    if (expired) return expired;
                    console.error('Failed to load manifest:', error);
                    return 'failed';
                } finally {
                    if (activeCharactersWrites === characterWrites) activeCharactersWrites = undefined;
                }
            })();
            if (sequence === loadSequence) latestLoad = { ...owner, result };
            let awaiting = result;
            let outcome = await awaiting;
            while (savedRequest && outcome === 'superseded'
                && latestLoad?.generation === owner.generation && latestLoad.path === owner.path && latestLoad.result !== awaiting) {
                awaiting = latestLoad.result;
                outcome = await awaiting;
            }
            return outcome === 'loaded';
        },
        localePaths: {},
        locales: {},
        macros: {},
        manifest: undefined,
        recordSavedCharacters: (path, content) => {
            const state = get();
            const declared = samePath(path, resolveDeclaredCharactersPath(state.projectPath, state.manifest));
            const writes = activeCharactersWrites?.generation === state.projectGeneration && activeCharactersWrites.path === state.projectPath
                ? activeCharactersWrites.files : undefined;
            if (!declared && !writes) return;
            const characters = parseProjectCharacters(JSON.parse(content));
            writes?.set(canonicalPathForComparison(path), characters);
            if (declared && JSON.stringify(state.characters) !== JSON.stringify(characters)) set({ characters });
        },
        recordSavedMacros: (path, content) => {
            const state = get();
            const declaredPath = resolveDeclaredMacrosPath(state.projectPath, state.manifest);
            if (!declaredPath || canonicalPathForComparison(path) !== canonicalPathForComparison(declaredPath)) return;
            try {
                const macros = parseProjectMacros(JSON.parse(content));
                const names = Object.keys(macros);
                if (names.length === Object.keys(state.macros).length && names.every(name =>
                    Object.hasOwn(state.macros, name) && JSON.stringify(macros[name]) === JSON.stringify(state.macros[name]))) return;
                set({ macros });
            } catch (error) {
                console.warn('Saved macro file could not be loaded for Preview:', error);
            }
        },
        sceneDocuments: {},
        sceneNamespaces: {},
        scenePaths: {},
        scenes: {},
    };
}

function preserveDirtyFileValues<T>(
    loaded: Record<string, T>,
    previous: Record<string, T>,
    previousPaths: Record<string, string | undefined>,
    isDirty: (path: string | undefined) => boolean,
): Record<string, T> {
    const values = { ...loaded };
    for (const [name, path] of Object.entries(previousPaths)) {
        if (isDirty(path) && Object.hasOwn(previous, name)) setOwnLocalizationValue(values, name, previous[name]);
    }
    return values;
}

function sameDeclaredPaths(next: Record<string, string | undefined>, previous: Record<string, string | undefined>) {
    return Object.fromEntries(Object.entries(previous).filter(([name, path]) => samePath(path, ownLocalizationValue(next, name))));
}

function samePath(left: string | undefined, right: string | undefined): boolean {
    return left !== undefined && right !== undefined && canonicalPathForComparison(left) === canonicalPathForComparison(right);
}
