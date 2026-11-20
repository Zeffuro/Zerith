import type { PresentationRestoreCapture } from '../../runtime/presentationRestoreOwnership';
import type { ReducedMotionPreference } from '../../runtime/reducedMotion';

export type SpriteOperationLease = { current: () => boolean; release: () => void };
type Operation = { controller: AbortController; epoch: number; leases: number; running: boolean };

export class SpriteOperationSet {
    public get isPending(): boolean { return [...this.pending.values()].some(entry => entry.epoch === this.#epoch && entry.running && !entry.controller.signal.aborted); }

    #epoch = 0;
    #version: object = {};

    private readonly pending = new Map<string, Operation>();

    public captureCurrent(id: string): SpriteOperationLease {
        const entry = this.pending.get(id);
        if (entry) entry.leases++;
        let released = false;
        return { current: () => !released && entry !== undefined && entry.epoch === this.#epoch && this.pending.get(id) === entry && !entry.controller.signal.aborted,
            release: () => {
                if (released) return;
                released = true;
                if (entry) { entry.leases--; this.retire(id, entry); }
            } };
    }

    public captureRetirement(): PresentationRestoreCapture {
        const version = this.#version;
        return { current: () => version === this.#version, retire: () => { this.#epoch++; this.#version = {}; } };
    }

    public clear(): void {
        this.#epoch++; this.#version = {};
        const pending = [...this.pending.values()];
        this.pending.clear();
        for (const entry of pending) entry.controller.abort();
    }

    public async run(id: string, perform: (signal: AbortSignal, current: () => boolean) => Promise<void>): Promise<void> {
        const previous = this.pending.get(id);
        const entry: Operation = { controller: new AbortController(), epoch: this.#epoch, leases: 0, running: true };
        this.#version = {};
        this.pending.set(id, entry);
        previous?.controller.abort();
        try {
            if (this.pending.get(id) !== entry) { entry.controller.abort(); return; }
            const current = () => entry.epoch === this.#epoch && !entry.controller.signal.aborted;
            try { await perform(entry.controller.signal, current); } catch (error) { if (current()) throw error; }
        } finally { entry.running = false; this.retire(id, entry); }
    }

    private retire(id: string, entry: Operation): void {
        if (!entry.running && entry.leases === 0 && this.pending.get(id) === entry) this.pending.delete(id);
    }
}

export function animateSpriteFrames(
    duration: number,
    update: (progress: number) => void,
    signal: AbortSignal,
    current: () => boolean = () => true,
    motion?: ReducedMotionPreference,
): Promise<void> {
    if (signal.aborted || !current()) return Promise.resolve();
    if (duration <= 0 || motion?.enabled) { update(1); return Promise.resolve(); }
    return new Promise(resolve => {
        let frame: number | undefined;
        let finished = false;
        const start = performance.now();
        const finish = () => {
            if (finished) return;
            finished = true;
            if (frame !== undefined) cancelAnimationFrame(frame);
            signal.removeEventListener('abort', finish);
            unsubscribe?.();
            resolve();
        };
        const tick = (now: number) => {
            if (finished || signal.aborted || !current()) { finish(); return; }
            const progress = Math.max(0, Math.min((now - start) / duration, 1));
            update(progress);
            if (progress === 1) finish();
            else if (!finished) frame = requestAnimationFrame(tick);
        };
        const unsubscribe = motion?.subscribe(() => {
            if (!motion.enabled) return;
            if (!signal.aborted && current()) update(1);
            finish();
        });
        signal.addEventListener('abort', finish, { once: true });
        frame = requestAnimationFrame(tick);
    });
}
