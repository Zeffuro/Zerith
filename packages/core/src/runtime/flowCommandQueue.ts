import type { QueuedCommand } from '../types';
import type { OwnedContentCatalog, OwnedVersion } from './ownedContent';
import type { OwnedQueueEntry } from './ownedQueue';

import { captureRestorePrototype } from './jointRestoreGuards';
import { OwnedCommandQueue } from './ownedQueue';

type Entry = { owned?: OwnedQueueEntry } & QueuedCommand;
const nativeChoiceQueueModel = captureRestorePrototype(OwnedCommandQueue.prototype);
export class FlowCommandQueue {
    get first(): Entry | undefined {
        const entry = this.#owned?.peek();
        return entry ? { command: entry.command, owned: entry, provenance: entry.provenance } : this.#legacy[0];
    }
    get length(): number { return this.#owned?.length ?? this.#legacy.length; }
    get version(): OwnedVersion { return this.#owned ? ownedSnapshot.call(this.#owned) : this.#version; }

    #legacy: Entry[] = [];

    #owned?: OwnedCommandQueue;

    #version: OwnedVersion = Object.freeze({});

    adopt(queue: OwnedCommandQueue): void { this.#legacy = []; this.#owned = queue; this.#version = Object.freeze({}); }

    clear(): void { this.#legacy = []; this.#owned = undefined; this.#version = Object.freeze({}); }

    hasNativeChoiceQueue(): boolean { return !this.#owned || nativeChoiceQueueModel(this.#owned); }

    hasOwnedModel(catalog: OwnedContentCatalog): boolean { return this.#owned ? ownedCatalog.call(this.#owned) === catalog : this.#legacy.length === 0; }

    map<T>(visit: (entry: Entry) => T): T[] {
        return this.#owned ? this.#owned.entries().map(entry => visit({ command: entry.command, owned: entry, provenance: entry.provenance })) : this.#legacy.map(entry => visit(entry));
    }

    owned(catalog: OwnedContentCatalog): OwnedCommandQueue | undefined {
        if (this.#owned?.catalog === catalog) return this.#owned;
        if (this.length > 0) return;
        this.#legacy = []; this.#owned = new OwnedCommandQueue(catalog);
        return this.#owned;
    }

    prepend(entries: Entry[]): void {
        this.#downgrade(); this.#legacy = [...entries, ...this.#legacy]; this.#version = Object.freeze({});
    }

    prependOwned(catalog: OwnedContentCatalog, entries: OwnedQueueEntry[]): boolean {
        const queue = this.owned(catalog);
        if (queue) {
            try { queue.prependOwned(entries); return true; }
            catch { /* Playback remains available when the owned checkpoint budget is exhausted. */ }
        }
        this.prepend(entries.map(entry => ({ command: entry.command, owned: entry, provenance: entry.provenance })));
        return false;
    }

    replace(entries: Entry[]): void { this.clear(); this.#legacy = entries; }

    shift(): Entry | undefined {
        if (this.#owned) { const entry = this.#owned.shift(); return entry ? { command: entry.command, owned: entry, provenance: entry.provenance } : undefined; }
        const entry = this.#legacy.shift(); this.#version = Object.freeze({}); return entry;
    }

    #downgrade(): void {
        if (!this.#owned) return;
        this.#legacy = this.#owned.entries().map(entry => ({ command: entry.command, owned: entry, provenance: entry.provenance }));
        this.#owned = undefined;
    }
}

// eslint-disable-next-line @typescript-eslint/unbound-method
const ownedSnapshot = OwnedCommandQueue.prototype.snapshot;
// eslint-disable-next-line @typescript-eslint/unbound-method
const ownedCatalog = Object.getOwnPropertyDescriptor(OwnedCommandQueue.prototype, 'catalog')!.get!;
