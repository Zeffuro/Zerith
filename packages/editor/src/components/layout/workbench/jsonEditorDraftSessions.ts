import { useEffect, useMemo } from 'react';

import type { WorkbenchTab } from '../../../store/workbench/types';

import { useWorkbenchStore } from '../../../store/useWorkbenchStore';

type DraftSession = { key: string; kind: WorkbenchTab['kind']; path: string; tabId: string; token: object };
let nextSession = 0;

export function createJsonEditorDraftSessions(generation = 0) {
    const owned = new WeakSet<object>(), sessions = new Map<string, DraftSession>();
    let disposed = false;
    const matches = (session: DraftSession, tab: WorkbenchTab) => session.tabId === tab.id && session.path === tab.path && session.kind === tab.kind;
    return {
        activate: () => { disposed = false; },
        current: (session: DraftSession, tabs: readonly WorkbenchTab[]) => !disposed && sessions.get(session.tabId) === session && tabs.some(tab => matches(session, tab)),
        dispose: () => { disposed = true; },
        get: (tab: WorkbenchTab): DraftSession => {
            const previous = sessions.get(tab.id);
            if (previous && matches(previous, tab)) return previous;
            const session = { key: `json-draft:${generation}:${++nextSession}`, kind: tab.kind, path: tab.path, tabId: tab.id, token: {} };
            sessions.set(tab.id, session); owned.add(session.token);
            return session;
        },
        owns: (token: object) => owned.has(token),
        synchronize: (tabs: readonly WorkbenchTab[]) => {
            const retired = new Set<object>();
            for (const [id, session] of sessions) if (!tabs.some(tab => matches(session, tab))) { sessions.delete(id); retired.add(session.token); }
            return retired;
        },
    };
}

export function useJsonEditorDraftSession(tab: undefined | WorkbenchTab, generation: number) {
    const sessions = useMemo(() => createJsonEditorDraftSessions(generation), [generation]);
    const selected = tab ? sessions.get(tab) : undefined;
    useEffect(() => {
        sessions.activate();
        const clear = (owns: (token: object) => boolean) => useWorkbenchStore.setState(state => state.tabs.some(tab => tab.jsonEditorDraft && owns(tab.jsonEditorDraft.session))
            ? { tabs: state.tabs.map(tab => tab.jsonEditorDraft && owns(tab.jsonEditorDraft.session) ? { ...tab, jsonEditorDraft: undefined } : tab) } : {});
        const synchronize = () => {
            const retired = sessions.synchronize(useWorkbenchStore.getState().tabs);
            if (retired.size > 0) clear(token => retired.has(token));
        };
        const unsubscribe = useWorkbenchStore.subscribe(synchronize);
        synchronize();
        return () => { unsubscribe(); sessions.dispose(); clear(sessions.owns); };
    }, [sessions]);
    return useMemo(() => ({
        current: () => !!selected && sessions.current(selected, useWorkbenchStore.getState().tabs),
        key: selected?.key ?? `json-readonly:${generation}`,
        token: selected?.token,
    }), [generation, selected, sessions]);
}
