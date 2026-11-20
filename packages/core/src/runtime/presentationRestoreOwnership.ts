export type PresentationRestoreCapture = { current: () => boolean; retire: () => void };
type Adapter = { capture: () => PresentationRestoreCapture };
type Captured = { entries: readonly PresentationRestoreCapture[]; retired: boolean };
const owners = new WeakMap<object, Adapter>();
const captures = new WeakMap<object, Captured>();

export function capturePresentationRestoreOwners(participants: readonly object[]): object {
    const entries: PresentationRestoreCapture[] = [];
    for (const owner of new Set(participants)) {
        const adapter = owners.get(owner);
        if (adapter) entries.push(Object.freeze(adapter.capture()));
    }
    const token = Object.freeze({});
    captures.set(token, { entries: Object.freeze(entries), retired: false });
    return token;
}

export function isPresentationRestoreCurrent(token: object): boolean {
    const record = captures.get(token);
    try { return !!record && !record.retired && record.entries.every(entry => entry.current()); }
    catch { return false; }
}

export function registerPresentationRestoreOwner(owner: object, adapter: Adapter): void {
    if (owners.has(owner)) throw new Error('Presentation restore owner already exists.');
    owners.set(owner, Object.freeze(adapter));
}

export function retirePresentationRestoreOwners(token: object): void {
    const record = captures.get(token);
    if (!record || record.retired) throw new Error('Presentation restore owner is foreign or retired.');
    record.retired = true;
    for (const entry of record.entries) entry.retire();
}
