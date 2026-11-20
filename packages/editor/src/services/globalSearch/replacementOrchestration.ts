import type { GlobalSearchMatch, GlobalSearchProjectData, GlobalSearchReplacementFile } from './contracts';
import type { ResolvedGlobalSearchTextOptions } from './textSearch';

import { isWriterScenePath } from '../sceneDocuments/reader';
import { getAtPath, setAtPath } from './pathAccess';
import { applyMatchReplacement } from './replace';
import { toReplacementFilePayload } from './replacementFiles';
import { resolveReplacementTarget } from './replacementTargetResolver';
import { replaceSearchValue } from './textSearch';
import { writerReplacementFieldAllowed } from './writerReplacementSource';

export function collectReplacementFiles(
    query: string,
    replacement: string,
    matches: GlobalSearchMatch[],
    projectData: GlobalSearchProjectData,
    textOptions: ResolvedGlobalSearchTextOptions,
): GlobalSearchReplacementFile[] {
    const nextCharacters = structuredClone(projectData.characters);
    const nextItems = structuredClone(projectData.items);
    const nextMacros = structuredClone(projectData.macros);
    const nextScenes = structuredClone(projectData.scenes);

    const changedFilePaths = new Set<string>();
    const writerEdits = new Map<string, NonNullable<GlobalSearchReplacementFile['stringEdits']>>();
    const seenWriterFields = new Set<string>();
    const replaceableMatches = matches.filter((match) => match.replaceable && Array.isArray(match.valuePath));

    for (const match of replaceableMatches) {
        const valuePath = match.valuePath;
        if (!valuePath || valuePath.length === 0) continue;
        if (isWriterScenePath(match.filePath)) {
            if (!writerReplacementFieldAllowed(valuePath)) throw new Error('Stable identities and command types require a direct source edit.');
            const target = resolveReplacementTarget(match.filePath, nextScenes, projectData);
            if (target?.kind !== 'scene') throw new Error('The writer search target changed. Search again.');
            const expectedValue = getAtPath(projectData.scenes[target.sceneName], valuePath);
            if (typeof expectedValue !== 'string' || expectedValue !== match.matchedValue) throw new Error('A writer field changed since search. Search again.');
            const key = JSON.stringify([match.filePath, valuePath]);
            if (seenWriterFields.has(key)) continue;
            seenWriterFields.add(key);
            const value = replaceSearchValue(expectedValue, query, replacement, textOptions);
            if (value === expectedValue) continue;
            if (!setAtPath(nextScenes[target.sceneName], valuePath, value)) throw new Error('The writer field cannot be replaced safely.');
            const intents = writerEdits.get(match.filePath) ?? [];
            intents.push({ expectedValue, path: [...valuePath], value });
            writerEdits.set(match.filePath, intents);
            changedFilePaths.add(match.filePath);
            continue;
        }

        const changed = applyMatchReplacement({
            match,
            nextCharacters,
            nextItems,
            nextMacros,
            nextScenes,
            query,
            replacement,
            textOptions,
        });

        if (changed) {
            changedFilePaths.add(match.filePath);
        }
    }

    const files: GlobalSearchReplacementFile[] = [];
    for (const filePath of changedFilePaths) {
        const payload = toReplacementFilePayload(filePath, nextCharacters, nextItems, nextMacros, nextScenes, projectData);
        if (payload) files.push({ ...payload, ...(writerEdits.has(filePath) ? { stringEdits: writerEdits.get(filePath) } : {}) });
    }

    return files.toSorted((a, b) => a.filePath.localeCompare(b.filePath));
}

