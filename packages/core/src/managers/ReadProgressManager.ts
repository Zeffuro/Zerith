import type { IStorageProvider } from '../interfaces/providers';
import type { AuthoredReadReference } from '../runtime/authoredReadReference';

import { readAuthoredStorageOverride, resolveAuthoredReadStorageKey } from '../runtime/authoredReadProgressCodec';
import { AuthoredReadProgress } from './authoredReadProgress';

export type { AuthoredReadReference } from '../runtime/authoredReadReference';
export interface IReadProgressManager {
    getAll(): ReadLineReference[];
    getAllAuthored?(current?: () => boolean): AuthoredReadReference[];
    hasRead(lineId: string, namespace?: string): boolean;
    hasReadAuthored?(reference: AuthoredReadReference, current?: () => boolean): boolean;
    markRead(lineId: string, namespace?: string): void;
    markReadAuthored?(reference: AuthoredReadReference, current?: () => boolean): void;
}

export interface ReadLineReference {
    lineId: string;
    namespace: string;
}

export type ReadProgressOptions = { authoredStorageKey?: string };

export const READ_PROGRESS_STORAGE_KEY = 'zerith_read_progress';
const MAX_ENTRIES = 100_000;
const MAX_STORAGE_LENGTH = 4 * 1024 * 1024;

export class ReadProgressManager implements IReadProgressManager {
    readonly #authored: AuthoredReadProgress;
    private readonly entries = new Map<string, ReadLineReference>();
    private persistenceBlocked = false;
    private readonly storage?: IStorageProvider;
    private readonly storageKey: string;
    private readonly warn: (message: string) => void;
    private warned = false;

    constructor(storage?: IStorageProvider, warn: (message: string) => void = () => {}, storageKey = READ_PROGRESS_STORAGE_KEY, options: ReadProgressOptions = {}) {
        this.storage = storage;
        this.storageKey = storageKey;
        this.warn = warn;
        const authoredKey = resolveAuthoredReadStorageKey(storageKey, readAuthoredStorageOverride(options, 'authoredStorageKey'));
        this.#authored = new AuthoredReadProgress(storage, warn, authoredKey);
        this.refresh();
    }

    public getAll(): ReadLineReference[] {
        this.refresh();
        return [...this.entries.values()].map(entry => ({ ...entry }));
    }

    public getAllAuthored(current?: () => boolean): AuthoredReadReference[] {
        return this.#authored.getAll(authoredCurrent(this, current));
    }

    public hasRead(lineId: string, namespace = ''): boolean {
        const reference = normalizeReference(lineId, namespace);
        if (!reference) return false;
        const key = JSON.stringify([reference.namespace, reference.lineId]);
        if (!this.entries.has(key)) this.refresh();
        return this.entries.has(key);
    }

    public hasReadAuthored(reference: AuthoredReadReference, current?: () => boolean): boolean {
        return this.#authored.hasRead(reference, authoredCurrent(this, current));
    }

    public markRead(lineId: string, namespace = ''): void {
        const reference = normalizeReference(lineId, namespace);
        if (!reference) return;
        this.refresh();
        const key = JSON.stringify([reference.namespace, reference.lineId]);
        if (this.entries.has(key)) return;
        if (this.entries.size >= MAX_ENTRIES) { this.reportWarning(); return; }
        this.entries.set(key, reference);
        if (!this.storage || this.persistenceBlocked) return;
        try {
            const raw = JSON.stringify({ lines: [...this.entries.values()].map(entry => [entry.namespace, entry.lineId]), version: 1 });
            if (raw.length > MAX_STORAGE_LENGTH) throw new Error('Read progress exceeds storage limits.');
            this.storage.setItem(this.storageKey, raw);
        } catch {
            this.reportWarning();
        }
    }

    public markReadAuthored(reference: AuthoredReadReference, current?: () => boolean): void {
        this.#authored.markRead(reference, authoredCurrent(this, current));
    }

    private refresh(): void {
        if (!this.storage || this.persistenceBlocked) return;
        try {
            const raw = this.storage.getItem(this.storageKey);
            if (!raw) return;
            if (raw.length > MAX_STORAGE_LENGTH) throw new Error('Read progress exceeds storage limits.');
            const parsed: unknown = JSON.parse(raw);
            if (!isStoredProgress(parsed)) throw new Error('Read progress has an unsupported format.');
            for (const [namespace, lineId] of parsed.lines) {
                const reference = normalizeReference(lineId, namespace)!;
                const key = JSON.stringify([reference.namespace, reference.lineId]);
                if (!this.entries.has(key) && this.entries.size >= MAX_ENTRIES) throw new Error('Read progress exceeds entry limits.');
                this.entries.set(key, reference);
            }
        } catch {
            this.persistenceBlocked = true;
            this.reportWarning();
        }
    }

    private reportWarning(): void {
        if (this.warned) return;
        this.warned = true;
        this.warn('Read progress could not be saved. Previously stored progress has been preserved.');
    }
}

function isStoredProgress(value: unknown): value is { lines: [string, string][]; version: 1 } {
    if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1
        || !('lines' in value) || !Array.isArray(value.lines) || value.lines.length > MAX_ENTRIES) return false;
    return value.lines.every((entry: unknown) => Array.isArray(entry) && entry.length === 2
        && typeof entry[0] === 'string' && typeof entry[1] === 'string'
        && normalizeReference(entry[1], entry[0]) !== undefined);
}

function normalizeReference(lineId: string, namespace: string): ReadLineReference | undefined {
    if (typeof lineId !== 'string' || typeof namespace !== 'string') return;
    const id = lineId.trim();
    const scope = namespace.trim();
    if (!id || id.length > 512 || scope.length > 512) return;
    return { lineId: id, namespace: scope };
}

const authoredMethods = ['getAllAuthored', 'hasReadAuthored', 'markReadAuthored'].map(key => [key, Object.getOwnPropertyDescriptor(ReadProgressManager.prototype, key)!.value] as const);
function authoredCurrent(manager: ReadProgressManager, current?: () => boolean): () => boolean {
    const bindings = () => Object.getPrototypeOf(manager) === ReadProgressManager.prototype && authoredMethods.every(([key, method]) => !Object.hasOwn(manager, key) && Object.getOwnPropertyDescriptor(ReadProgressManager.prototype, key)?.value === method);
    return () => bindings() && (current?.() ?? true) && bindings();
}
