import type { IMediaInstance, PlayOptions } from '@pixi/sound';
import type { EventEmitter } from 'pixi.js';

import { sound } from '@pixi/sound';

import type { AudioInventoryRow } from '../../runtime/audioInventory';
import type { OwnedAudio } from './OwnedAudio';

import { captureRestoreFields } from '../../runtime/jointRestoreGuards';
import { audioInstancePaused, findOwnedAudio } from './OwnedAudio';

export interface OwnedStoryRequest {
    readonly active: boolean;
    readonly inventoryState: AudioInventoryRow['state'] | undefined;
    readonly loop: boolean;
    pause(paused: boolean): void;
    readonly paused: boolean;
    readonly playing: boolean;
    release(): void;
    readonly signal: AbortSignal | undefined;
    start(owned: OwnedAudio, options: PlayOptions): Promise<void>;
    stop(): void;
    volume(volume: number): void;
    wait(pending: Promise<void>): Promise<boolean>;
}
type StoryInstance = IMediaInstance & Pick<EventEmitter, 'listeners'>;

export class OwnedStoryAudio {
    #epoch = 0;
    #revision = 0;
    private readonly requests = new Set<OwnedStoryRequest>();
    private readonly signals = new Map<AbortSignal, { abort: () => void; requests: Set<OwnedStoryRequest> }>();

    public captureRetirement(): { current: () => boolean; retire: () => void } {
        const epoch = this.#epoch, revision = this.#revision;
        const fields = captureRestoreFields(this, ['requests', 'signals']);
        const current = () => fields() && epoch === this.#epoch && revision === this.#revision
            && Object.getPrototypeOf(this) === OwnedStoryAudio.prototype && nativeStoryDescriptors.every(([key, descriptor]) => !Object.hasOwn(this, key) && Object.getOwnPropertyDescriptor(OwnedStoryAudio.prototype, key)?.value === descriptor.value);
        if (!current()) throw new Error('Story audio ownership changed.');
        return { current, retire: () => { this.#epoch++; } };
    }

    public request(signal?: AbortSignal, retired?: (reason: 'ended' | 'stopped') => void): OwnedStoryRequest {
        const epoch = this.#epoch;
        const admitted = () => epoch === this.#epoch;
        this.#revision++;
        let active = !signal?.aborted;
        let instance: StoryInstance | undefined;
        let resource: OwnedAudio | undefined;
        let attached = false;
        let close!: () => void;
        const closed = new Promise<void>(resolve => { close = resolve; });
        const ownsInstance = () => !!instance && !!resource?.sound?.media && !resource.disposalRequested
            && resource.sound.instances.includes(instance) && instance.listeners('stop').includes(onStop);
        const finish = (reason: 'ended' | 'stopped') => {
            if (!active) return;
            const owned = ownsInstance() ? instance : undefined;
            active = false;
            this.#revision++;
            owned?.off('stop', onStop);
            instance = undefined;
            if (signal) this.unsubscribe(signal, request);
            this.requests.delete(request);
            close();
            retired?.(reason);
        };
        const onStop = () => finish('stopped');
        const stop = () => {
            const playing = ownsInstance() ? instance : undefined;
            finish('stopped');
            playing?.stop();
        };
        const attach = (playing: unknown) => {
            if (!active) return;
            if (attached) {
                if (instance !== playing || !ownsInstance()) finish('stopped');
                return;
            }
            if (!storyInstance(playing) || !resource?.sound?.media || !resource.sound.instances.includes(playing)) { finish('stopped'); return; }
            attached = true;
            this.#revision++;
            instance = playing;
            instance.on('stop', onStop);
            if (signal?.aborted) stop();
        };
        const request: OwnedStoryRequest = {
            get active() { return active && admitted() && !signal?.aborted; },
            get inventoryState() {
                if (!request.active) return;
                if (ownsInstance()) return audioInstancePaused(resource, instance!) ? 'paused' : 'playing';
                if (!attached) return 'loading';
            },
            get loop() { return ownsInstance() ? instance!.loop : false; },
            pause: paused => { if (ownsInstance()) instance!.paused = paused; },
            get paused() { return ownsInstance() ? instance!.paused : false; },
            get playing() { return active && ownsInstance(); },
            release: () => finish('ended'),
            signal,
            start: async (owned, options) => {
                if (!request.active) return;
                resource = owned;
                try {
                    if (!findOwnedAudio(owned) || !owned.sound?.media) throw new Error('The story audio source was replaced before playback.');
                    const { end, start, ...playback } = options;
                    // Pixi applies its defaults only when the playback bounds are absent.
                    const playing = sound.play(owned.alias, { ...playback,
                        ...(start === undefined ? {} : { start }), ...(end === undefined ? {} : { end }),
                        complete: () => finish('ended'),
                        loaded: (_error, _sound, loaded) => { if (loaded) attach(loaded); },
                    });
                    if (playing instanceof Promise) {
                        await playing;
                        // A loaded Pixi sound returns synchronously; never adopt an unobserved pooled successor.
                        if (!attached && active) finish('stopped');
                    } else attach(playing);
                } catch (error) { stop(); throw error; }
            },
            stop,
            volume: volume => { if (ownsInstance()) instance!.volume = volume; },
            wait: pending => Promise.race([pending.then(() => true), closed.then(() => false)]),
        };
        if (active) {
            this.requests.add(request);
            if (signal) this.subscribe(signal, request);
            if (signal?.aborted) stop();
        } else close();
        return request;
    }

    public stop(): void { const pending = [...this.requests]; for (const request of pending) request.stop(); }

    private subscribe(signal: AbortSignal, request: OwnedStoryRequest): void {
        let group = this.signals.get(signal);
        if (!group) {
            const requests = new Set<OwnedStoryRequest>();
            const abort = () => { const pending = [...requests]; for (const request of pending) request.stop(); };
            group = { abort, requests };
            this.signals.set(signal, group);
            signal.addEventListener('abort', abort, { once: true });
        }
        group.requests.add(request);
    }

    private unsubscribe(signal: AbortSignal, request: OwnedStoryRequest): void {
        const group = this.signals.get(signal);
        if (!group) return;
        group.requests.delete(request);
        if (group.requests.size === 0) {
            signal.removeEventListener('abort', group.abort);
            this.signals.delete(signal);
        }
    }
}

function storyInstance(value: unknown): value is StoryInstance {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Partial<StoryInstance>;
    return typeof candidate.stop === 'function' && typeof candidate.on === 'function' && typeof candidate.off === 'function' && typeof candidate.listeners === 'function';
}

const nativeStoryDescriptors = Object.entries(Object.getOwnPropertyDescriptors(OwnedStoryAudio.prototype));
