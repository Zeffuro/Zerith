import type { JsonHintKind, OpenProjectEntryOptions } from './contracts';

import { useProjectStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { fsReadTextFile } from '../fs';
import { looksLikeMacrosObject } from '../projectOpeners';
import { handleJsonRoute } from './jsonHandlers';
import {
    resolveJsonKindFromManifest,
    resolveJsonKindFromSchema,
} from './jsonKindResolution';
import { routeJsonEntry } from './jsonRouting';

export async function openJsonEntry(fullPath: string, options?: OpenProjectEntryOptions, owns?: () => boolean): Promise<void> {
    if (owns && !owns()) return;
    const { manifest, projectGeneration, projectPath } = useProjectStore.getState();
    const activeTabId = useWorkbenchStore.getState().activeTabId;
    let retired = false;
    const currentOwner = () => {
        if (retired) return false;
        if (!owns?.() || retired || useWorkbenchStore.getState().activeTabId !== activeTabId) retired = true;
        return !retired;
    };
    const unsubscribe = owns ? useWorkbenchStore.subscribe(state => { if (state.activeTabId !== activeTabId) retired = true; }) : undefined;
    try {
        const rawContents = await fsReadTextFile(fullPath);
        const current = useProjectStore.getState();
        if (current.projectPath !== projectPath || current.projectGeneration !== projectGeneration || (owns && !currentOwner())) return;
        const existingTab = useWorkbenchStore.getState().tabs.find(tab => tab.path === fullPath);
        const kindFromManifest = resolveJsonKindFromManifest(fullPath, manifest, projectPath);
        const contents = normalizeBlankJsonContents(existingTab?.dirty ? existingTab.textContent ?? rawContents : rawContents, options?.jsonHintKind ?? kindFromManifest);
        const data: unknown = JSON.parse(contents);

        const kindFromSchema = resolveJsonKindFromSchema(data);
        const hintedKind = options?.jsonHintKind ?? kindFromSchema ?? kindFromManifest;
        const route = routeJsonEntry({
            data,
            filePath: fullPath,
            hintedKind,
            isMacrosObject: looksLikeMacrosObject,
        });

        handleJsonRoute({
            contents,
            data,
            forceView: options?.forceView,
            fullPath,
            isMacrosObject: looksLikeMacrosObject,
            jsonSelectionPath: options?.jsonSelectionPath,
            owns: owns ? currentOwner : undefined,
            route,
            ...(rawContents === contents ? {} : { savedTextContent: rawContents }),
        });
    } finally { unsubscribe?.(); }
}

function normalizeBlankJsonContents(contents: string, hintedKind: JsonHintKind): string {
    if (contents.trim().length > 0) return contents;

    return hintedKind === 'script' || hintedKind === undefined ? '[]\n' : '{}\n';
}

