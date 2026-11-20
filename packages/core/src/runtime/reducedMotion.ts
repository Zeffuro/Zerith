export class ReducedMotionPreference {
    public get enabled(): boolean {
        return this.#enabled;
    }
    #enabled: boolean;
    private readonly listeners = new Set<() => void>();

    constructor(initial = false) {
        this.#enabled = initial;
    }

    public set(enabled: boolean): void {
        if (this.#enabled === enabled) return;
        this.#enabled = enabled;
        const listeners = [...this.listeners];
        for (const listener of listeners) {
            if (this.#enabled !== enabled) break;
            if (this.listeners.has(listener)) listener();
        }
    }

    public subscribe(callback: () => void): () => void {
        this.listeners.add(callback);
        return () => { this.listeners.delete(callback); };
    }
}
