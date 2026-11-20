import type { ScriptPath } from '../../utils/scriptPathUtilities';
import type { ForceView } from './contracts';
import type { JsonRoute } from './jsonRouting';

import {
    executeWorkbenchOpenAction,
    getPreferredManifestView,
} from '../../store/actions/workbenchOpenActions';
import { makeTabId } from '../../store/useWorkbenchStore';
import { isRecord } from '../../utils/typeGuards';
import { applyMacrosFile, applyScriptFile, looksLikeSceneFile } from '../projectOpeners';
import { basenameFromPath } from './pathHelpers';
import { openMacrosTab, openScriptTab } from './tabOpeners';
import { getPreferredViewForJsonResource, getViewActionForJsonResource } from './viewPrefs';

type HandleJsonRouteOptions = {
    contents: string;
    data: unknown;
    forceView?: ForceView;
    fullPath: string;
    isMacrosObject: (value: unknown) => boolean;
    jsonSelectionPath?: ScriptPath;
    owns?: () => boolean;
    route: JsonRoute;
    savedTextContent?: string;
};

export function handleJsonRoute(options: HandleJsonRouteOptions): void {
    const {
        contents,
        data,
        forceView,
        fullPath,
        isMacrosObject,
        jsonSelectionPath,
        owns,
        route,
        savedTextContent,
    } = options;
    if (owns && !owns()) return;

    if (route.kind === 'resource') {
        const preferredView = getPreferredViewForJsonResource(route.resourceKind, forceView);
        const viewAction = getViewActionForJsonResource(route.resourceKind);

        if (forceView) {
            executeWorkbenchOpenAction({ action: viewAction, view: forceView });
        }
        if (owns && !owns()) return;

        executeWorkbenchOpenAction({ action: 'openTab', tab: {
            id: makeTabId(route.resourceKind, fullPath),
            jsonSelectionPath,
            kind: route.resourceKind,
            path: fullPath,
            preferredView,
            ...(savedTextContent === undefined ? {} : { savedTextContent }),
            textContent: contents,
            title: route.resourceKind === 'manifest'
                ? 'Project Settings'
                : (route.resourceKind === 'engineConfig'
                    ? 'Engine Config'
                    : basenameFromPath(fullPath)),
        }});
        return;
    }

    if (route.kind === 'script') {
        if (!looksLikeSceneFile(data)) {
            throw new TypeError('Scene scripts must be JSON arrays or scene objects with a commands array.');
        }
        if (owns) applyScriptFile(fullPath, data, owns);
        else applyScriptFile(fullPath, data);
        if (owns && !owns()) return;
        openScriptTab(fullPath, forceView, jsonSelectionPath, savedTextContent ?? contents, owns);
        return;
    }

    if (route.kind === 'macros') {
        const emptyMacros = route.requiresObjectShape && isRecord(data) && Object.keys(data).every(key => key.startsWith('$'));
        if (!isMacrosObject(data) && !emptyMacros) {
            throw new TypeError('Macros file must be a JSON object of command arrays.');
        }
        if (owns) applyMacrosFile(fullPath, data as Record<string, unknown>, owns);
        else applyMacrosFile(fullPath, data as Record<string, unknown>);
        if (owns && !owns()) return;
        openMacrosTab(fullPath, forceView, jsonSelectionPath, savedTextContent ?? contents, owns);
        return;
    }

    const preferredView = route.tabKind === 'manifest' ? getPreferredManifestView(forceView) : undefined;
    if (route.tabKind === 'manifest' && forceView) {
        executeWorkbenchOpenAction({ action: 'setManifestView', view: forceView });
    }
    if (owns && !owns()) return;
    executeWorkbenchOpenAction({ action: 'openTab', tab: {
        id: makeTabId(route.tabKind, fullPath),
        jsonSelectionPath,
        kind: route.tabKind,
        path: fullPath,
        preferredView,
        ...(savedTextContent === undefined ? {} : { savedTextContent }),
        textContent: contents,
        title: route.tabKind === 'manifest' ? 'Project Settings' : basenameFromPath(fullPath),
    }});
}


