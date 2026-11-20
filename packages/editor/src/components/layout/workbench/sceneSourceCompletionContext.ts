import type * as Monaco from 'monaco-editor';

import type { SceneSourceCompletionSymbols } from './sceneSourceCompletions';

type CompletionLease = {
    epoch: number;
    owns: () => boolean;
    projectGeneration: number;
    read: () => CompletionSnapshot;
};
type CompletionModel = { isDisposed: () => boolean; uri: { toString: () => string } };
type CompletionSnapshot = { epoch: number; projectGeneration: number } & SceneSourceCompletionSymbols;
type Entry = { active: boolean; lease: CompletionLease; uri: string };

const contexts = new WeakMap<CompletionModel, Entry[]>();

export function acquireSceneSourceCompletionContext(model: CompletionModel, lease: CompletionLease): Monaco.IDisposable {
    const entries = contexts.get(model) ?? [];
    const entry: Entry = { active: true, lease: { ...lease }, uri: model.uri.toString() };
    entries.push(entry);
    contexts.set(model, entries);
    return { dispose: () => {
        if (!entry.active) return;
        entry.active = false;
        const current = contexts.get(model)?.filter(candidate => candidate !== entry);
        if (current?.length) contexts.set(model, current);
        else contexts.delete(model);
    } };
}

export function readSceneSourceCompletionContext(model: CompletionModel): SceneSourceCompletionSymbols {
    const entry = contexts.get(model)?.at(-1);
    if (!entry?.active || model.isDisposed() || model.uri.toString() !== entry.uri || !entry.lease.owns()) return {};
    const snapshot = entry.lease.read();
    if (!entry.active || contexts.get(model)?.at(-1) !== entry || !entry.lease.owns()
        || model.isDisposed() || model.uri.toString() !== entry.uri
        || snapshot.epoch !== entry.lease.epoch || snapshot.projectGeneration !== entry.lease.projectGeneration) return {};
    return { macros: snapshot.macros, scenes: snapshot.scenes, speakers: snapshot.speakers };
}
