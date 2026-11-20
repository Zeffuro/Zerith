import type { IReadProgressManager, ReadLineReference } from '../../managers/ReadProgressManager';
import type { AuthoredReadOwner } from '../../runtime/authoredReadIdentity';
import type { AuthoredReadReference } from '../../runtime/authoredReadReference';

export interface DialogueReadSnapshot {
    authoredReference?: AuthoredReadReference;
    reference?: ReadLineReference;
    revealed: boolean;
    wasRead: boolean;
}

export type DialogueSkipMode = 'all' | 'read';

export class DialogueReadState {
    #modeRevision = 0;
    #owner: AuthoredReadOwner | false | undefined;
    #revision = 0;
    #trackAuthored: boolean;
    #untrackedScenes: ReadonlySet<string>;
    private allowRevealedRead = false;
    private current: DialogueReadSnapshot | undefined;
    private mode: DialogueSkipMode | undefined;
    private readonly namespace: () => string;
    private readonly progress?: IReadProgressManager;

    constructor(progress?: IReadProgressManager, namespace: () => string = () => '', untrackedScenes: readonly string[] = [], trackAuthored = true) {
        this.progress = progress;
        this.namespace = namespace;
        this.#trackAuthored = trackAuthored;
        this.#untrackedScenes = new Set(untrackedScenes);
    }

    public begin(lineId?: string, owner?: AuthoredReadOwner | false): void {
        const revision = ++this.#revision;
        this.#owner = owner;
        this.current = undefined;
        this.allowRevealedRead = false;
        const owns = () => this.isCurrent(revision);
        if (!owns()) return;
        const supplied = owner ? owner.reference : undefined;
        const authoredReference = !this.#trackAuthored || (supplied?.unit.kind === 'scene' && this.#untrackedScenes.has(supplied.unit.name)) ? undefined : supplied;
        const reference = owner === undefined && typeof lineId === 'string' && lineId.trim()
            ? { lineId: lineId.trim(), namespace: this.namespace() } : undefined;
        if (!owns()) return;
        const wasRead = this.lookup(authoredReference, reference, owns);
        if (!owns()) return;
        this.current = { authoredReference, reference, revealed: false, wasRead };
        if (this.mode === 'read' && !wasRead) this.mode = undefined;
    }

    public canSkip(): boolean {
        return this.isCurrent(this.#revision) && this.current !== undefined
            && (this.mode === 'all' || (this.mode === 'read' && (this.current.wasRead || this.allowRevealedRead)));
    }

    public getMode(): DialogueSkipMode | undefined {
        return this.isCurrent(this.#revision) ? this.mode : undefined;
    }

    public getSnapshot(): DialogueReadSnapshot | undefined {
        if (!this.current || !this.isCurrent(this.#revision)) return;
        return { ...this.current,
            authoredReference: this.current.authoredReference ? { ...this.current.authoredReference, unit: { ...this.current.authoredReference.unit } } : undefined,
            reference: this.current.reference ? { ...this.current.reference } : undefined };
    }

    public markRevealed(persist = true): void {
        const current = this.current, revision = this.#revision;
        const owns = () => this.isCurrent(revision) && this.current === current;
        if (!current || current.revealed || !owns()) return;
        current.revealed = true;
        if (!persist) return;
        try {
            if (current.authoredReference) this.progress?.markReadAuthored?.(current.authoredReference, owns);
            else if (current.reference && owns()) this.progress?.markRead(current.reference.lineId, current.reference.namespace);
        } catch { /* The current reveal remains useful when persistence is unavailable. */ }
    }

    public reset(): void {
        this.#revision++;
        this.#owner = undefined;
        this.current = undefined;
        this.allowRevealedRead = false;
        this.mode = undefined;
    }

    public setMode(mode: DialogueSkipMode | undefined): void {
        const modeRevision = ++this.#modeRevision;
        const current = this.current, revision = this.#revision;
        this.mode = undefined;
        this.allowRevealedRead = false;
        const nextMode = mode === 'all' || mode === 'read' ? mode : undefined;
        if (nextMode === undefined) return;
        const owns = () => this.#modeRevision === modeRevision && this.isCurrent(revision)
            && this.current === current && this.#modeRevision === modeRevision;
        if (!owns()) return;
        const allowRevealedRead = current?.revealed === true
            && this.lookup(current.authoredReference, current.reference, owns);
        if (!owns()) return;
        this.mode = nextMode;
        this.allowRevealedRead = allowRevealedRead;
        if (this.mode === 'read' && current && !current.wasRead && !allowRevealedRead) this.mode = undefined;
    }

    private isCurrent(revision: number): boolean {
        if (this.#revision !== revision) return false;
        const owner = this.#owner;
        try { return (!owner || owner.current()) && this.#revision === revision && this.#owner === owner; } catch { return false; }
    }

    private lookup(authored: AuthoredReadReference | undefined, legacy: ReadLineReference | undefined, owns: () => boolean): boolean {
        if (!owns()) return false;
        try {
            const read = authored ? this.progress?.hasReadAuthored?.(authored, owns)
                : (legacy ? this.progress?.hasRead(legacy.lineId, legacy.namespace) : false);
            return owns() && read === true;
        } catch { return false; }
    }
}
