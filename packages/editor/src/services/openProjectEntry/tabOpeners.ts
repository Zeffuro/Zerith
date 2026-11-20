import type { ScriptPath } from '../../utils/scriptPathUtilities';
import type { ForceView } from './contracts';

import {
    executeWorkbenchOpenAction,
    getPreferredMacrosView,
    getPreferredScriptView,
} from '../../store/actions/workbenchOpenActions';
import { makeTabId } from '../../store/useWorkbenchStore';
import { basenameFromPath } from './pathHelpers';

export function openMacrosTab(fullPath: string, forceView?: ForceView, jsonSelectionPath?: ScriptPath, savedTextContent?: string, owns?: () => boolean) {
    if (owns && !owns()) return;
    const preferred = getPreferredMacrosView(forceView);
    if (owns && !owns()) return;
    if (forceView) executeWorkbenchOpenAction({ action: 'setMacrosView', view: forceView });
    if (owns && !owns()) return;

    executeWorkbenchOpenAction({ action: 'openTab', tab: {
        id: makeTabId('macros', fullPath),
        ...(jsonSelectionPath ? { jsonSelectionPath } : {}),
        kind: 'macros',
        path: fullPath,
        preferredView: preferred,
        ...(savedTextContent === undefined ? {} : { savedTextContent }),
        title: basenameFromPath(fullPath),
    }});
}

export function openScriptTab(fullPath: string, forceView?: ForceView, jsonSelectionPath?: ScriptPath, savedTextContent?: string, owns?: () => boolean) {
    if (owns && !owns()) return;
    const preferred = getPreferredScriptView(forceView);
    if (owns && !owns()) return;
    if (forceView) executeWorkbenchOpenAction({ action: 'setScriptView', view: forceView });
    if (owns && !owns()) return;

    executeWorkbenchOpenAction({ action: 'openTab', tab: {
        id: makeTabId('script', fullPath),
        ...(jsonSelectionPath ? { jsonSelectionPath } : {}),
        kind: 'script',
        path: fullPath,
        preferredView: preferred,
        ...(savedTextContent === undefined ? {} : { savedTextContent }),
        title: basenameFromPath(fullPath),
    }});
}

