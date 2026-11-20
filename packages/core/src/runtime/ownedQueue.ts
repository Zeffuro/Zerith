import type { BaseCommand, CommandProvenance } from '../types';
import type { OwnedContentCatalog, OwnedResource, OwnedVersion } from './ownedContent';

import { admittedQueueEntries, ownedEntryRecord } from './ownedEntry';

export type OwnedQueueEntry = { readonly command: BaseCommand; readonly dependencies: readonly OwnedVersion[]; readonly provenance: CommandProvenance };
export type OwnedQueueInput = { command: BaseCommand; dependencies: readonly OwnedVersion[]; provenance: CommandProvenance };
type Chunk = { commands: number; entries: readonly OwnedQueueEntry[]; resource: OwnedResource; work: number; };
type Node = { chunk: Chunk; commands: number; dependencies: readonly OwnedVersion[]; next?: Node; offset: number; resources: readonly OwnedResource[]; size: number; token: OwnedVersion; work: number; };
const cursors = new WeakMap<OwnedVersion, { catalog: OwnedContentCatalog; node?: Node; owner: OwnedVersion }>();

export class OwnedCommandQueue {
    get catalog(): OwnedContentCatalog { return this.#catalog; }

    get length(): number { return this.#head?.size ?? 0; }
    get owner(): OwnedVersion { return this.#identity; }
    #catalog: OwnedContentCatalog;

    #empty: OwnedVersion = Object.freeze({});
    #head?: Node;

    #identity: OwnedVersion = Object.freeze({});

    constructor(catalog: OwnedContentCatalog) {
        this.#catalog = catalog;
        cursors.set(this.#empty, { catalog, owner: this.#identity });
    }

    public static fork(catalog: OwnedContentCatalog, cursor: OwnedVersion, owner: OwnedVersion): OwnedCommandQueue {
        const record = cursors.get(cursor);
        if (!record || record.owner !== owner || record.catalog !== catalog) throw new Error('Owned queue fork is foreign.');
        const queue = new OwnedCommandQueue(catalog);
        queue.#identity = owner; queue.#head = record.node;
        cursors.set(queue.#empty, { catalog, owner });
        return queue;
    }

    dependencies(cursor = this.snapshot()): readonly OwnedVersion[] { return this.#read(cursor)?.dependencies ?? []; }

    entries(cursor = this.snapshot()): OwnedQueueEntry[] {
        const result: OwnedQueueEntry[] = [];
        let node = this.#read(cursor);
        while (node) { result.push(...node.chunk.entries.slice(node.offset)); node = node.next; }
        return result;
    }

    peek(): OwnedQueueEntry | undefined { return this.#head?.chunk.entries[this.#head.offset]; }

    prepend(input: readonly OwnedQueueInput[]): void {
        if (input.length === 0) return;
        const before = this.#head;
        const epoch = this.#catalog.epoch;
        const entries = admittedQueueEntries(this.#catalog, input);
        if (before !== this.#head || epoch !== this.#catalog.epoch) throw new Error('Queue ownership changed during admission.');
        this.#prepend(entries);
    }

    prependOwned(entries: readonly OwnedQueueEntry[]): void {
        for (const entry of entries) ownedEntryRecord(entry, this.#catalog);
        this.#prepend(entries);
    }

    profile(cursor = this.snapshot()): { commands: number; work: number } { const node = this.#read(cursor); return { commands: node?.commands ?? 0, work: node?.work ?? 0 }; }

    resources(cursor = this.snapshot()): readonly OwnedResource[] { return this.#read(cursor)?.resources ?? []; }

    restore(cursor: OwnedVersion): void { this.#head = this.#read(cursor); }

    shift(): OwnedQueueEntry | undefined {
        const current = this.#head;
        if (!current) return;
        const entry = current.chunk.entries[current.offset];
        this.#head = current.offset + 1 < current.chunk.entries.length ? this.#node(current.chunk, current.offset + 1, current.next, current) : current.next;
        return entry;
    }

    snapshot(): OwnedVersion { return this.#head?.token ?? this.#empty; }

    #node(chunk: Chunk, offset: number, next?: Node, previous?: Node): Node {
        const token = Object.freeze({});
        const node: Node = Object.freeze({ chunk, commands: chunk.commands + (next?.commands ?? 0), dependencies: previous?.dependencies ?? Object.freeze([...new Set([...chunk.entries[0].dependencies, ...(next?.dependencies ?? [])])]), next, offset,
            resources: previous?.resources ?? Object.freeze([chunk.resource, ...(next?.resources ?? [])]), size: chunk.entries.length - offset + (next?.size ?? 0), token, work: chunk.work + (next?.work ?? 0) });
        cursors.set(token, { catalog: this.#catalog, node, owner: this.#identity });
        return node;
    }

    #prepend(entries: readonly OwnedQueueEntry[]): void {
        let next = this.#head;
        for (let end = entries.length; end > 0;) {
            let start = end - 1;
            while (start > 0 && sameDependencies(entries[start - 1].dependencies, entries[end - 1].dependencies)) start--;
            const group = Object.freeze(entries.slice(start, end));
            const records = group.map(entry => ownedEntryRecord(entry, this.#catalog));
            const bytes = 2 + Math.max(0, group.length - 1) + records.reduce((sum, record) => sum + record.resource.bytes, 0);
            const work = 1 + records.reduce((sum, record) => sum + record.work, 0);
            const resource = Object.freeze({ bytes, token: Object.freeze({}) });
            const chunk = Object.freeze({ commands: records.reduce((sum, record) => sum + record.commands, 0), entries: group, resource, work });
            next = this.#node(chunk, 0, next);
            if (next.work > 200_000 || next.resources.reduce((sum, value) => sum + value.bytes, 0) > 4 * 1024 * 1024) throw new Error('Owned queue exceeds aggregate continuation limits.');
            if (next.size > 50_000 || next.commands > 50_000) throw new Error('Owned queue exceeds the command budget.');
            if (next.resources.length > 1024) throw new Error('Owned queue exceeds the chunk budget.');
            end = start;
        }
        this.#head = next;
    }

    #read(cursor: OwnedVersion): Node | undefined {
        const record = cursors.get(cursor);
        if (record?.owner !== this.#identity) throw new Error('Owned queue cursor is foreign.');
        return record.node;
    }
}

export function ownedQueueEntries(cursor: OwnedVersion, owner: OwnedVersion): OwnedQueueEntry[] {
    const record = cursors.get(cursor);
    if (record?.owner !== owner) throw new Error('Owned queue cursor is foreign.');
    const result: OwnedQueueEntry[] = [];
    let node = record.node;
    while (node) { result.push(...node.chunk.entries.slice(node.offset)); node = node.next; }
    return result;
}

function sameDependencies(left: readonly OwnedVersion[], right: readonly OwnedVersion[]): boolean {
    return left.length === right.length && left.every(version => right.includes(version));
}
