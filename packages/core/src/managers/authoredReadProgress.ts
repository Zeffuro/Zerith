import type { IStorageProvider } from '../interfaces/providers';
import type { AuthoredReadReference } from '../runtime/authoredReadReference';

import { AUTHORED_READ_LIMITS, parseAuthoredReadProgress, serializeAuthoredReadProgress } from '../runtime/authoredReadProgressCodec';
import { authoredReadKey, normalizeAuthoredReadReference } from '../runtime/authoredReadReference';

type Current = () => boolean;
type Draft = { blocked: boolean; dirty: boolean; entries: Map<string, AuthoredReadReference>; warned: boolean };

type StorageTicket = { current: boolean };

export class AuthoredReadProgress {
    private blocked = false;
    private dirty = false;
    private entries = new Map<string, AuthoredReadReference>();
    private readonly key: string;
    private sequence = 0;
    private readonly storage: IStorageProvider | undefined;

    private readonly warn: (message: string) => void;
    private warned = false;
    private warningDepth = 0;

    constructor(storage: IStorageProvider | undefined, warn: (message: string) => void, key: string) {
        this.storage = storage; this.warn = warn; this.key = key;
    }

    public getAll(current?: Current): AuthoredReadReference[] {
        return this.run(current, owns => {
            const draft = this.refresh(owns);
            if (!draft || !this.commit(draft, owns)) return [];
            const result = [...this.entries.values()];
            return owns() ? result : [];
        });
    }

    public hasRead(input: AuthoredReadReference, current?: Current): boolean {
        return this.run(current, owns => {
            if (!owns()) return false;
            const reference = normalizeAuthoredReadReference(input);
            if (!reference || !owns()) return false;
            const draft = this.refresh(owns);
            return !!draft && this.commit(draft, owns) && owns() && this.entries.has(authoredReadKey(reference));
        });
    }

    public markRead(input: AuthoredReadReference, current?: Current): void {
        return this.run(current, owns => {
            if (!owns()) return;
            const reference = normalizeAuthoredReadReference(input);
            if (!reference || !owns()) return;
            const draft = this.refresh(owns);
            if (!draft || !owns()) return;
            const key = authoredReadKey(reference);
            const existing = draft.entries.has(key);
            const dirty = draft.dirty;
            if (!existing) {
                if (draft.entries.size >= AUTHORED_READ_LIMITS.entries) { if (this.warning(draft, owns)) this.commit(draft, owns); return; }
                draft.entries.set(key, reference);
                draft.dirty = true;
            }
            let raw: string;
            try { raw = serializeAuthoredReadProgress([...draft.entries.values()]); }
            catch {
                if (!existing) draft.entries.delete(key);
                draft.dirty = dirty;
                if (this.warning(draft, owns)) this.commit(draft, owns);
                return;
            }
            if (!owns()) return;
            if (this.storage && !draft.blocked && draft.dirty) {
                try {
                    if (!owns()) return;
                    this.storage.setItem(this.key, raw);
                    if (!owns()) return;
                    draft.dirty = false;
                } catch {
                    if (!this.warning(draft, owns)) return;
                }
            }
            this.commit(draft, owns);
        });
    }

    private commit(draft: Draft, owns: Current): boolean {
        if (!owns()) return false;
        const previous = this.snapshot();
        this.entries = draft.entries;
        this.blocked = draft.blocked;
        this.dirty = draft.dirty;
        this.warned = draft.warned;
        if (owns()) return true;
        if (this.entries === draft.entries) {
            this.entries = previous.entries; this.blocked = previous.blocked;
            this.dirty = previous.dirty; this.warned = previous.warned;
        }
        return false;
    }

    private operation(current: Current | undefined, admitted: Current): Current {
        if (!Number.isSafeInteger(this.sequence) || this.sequence >= Number.MAX_SAFE_INTEGER) { this.sequence = Number.NaN; return refused; }
        const sequence = ++this.sequence;
        const bindings = storageBindings(this.storage);
        return () => {
            if (this.sequence !== sequence || !admitted()) return false;
            try { return bindings() && (current?.() ?? true) && this.sequence === sequence && bindings() && this.sequence === sequence && admitted(); }
            catch { return false; }
        };
    }

    private refresh(owns: Current): Draft | undefined {
        if (!owns()) return;
        const draft = this.snapshot();
        draft.entries = new Map(draft.entries);
        if (!this.storage || draft.blocked) return draft;
        try {
            if (!owns()) return;
            const raw = this.storage.getItem(this.key);
            if (!owns()) return;
            if (raw === undefined || raw === null) return draft;
            const entries = parseAuthoredReadProgress(raw);
            if (!owns()) return;
            for (const reference of entries) {
                draft.entries.set(authoredReadKey(reference), reference);
                if (draft.entries.size > AUTHORED_READ_LIMITS.entries) throw new Error('Authored read merge exceeds limits.');
            }
            serializeAuthoredReadProgress([...draft.entries.values()]);
            return owns() ? draft : undefined;
        } catch {
            if (!owns()) return;
            const preserved = this.snapshot();
            preserved.entries = new Map(preserved.entries);
            preserved.blocked = true;
            return this.warning(preserved, owns) ? preserved : undefined;
        }
    }

    private run<T>(current: Current | undefined, body: (owns: Current) => T): T {
        const admission = admitStorageOperation(this.storage, this.key);
        try { return body(this.operation(current, admission.current)); }
        finally { admission.release(); }
    }

    private snapshot(): Draft { return { blocked: this.blocked, dirty: this.dirty, entries: this.entries, warned: this.warned }; }

    private warning(draft: Draft, owns: Current): boolean {
        if (!owns()) return false;
        if (draft.warned || this.warningDepth > 0) { draft.warned = true; return true; }
        draft.warned = true;
        this.warningDepth++;
        try { this.warn('Authored read progress could not be saved. Previously stored progress has been preserved.'); }
        catch { /* Optional diagnostics cannot erase owned session evidence. */ }
        finally { this.warningDepth--; }
        return owns();
    }
}
function accepted(): boolean { return true; }

function method(owner: object, key: string): { owner: object; value: unknown } | undefined {
    for (let depth = 0; owner && depth < 16; depth++) {
        const descriptor = Object.getOwnPropertyDescriptor(owner, key);
        if (descriptor) return Object.hasOwn(descriptor, 'value') && typeof descriptor.value === 'function' ? { owner, value: descriptor.value } : undefined;
        owner = Object.getPrototypeOf(owner) as object;
    }
}
function refused(): boolean { return false; }

function storageBindings(storage: IStorageProvider | undefined): Current {
    if (!storage) return accepted;
    try {
        const methods = ['getItem', 'setItem'].map(key => [key, method(storage, key)] as const);
        return () => methods.every(([key, before]) => {
            const after = method(storage, key);
            return !!before && !!after && after.owner === before.owner && after.value === before.value;
        });
    } catch { return refused; }
}
const storageOperations = new WeakMap<IStorageProvider, Map<string, Set<StorageTicket>>>();
function admitStorageOperation(storage: IStorageProvider | undefined, key: string): { current: Current; release: () => void } {
    if (!storage) return { current: accepted, release: released };
    let scopes = storageOperations.get(storage);
    if (!scopes) { scopes = new Map(); storageOperations.set(storage, scopes); }
    let active = scopes.get(key);
    if (!active) { active = new Set(); scopes.set(key, active); }
    for (const ticket of active) ticket.current = false;
    const ticket = { current: true }; active.add(ticket);
    return { current: () => ticket.current, release: () => {
        active.delete(ticket);
        if (active.size === 0) scopes.delete(key);
        if (scopes.size === 0) storageOperations.delete(storage);
    } };
}
function released(): void {}
