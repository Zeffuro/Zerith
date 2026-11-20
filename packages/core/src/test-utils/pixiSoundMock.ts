import { EventEmitter } from 'pixi.js';
import { vi } from 'vitest';

type LoadedCallback = (error?: Error | null) => void;

type MockPlayOptions = { complete?: (...arguments_: unknown[]) => void; loop?: boolean; singleInstance?: boolean; volume?: number };

type SoundAddOptions = {
    loaded?: LoadedCallback;
    preload?: boolean;
    source?: ArrayBuffer;
    url: string;
};

export function createMockSound(isLoaded = true) {
    const resource = {
        destroy: vi.fn(() => { for (const instance of resource.instances) (instance as { destroy?: () => void }).destroy?.(); resource.instances.length = 0; resource.media = undefined; }),
        instances: [] as { volume: number }[],
        isLoaded,
        media: {} as object | undefined,
        volume: 1,
    };
    return resource;
}



export function createPixiSoundMock() {
    const aliases = new Map<string, ReturnType<typeof createMockSound>>();
    const pool: MockMediaInstance[] = [];
    const library = {
        add: vi.fn((url: string, options: SoundAddOptions) => {
            const loadedSound = createMockSound();
            aliases.set(url, loadedSound);
            options.loaded?.();
            return loadedSound;
        }),
        exists: vi.fn((url: string) => aliases.has(url)),
        find: vi.fn((url: string) => aliases.get(url)),
        init: vi.fn(),
        pause: vi.fn(),
        play: vi.fn((alias: string, options: MockPlayOptions = {}) => createMockMediaInstance(library['find'](alias)!, options, pool)),
        remove: vi.fn((url: string) => {
            aliases.get(url)?.destroy();
            aliases.delete(url);
        }),
        removeAll: vi.fn(() => aliases.clear()),
        resume: vi.fn(),
        stop: vi.fn((alias: string) => { const resource = library['find'](alias); if (resource) { const instances = [...resource.instances]; for (const instance of instances) (instance as { stop?: () => void }).stop?.(); resource.instances.length = 0; } }),
        stopAll: vi.fn(),
        useLegacy: true,
        volumeAll: 1,
    };
    return library;
}
let nextInstance = 0;

// Pixi pools EventEmitter instances globally and silently destroys them on single-instance replacement.
// eslint-disable-next-line unicorn/prefer-event-target
export class MockMediaInstance extends EventEmitter {
    public readonly id = ++nextInstance;
    public loop = false;
    public paused = false;
    public volume = 1;
    public destroy(): void { this.removeAllListeners(); }
    public stop(): void { this.emit('stop'); }
}

export function createMockMediaInstance(resource: ReturnType<typeof createMockSound>, options: MockPlayOptions = {}, pool: MockMediaInstance[] = []): MockMediaInstance {
    const recycle = (instance: MockMediaInstance) => {
        const index = resource.instances.indexOf(instance);
        if (index !== -1) resource.instances.splice(index, 1);
        instance.destroy();
        if (!pool.includes(instance)) pool.push(instance);
    };
    if (options.singleInstance) { const previous = [...resource.instances]; for (const instance of previous) recycle(instance as MockMediaInstance); }
    const instance = pool.pop() ?? new MockMediaInstance();
    instance.volume = options.volume ?? 1; instance.paused = false; instance.loop = options.loop ?? false;
    resource.instances.push(instance);
    instance.once('end', () => { options.complete?.(); recycle(instance); });
    instance.once('stop', () => recycle(instance));
    return instance;
}
