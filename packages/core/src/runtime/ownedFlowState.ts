import type { FlowContinuation } from '../managers/flowContinuation';
import type { ExecutionContext } from '../types';
import type { OwnedContentCatalog, OwnedVersion } from './ownedContent';
import type { OwnedContinuation } from './ownedContinuation';
import type { OwnedCommandQueue, OwnedQueueEntry } from './ownedQueue';

import { OwnedContinuationCheckpoints } from './ownedCheckpointPool';
import { admitLiveOwnedContinuation } from './ownedContinuation';
import { ownedEntryRecord } from './ownedEntry';
import { readOwnedScene } from './ownedSceneLayout';

const ContextMap = WeakMap;
const poolCurrent = Reflect.get(OwnedContinuationCheckpoints.prototype, 'current');
const poolRelease = Reflect.get(OwnedContinuationCheckpoints.prototype, 'release');
const poolScene = Reflect.get(OwnedContinuationCheckpoints.prototype, 'sceneFor');
const poolRetire = Reflect.get(OwnedContinuationCheckpoints.prototype, 'retire');
const poolNative = Reflect.get(OwnedContinuationCheckpoints.prototype, 'native');

export type CheckpointRestoreSource = { current: () => boolean; fork: () => OwnedFlowState; native: import('./ownedContinuation').NativeOwnedCheckpoint; scene: string };

export class OwnedFlowState {
    #catalog?: OwnedContentCatalog;
    #contexts = new WeakMap<ExecutionContext, OwnedQueueEntry>();
    #pool?: OwnedContinuationCheckpoints;

    public static historical(catalog: OwnedContentCatalog, admissions: readonly OwnedContinuation[]): { handles: readonly OwnedVersion[]; state: OwnedFlowState } {
        const state = new OwnedFlowState(); state.#catalog = catalog; state.#pool = new OwnedContinuationCheckpoints(catalog);
        try {
            const handles = admissions.map(admission => state.#pool!.capture(admission));
            if (!handles.every(handle => poolCurrent.call(state.#pool, handle))) throw new Error('Historical sources exceed the shared pool budget.');
            return { handles: Object.freeze(handles), state };
        } catch (error) { poolRetire.call(state.#pool); throw error; }
    }

    capture(scene: OwnedVersion, queue: OwnedCommandQueue, context: ExecutionContext, occurrence: number): OwnedVersion {
        const catalog = readOwnedScene(scene).layout.catalog;
        const entry = this.entry(context, catalog);
        if (!entry || this.#catalog !== catalog || !this.#pool) throw new Error('Presentation is not owned by this Flow.');
        return this.#pool.capture(admitLiveOwnedContinuation(scene, queue, entry, occurrence));
    }

    checkpointSource(handle: OwnedVersion): CheckpointRestoreSource {
        const catalog = this.#catalog, pool = this.#pool;
        if (!pool || !catalog || !poolCurrent.call(pool, handle)) throw new Error('Checkpoint source is foreign or expired.');
        const current = () => this.#pool === pool && this.#catalog === catalog && poolCurrent.call(pool, handle);
        const scene = poolScene.call(pool, handle)!;
        const native: import('./ownedContinuation').NativeOwnedCheckpoint = poolNative.call(pool, handle);
        if (!current()) throw new Error('Checkpoint source changed during validation.');
        return Object.freeze({ current, fork: () => {
            if (!current()) throw new Error('Checkpoint source changed before pool fork.');
            const state = new OwnedFlowState(); state.#catalog = catalog; state.#pool = pool; return state;
        }, native, scene });
    }

    currentCheckpoint(handle: OwnedVersion): boolean { return this.#pool !== undefined && poolCurrent.call(this.#pool, handle); }

    entry(context: ExecutionContext | undefined, catalog: OwnedContentCatalog): OwnedQueueEntry | undefined {
        if (!context || this.#catalog !== catalog) return;
        const entry = this.#contexts.get(context);
        if (!entry) return;
        try { ownedEntryRecord(entry, catalog); return entry; } catch { return; }
    }

    materialize(handle: OwnedVersion, catalog: OwnedContentCatalog, exportBatch?: object): FlowContinuation {
        const pool = this.#pool;
        if (!pool || this.#catalog !== catalog) throw new Error('Owned checkpoint session changed.');
        const result = pool.materialize(handle, exportBatch);
        if (this.#pool !== pool || this.#catalog !== catalog) throw new Error('Owned checkpoint session changed.');
        return result;
    }

    register(context: ExecutionContext, entry: OwnedQueueEntry, catalog: OwnedContentCatalog): void {
        ownedEntryRecord(entry, catalog);
        if (this.#catalog !== catalog) { this.reset(); this.#catalog = catalog; this.#pool = new OwnedContinuationCheckpoints(catalog); }
        this.#contexts.set(context, entry);
    }

    release(context: ExecutionContext | undefined): void { if (context) this.#contexts.delete(context); }

    releaseCheckpoint(handle: OwnedVersion): boolean { return this.#pool !== undefined && poolRelease.call(this.#pool, handle); }

    reset(): void { this.#pool?.clear(); this.#pool = undefined; this.#catalog = undefined; this.#contexts = new ContextMap(); }

    retireIfUnshared(next: OwnedFlowState): void {
        if (this.#pool === next.#pool) return;
        if (this.#pool) poolRetire.call(this.#pool);
        this.#pool = undefined; this.#catalog = undefined; this.#contexts = new ContextMap();
    }

    stats(): { checkpoints: number; logicalBytes: number; resources: number } { return this.#pool?.stats ?? { checkpoints: 0, logicalBytes: 0, resources: 0 }; }
}
