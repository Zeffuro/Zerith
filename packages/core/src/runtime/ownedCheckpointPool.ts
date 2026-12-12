import type { FlowContinuation } from '../managers/flowContinuation';
import type { OwnedResource, OwnedVersion } from './ownedContent';
import type { OwnedContinuation, OwnedContinuationSnapshot } from './ownedContinuation';

import { OwnedContentCatalog } from './ownedContent';
import { captureNativeOwnedCheckpoint, createNativeOwnedCheckpoint, materializeOwnedContinuation, ownedContinuationRecord, retireNativeOwnedCheckpoint } from './ownedContinuation';
import { ownedEntryRecord } from './ownedEntry';

const clearMap = Reflect.get(Map.prototype, 'clear');
const forEachMap = Reflect.get(Map.prototype, 'forEach');
const contentCurrent = Reflect.get(OwnedContentCatalog.prototype, 'isCurrent');

type Checkpoint = { cursor: OwnedVersion; native: OwnedVersion; resources: readonly OwnedResource[]; scope: OwnedVersion; state: OwnedContinuationSnapshot; };
export class OwnedContinuationCheckpoints {
    get stats(): { checkpoints: number; logicalBytes: number; resources: number } {
        return { checkpoints: this.#checkpoints.size, logicalBytes: this.#bytes, resources: this.#resources.size };
    }
    #bytes = 0;
    #catalog: OwnedContentCatalog;
    #checkpoints = new Map<OwnedVersion, Checkpoint>();
    #maxBytes: number;
    #maxCount: number;

    #resources = new Map<OwnedVersion, { bytes: number; references: number }>();

    constructor(catalog: OwnedContentCatalog, options: { maxBytes?: number; maxCount?: number } = {}) {
        this.#catalog = catalog;
        this.#maxBytes = options.maxBytes ?? 16 * 1024 * 1024;
        this.#maxCount = options.maxCount ?? 128;
        if (!Number.isSafeInteger(this.#maxBytes) || this.#maxBytes <= 0 || this.#maxBytes > 64 * 1024 * 1024
            || !Number.isSafeInteger(this.#maxCount) || this.#maxCount <= 0 || this.#maxCount > 4096) throw new Error('Invalid checkpoint pool limits.');
    }

    capture(admission: OwnedContinuation): OwnedVersion {
        const state = ownedContinuationRecord(admission);
        if (state.catalog !== this.#catalog) throw new Error('Continuation admission belongs to another catalog.');
        const cursor = state.queue.snapshot();
        const queue = state.queue.profile(cursor), replay = state.replayEntry ? ownedEntryRecord(state.replayEntry, state.catalog) : { commands: 0, work: 0 };
        if (state.profile.commands + queue.commands + replay.commands > 150_000 || state.profile.work + queue.work + replay.work > 1_500_000) throw new Error('Native checkpoint validation budget exceeded.');
        if (state.queue.resources(cursor).some(value => !state.queueResources.includes(value.token))) throw new Error('New queue chunks require continuation admission.');
        const scope = state.catalog.captureScope(state.scene, [...state.layoutDependencies, ...state.queue.dependencies(cursor), ...state.replayDependencies]);
        const resources = [...new Map([...state.catalog.resources(scope), state.layoutResource, ...state.queue.resources(cursor),
            ...(state.replayResource ? [state.replayResource] : [])].map(value => [value.token, value])).values()];
        if (resources.reduce((sum, value) => sum + value.bytes, 0) > this.#maxBytes) throw new Error('Checkpoint exceeds the logical payload budget.');
        const immutable = Object.fromEntries(Object.entries(state).filter(([key]) => !['queue', 'queueResources'].includes(key))) as OwnedContinuationSnapshot;
        immutable.queueOwner = state.queue.owner;
        const native = captureNativeOwnedCheckpoint(admission, cursor);
        if (!contentCurrent.call(this.#catalog, scope)) throw new Error('Checkpoint sources changed during capture.');
        const checkpoint = { cursor, native, resources, scope, state: Object.freeze(immutable) };
        const addedBytes = () => resources.reduce((sum, value) => sum + (this.#resources.has(value.token) ? 0 : value.bytes), 0);
        while (this.#checkpoints.size >= this.#maxCount || this.#bytes + addedBytes() > this.#maxBytes) this.release(this.#checkpoints.keys().next().value!);
        for (const value of resources) {
            const previous = this.#resources.get(value.token);
            if (previous) previous.references++;
            else { this.#resources.set(value.token, { bytes: value.bytes, references: 1 }); this.#bytes += value.bytes; }
        }
        const handle = Object.freeze({});
        this.#checkpoints.set(handle, checkpoint);
        return handle;
    }

    clear(): void { for (const handle of this.#checkpoints.keys()) this.release(handle); }

    current(handle: OwnedVersion): boolean { const checkpoint = this.#checkpoints.get(handle); return checkpoint !== undefined && contentCurrent.call(this.#catalog, checkpoint.scope); }

    materialize(handle: OwnedVersion, exportBatch?: object): FlowContinuation {
        const checkpoint = this.#checkpoints.get(handle);
        if (!checkpoint) throw new Error('Checkpoint is foreign, expired or released.');
        const result = materializeOwnedContinuation(checkpoint.state, checkpoint.cursor, checkpoint.scope, exportBatch);
        if (this.#checkpoints.get(handle) !== checkpoint) throw new Error('Checkpoint ownership changed during validation.');
        return result;
    }

    native(handle: OwnedVersion): ReturnType<typeof createNativeOwnedCheckpoint> {
        const checkpoint = this.#checkpoints.get(handle);
        if (!checkpoint || !this.current(handle)) throw new Error('Checkpoint is foreign, expired or released.');
        return createNativeOwnedCheckpoint(checkpoint.native);
    }

    release(handle: OwnedVersion): boolean {
        const checkpoint = this.#checkpoints.get(handle);
        if (!checkpoint) return false;
        this.#checkpoints.delete(handle);
        retireNativeOwnedCheckpoint(checkpoint.native);
        for (const value of checkpoint.resources) {
            const resource = this.#resources.get(value.token)!;
            if (--resource.references === 0) { this.#bytes -= resource.bytes; this.#resources.delete(value.token); }
        }
        return true;
    }

    retire(): void {
        forEachMap.call(this.#checkpoints, (checkpoint: Checkpoint) => { retireNativeOwnedCheckpoint(checkpoint.native); });
        clearMap.call(this.#checkpoints); clearMap.call(this.#resources); this.#bytes = 0;
    }

    sceneFor(handle: OwnedVersion): string | undefined { return this.#checkpoints.get(handle)?.state.scene; }
}
