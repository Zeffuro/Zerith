import type { RuntimeEntry } from '../types';
import type { OwnedResource, OwnedVersion } from './ownedContent';
import type { OwnedContinuation } from './ownedContinuation';
import type { OwnedQueueEntry } from './ownedQueue';
import type { ProvenancePacket } from './provenancePacket';

import { snapshotBoundedJsonData } from '../utils/boundedJsonData';
import { unknownProvenance } from './commandProvenance';
import { OwnedContentCatalog } from './ownedContent';
import { ownedContinuationRecord } from './ownedContinuation';
import { admittedQueueEntries, ownedEntryRecord, rootOwnedEntry } from './ownedEntry';

type Layout = { catalog: OwnedContentCatalog; dependencies: readonly OwnedVersion[]; entries: readonly OwnedQueueEntry[]; origins: ProvenancePacket['runtime']; profile: { commands: number; work: number }; resource: OwnedResource; runtime: RuntimeEntry[]; scene: string };
type Snapshot = { index: number; layout: Layout };
const layouts = new WeakMap<OwnedVersion, Layout>();
const snapshots = new WeakMap<OwnedVersion, Snapshot>();

export function captureOwnedScene(layout: OwnedVersion, index: number): OwnedVersion {
    const record = readOwnedLayout(layout);
    if (!Number.isSafeInteger(index) || index < 0 || index > record.runtime.length) throw new Error('Owned runtime cursor is invalid.');
    const token = Object.freeze({}); snapshots.set(token, Object.freeze({ index, layout: record })); return token;
}

export function createOwnedRootLayout(catalog: OwnedContentCatalog, scene: string): OwnedVersion {
    const version = catalog.version({ kind: 'scene', name: scene });
    if (!version) throw new Error('Owned scene is unavailable.');
    const entries = catalog.readVersion(version).map((_command, index) => rootOwnedEntry(catalog, version, index));
    const runtime: RuntimeEntry[] = entries.map((entry, originalIndex) => Object.freeze({ command: entry.command, kind: 'original', originalIndex }));
    return store(catalog, scene, entries, runtime, [version]);
}

export function injectOwnedLayout(layout: OwnedVersion, index: number, commands: RuntimeEntry['command'][]): OwnedVersion {
    const before = readOwnedLayout(layout);
    if (!Number.isSafeInteger(index) || index < 0 || index > before.entries.length) throw new Error('Owned runtime index is invalid.');
    const added = admittedQueueEntries(before.catalog, commands.map(command => ({ command, dependencies: [], provenance: unknownProvenance('runtime-injection') })));
    return store(before.catalog, before.scene, [...before.entries.slice(0, index), ...added, ...before.entries.slice(index)],
        [...before.runtime.slice(0, index), ...added.map(entry => Object.freeze({ command: entry.command, kind: 'injected' as const })), ...before.runtime.slice(index)], before.dependencies);
}

export function ownedLayoutFromAdmission(admission: OwnedContinuation): OwnedVersion {
    const record = ownedContinuationRecord(admission);
    record.catalog.captureScope(record.scene, [...record.layoutDependencies, ...record.queue.dependencies(), ...record.replayDependencies]);
    return store(record.catalog, record.scene, record.layoutEntries, record.layout, record.layoutDependencies);
}

export function readOwnedLayout(layout: OwnedVersion): Layout {
    const record = layouts.get(layout); if (!record) throw new Error('Owned runtime layout is foreign.'); return record;
}

export function readOwnedScene(snapshot: OwnedVersion): Snapshot {
    const record = snapshots.get(snapshot); if (!record) throw new Error('Owned scene snapshot is foreign.'); return record;
}

function store(catalog: OwnedContentCatalog, scene: string, entries: readonly OwnedQueueEntry[], runtime: RuntimeEntry[], dependencies: readonly OwnedVersion[]): OwnedVersion {
    const origins = Object.freeze(runtime.map((entry, index) => entry.kind === 'original' ? 'original' as const : entries[index].provenance)) as ProvenancePacket['runtime'];
    const token = Object.freeze({});
    const resource = Object.freeze({ bytes: snapshotBoundedJsonData({ origins, runtimeScript: runtime }, { bytes: 16 * 1024 * 1024, depth: 68, nodes: 1_000_000 }).logicalBytes, token: Object.freeze({}) });
    const profile = { commands: 0, work: 0 };
    for (const entry of entries) { const value = ownedEntryRecord(entry, catalog); profile.commands += value.commands; profile.work += value.work; }
    layouts.set(token, Object.freeze({ catalog, dependencies: Object.freeze([...new Set([...dependencies, ...entries.flatMap(entry => entry.dependencies)])]),
        entries: Object.freeze([...entries]), origins, profile: Object.freeze(profile), resource, runtime: Object.freeze(runtime) as unknown as RuntimeEntry[], scene }));
    return token;
}
