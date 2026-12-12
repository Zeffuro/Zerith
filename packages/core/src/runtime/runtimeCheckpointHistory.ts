import type { FlowContinuation } from '../managers/flowContinuation';
import type { Serializable } from '../types';
import type { NarrativeCheckpointPayload } from './narrativeCheckpointPayload';

import { cloneBoundedJsonData, snapshotBoundedJsonData } from '../utils/boundedJsonData';
import { snapshotNarrativePayload } from './narrativeCheckpointPayload';

export type ImportedCheckpointFrame = { metadata: RuntimeCheckpointMetadata; scene: string } & FrameSnapshot;
export type RuntimeCheckpointHandle = Readonly<object>;
export type RuntimeCheckpointMetadata = { lineId?: string; scene: string; speaker?: string; text?: string };
export type RuntimeCheckpointSource = {
    capture: () => object;
    current: (handle: object) => boolean;
    materialize: (handle: object, exportBatch?: object) => FlowContinuation;
    release: (handle: object) => void;
    stats: () => { logicalBytes: number };
};
type Frame = { bytes: number; metadata: RuntimeCheckpointMetadata; scene: string; source: object } & FrameSnapshot;
type FrameSnapshot = { payload: NarrativeCheckpointPayload; resources?: Serializable };

export class RuntimeCheckpointHistory {
    #bytes = 0;
    #epoch = 0;
    #frames = new Map<RuntimeCheckpointHandle, Frame>();
    #maxCount: number;
    #maxStateBytes: number;
    #prepared = new WeakMap<object, { epoch: number; frames: Omit<Frame, 'source'>[] }>();
    #source: RuntimeCheckpointSource;

    constructor(source: RuntimeCheckpointSource, options: { maxCount?: number; maxStateBytes?: number } = {}) {
        this.#maxCount = options.maxCount ?? 128;
        this.#maxStateBytes = options.maxStateBytes ?? 16 * 1024 * 1024;
        if (!Number.isSafeInteger(this.#maxCount) || this.#maxCount < 1 || this.#maxCount > 256
            || !Number.isSafeInteger(this.#maxStateBytes) || this.#maxStateBytes < 1 || this.#maxStateBytes > 64 * 1024 * 1024) throw new TypeError('Invalid checkpoint history limits.');
        this.#source = source;
    }

    capture(input: unknown, metadata: RuntimeCheckpointMetadata, owns: () => boolean, resources?: unknown, scene = metadata.scene): RuntimeCheckpointHandle {
        if (!owns()) throw new Error('Checkpoint capture owner changed.');
        const epoch = this.#epoch;
        const payload = snapshotNarrativePayload(input);
        const label = checkedMetadata(metadata);
        checkedScene(scene);
        const measured = snapshotBoundedJsonData({ metadata: label, payload, scene, ...(resources === undefined ? {} : { resources }) });
        const detached = measured.data as unknown as { metadata: RuntimeCheckpointMetadata } & FrameSnapshot;
        if (measured.logicalBytes > this.#maxStateBytes) throw new Error('Checkpoint payload exceeds the history budget.');
        if (!owns() || epoch !== this.#epoch) throw new Error('Checkpoint capture owner changed.');
        const source = this.#source.capture();
        try {
            if (!owns() || epoch !== this.#epoch || !this.#source.current(source)) throw new Error('Checkpoint capture owner changed.');
            this.#pruneExpired();
            while (this.#frames.size >= this.#maxCount || this.#bytes + measured.logicalBytes > this.#maxStateBytes) this.#release(this.#frames.keys().next().value!);
            const handle = Object.freeze({});
            this.#frames.set(handle, { ...detached, bytes: measured.logicalBytes, scene, source });
            this.#bytes += measured.logicalBytes;
            this.#epoch++;
            return handle;
        } catch (error) { this.#source.release(source); throw error; }
    }

    clear(): void {
        this.#epoch++;
        for (const handle of this.#frames.keys()) this.#release(handle);
    }

    commitImport(token: object, sources: readonly object[]): void {
        const prepared = this.#prepared.get(token); this.#prepared.delete(token);
        const frames = prepared?.frames;
        const retained = new Set([...this.#frames.values()].map(frame => frame.source));
        if (!frames || prepared.epoch !== this.#epoch || frames.length !== sources.length || new Set(sources).size !== sources.length || sources.some(source => retained.has(source) || !this.#source.current(source)) || prepared.epoch !== this.#epoch) throw new Error('Imported checkpoint sources are foreign or expired.');
        const next = frames.map((frame, index) => [Object.freeze({}), { ...frame, source: sources[index] }] as const);
        this.clear();
        this.#frames = new Map(next);
        this.#bytes = frames.reduce((sum, frame) => sum + frame.bytes, 0);
    }

    discardAfter(handle: RuntimeCheckpointHandle): void {
        this.#pruneExpired();
        if (!this.#frames.has(handle)) throw new Error('Checkpoint is foreign, expired or released.');
        this.#epoch++;
        let after = false;
        for (const key of this.#frames.keys()) {
            if (after) this.#release(key);
            if (key === handle) after = true;
        }
    }

    list(): { handle: RuntimeCheckpointHandle; metadata: RuntimeCheckpointMetadata }[] {
        this.#pruneExpired();
        return [...this.#frames].map(([handle, frame]) => ({ handle, metadata: { ...frame.metadata } }));
    }

    materialize(handle: RuntimeCheckpointHandle, owns: () => boolean, exportBatch?: object): { continuation: FlowContinuation; metadata: RuntimeCheckpointMetadata; scene: string } & FrameSnapshot {
        if (!owns()) throw new Error('Checkpoint restore owner changed.');
        const epoch = this.#epoch;
        const frame = this.#frames.get(handle);
        if (!frame || !this.#source.current(frame.source)) throw new Error('Checkpoint is foreign, expired or released.');
        const continuation = exportBatch === undefined ? this.#source.materialize(frame.source) : this.#source.materialize(frame.source, exportBatch);
        if (!owns() || epoch !== this.#epoch || this.#frames.get(handle) !== frame || !this.#source.current(frame.source)) throw new Error('Checkpoint restore owner changed.');
        return { ...this.#snapshot(frame), continuation, metadata: { ...frame.metadata }, scene: frame.scene };
    }

    prepareImport(input: readonly ImportedCheckpointFrame[]): Readonly<{ current: () => boolean }> {
        const epoch = this.#epoch;
        const detached = cloneBoundedJsonData(input, { bytes: Math.min(16 * 1024 * 1024 + 1024, this.#maxStateBytes + 1024), depth: 68, nodes: 1_000_000, omitUndefined: true });
        if (!Array.isArray(detached)) throw new TypeError('Imported checkpoints must be an array.');
        if (input.length > Math.min(16, this.#maxCount)) throw new Error('Imported checkpoint count exceeds the history budget.');
        let bytes = 0;
        const frames = (detached as unknown as ImportedCheckpointFrame[]).map(frame => {
            const metadata = checkedMetadata(frame.metadata), payload = snapshotNarrativePayload(frame.payload), scene = checkedScene(frame.scene);
            const measured = snapshotBoundedJsonData({ metadata, payload, scene, ...(frame.resources === undefined ? {} : { resources: frame.resources }) });
            bytes += measured.logicalBytes;
            return { ...measured.data as unknown as { metadata: RuntimeCheckpointMetadata } & FrameSnapshot, bytes: measured.logicalBytes, scene };
        });
        if (bytes > this.#maxStateBytes) throw new Error('Imported checkpoint state exceeds the history budget.');
        if (epoch !== this.#epoch) throw new Error('Checkpoint history changed during import preparation.');
        const token = Object.freeze({ current: () => this.#prepared.get(token)?.epoch === this.#epoch });
        this.#prepared.set(token, { epoch, frames });
        return token;
    }

    read(handle: RuntimeCheckpointHandle, owns: () => boolean): { source: object } & FrameSnapshot {
        if (!owns()) throw new Error('Checkpoint restore owner changed.');
        const epoch = this.#epoch;
        const frame = this.#frames.get(handle);
        if (!frame || !this.#source.current(frame.source)) throw new Error('Checkpoint is foreign, expired or released.');
        const snapshot = this.#snapshot(frame);
        if (!owns() || epoch !== this.#epoch || this.#frames.get(handle) !== frame || !this.#source.current(frame.source)) throw new Error('Checkpoint restore owner changed.');
        return { ...snapshot, source: frame.source };
    }

    stats(): { checkpoints: number; logicalBytes: number; stateBytes: number } {
        this.#pruneExpired();
        return { checkpoints: this.#frames.size, logicalBytes: this.#bytes + this.#source.stats().logicalBytes, stateBytes: this.#bytes };
    }

    #pruneExpired(): void {
        for (const [handle, frame] of this.#frames) if (!this.#source.current(frame.source)) this.#release(handle);
    }

    #release(handle: RuntimeCheckpointHandle): void {
        const frame = this.#frames.get(handle);
        if (!frame) return;
        this.#frames.delete(handle);
        this.#epoch++;
        this.#bytes -= frame.bytes;
        this.#source.release(frame.source);
    }

    #snapshot(frame: Frame): FrameSnapshot {
        return { payload: snapshotNarrativePayload(frame.payload), ...(frame.resources === undefined ? {} : { resources: cloneBoundedJsonData(frame.resources) }) };
    }
}

function checkedMetadata(input: RuntimeCheckpointMetadata): RuntimeCheckpointMetadata {
    const value = snapshotBoundedJsonData(input, { bytes: 8192 }).data;
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'scene') || typeof value.scene !== 'string'
        || Object.entries(value).some(([key, field]) => !['lineId', 'scene', 'speaker', 'text'].includes(key) || typeof field !== 'string' || field.length > 512)) throw new TypeError('Checkpoint metadata is invalid.');
    return value as unknown as RuntimeCheckpointMetadata;
}

function checkedScene(scene: string): string {
    if (typeof scene !== 'string' || scene.length === 0 || scene.length > 4096) throw new TypeError('Checkpoint scene is invalid.');
    return scene;
}
