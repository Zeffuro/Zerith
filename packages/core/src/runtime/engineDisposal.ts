export type EngineDisposalCleanup = () => void;
type Cleanup = EngineDisposalCleanup;
type Entry = { cleanup?: Cleanup };
type Owner = { closed: boolean; entries: Set<Entry> };
const owners = new WeakMap<object, Owner>();
const noop = () => {};

export function disposeEngineResources(engine: object): void {
    let owner = owners.get(engine);
    if (owner?.closed) return;
    if (!owner) { owner = { closed: false, entries: new Set() }; owners.set(engine, owner); }
    owner.closed = true;
    const callbacks: Cleanup[] = [];
    for (const entry of owner.entries) {
        if (entry.cleanup) callbacks.push(entry.cleanup);
        entry.cleanup = undefined;
    }
    owner.entries.clear();
    const errors: unknown[] = [];
    for (const cleanup of callbacks) {
        try { cleanup(); } catch (error) { errors.push(error); }
    }
    if (errors.length > 0) throw new AggregateError(errors, 'Engine resource cleanup failed.');
}

export function registerEngineDisposal(engine: object, cleanup: Cleanup): () => void {
    const descriptor = Object.getOwnPropertyDescriptor(engine, 'destroyed');
    let owner = owners.get(engine);
    if (owner?.closed) {
        cleanup();
        return noop;
    }
    if (!owner) { owner = { closed: false, entries: new Set() }; owners.set(engine, owner); }
    const entry = { cleanup } as Entry;
    owner.entries.add(entry);
    if (descriptor && Object.hasOwn(descriptor, 'value') && descriptor.value === true) { disposeEngineResources(engine); return noop; }
    return () => { entry.cleanup = undefined; owner.entries.delete(entry); };
}
