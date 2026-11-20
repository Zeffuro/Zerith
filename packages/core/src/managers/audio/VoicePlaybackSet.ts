import type { IMediaInstance } from '@pixi/sound';
import type { EventEmitter } from 'pixi.js';

import { sound } from '@pixi/sound';

import type { VoicePlayback, VoicePlaybackOptions, VoicePlaybackResult } from '../../interfaces/managers/VoicePlayback';
import type { AudioInventoryRow, AudioInventorySource, AudioInventoryVisitor } from '../../runtime/audioInventory';

import { audioInventoryLabel, audioInventorySource } from '../../runtime/audioInventory';
import { captureRestoreFields } from '../../runtime/jointRestoreGuards';
import { audioInstancePaused, createOwnedAudio, disposeOwnedAudio, findOwnedAudio, loadOwnedAudio } from './OwnedAudio';

interface VoiceEntry {
    characterId?: string;
    handle: VoicePlayback;
    inspect: () => AudioInventoryRow | undefined;
    pauseOwned: () => () => void;
    updateVolume: (updateMaster: boolean) => void;
}

type VoiceInstance = IMediaInstance & Pick<EventEmitter, 'listeners'>;

interface VoicePlaybackSetOptions {
    allocateAlias: () => string;
    assertActive: () => void;
    getMasterVolume: () => number;
    getVoiceVolume: () => number;
}

const maxCharacterVolumeEntries = 256;
const maxCharacterIdLength = 256;

export class VoicePlaybackSet {
    #epoch = 0;
    #revision = 0;
    private characterVolumes = new Map<string, number>();
    private readonly entries = new Set<VoiceEntry>();
    private readonly options: VoicePlaybackSetOptions;

    constructor(options: VoicePlaybackSetOptions) { this.options = options; }

    public captureRetirement(): { current: () => boolean; retire: () => void } {
        const epoch = this.#epoch, revision = this.#revision;
        const fields = captureRestoreFields(this, ['entries', 'options']);
        const options = captureRestoreFields(this.options, ['allocateAlias', 'assertActive', 'getMasterVolume', 'getVoiceVolume']);
        const current = () => fields() && options() && epoch === this.#epoch && revision === this.#revision
            && Object.getPrototypeOf(this) === VoicePlaybackSet.prototype && nativeVoiceDescriptors.every(([key, descriptor]) => !Object.hasOwn(this, key) && Object.getOwnPropertyDescriptor(VoicePlaybackSet.prototype, key)?.value === descriptor.value);
        if (!current()) throw new Error('Voice playback ownership changed.');
        return { current, retire: () => { this.#epoch++; } };
    }

    public inspect(visitor: AudioInventoryVisitor): boolean {
        for (const entry of this.entries) {
            if (!visitor.visit()) return false;
            const row = entry.inspect();
            if (row && !visitor.append(row)) return false;
        }
        return true;
    }

    public pause(): () => void {
        const resume = [...this.entries].map(entry => entry.pauseOwned());
        return () => { for (const release of resume.splice(0)) release(); };
    }

    public play(url: string, options: VoicePlaybackOptions = {}, defaultSource?: AudioInventorySource): VoicePlayback {
        this.options.assertActive();
        const { characterId: requestedCharacterId, duration, signal, start, volume: gain } = options;
        validateOptions({ duration, start, volume: gain });
        const characterId = typeof requestedCharacterId === 'string' ? requestedCharacterId : undefined;
        const displayCharacter = characterId === undefined ? undefined : audioInventoryLabel(characterId);
        const epoch = this.#epoch;
        this.#revision++;
        const admitted = () => epoch === this.#epoch;
        const owned = createOwnedAudio(this.options.allocateAlias());
        let instance: undefined | VoiceInstance;
        let attached = false;
        let state: VoicePlayback['state'] = 'loading';
        let settled = false;
        let source: AudioInventorySource | undefined;
        let paused = false;
        let pauseRevision = 0;
        let resolveFinished!: (result: VoicePlaybackResult) => void;
        const finished = new Promise<VoicePlaybackResult>(resolve => { resolveFinished = resolve; });
        const ownsInstance = () => !!instance && !!owned.sound?.media && !!findOwnedAudio(owned)
            && owned.sound.instances.includes(instance) && instance.listeners('stop').includes(onInstanceStop);
        const finish = (result: VoicePlaybackResult) => {
            if (settled) return;
            settled = true;
            this.#revision++;
            state = result.reason;
            if (ownsInstance()) instance!.off('stop', onInstanceStop);
            instance = undefined;
            signal?.removeEventListener('abort', onStop);
            this.entries.delete(entry);
            // Natural completion runs inside Pixi's instance-pool cleanup.
            queueMicrotask(() => disposeOwnedAudio(owned));
            resolveFinished(result);
        };
        const onStop = () => finish({ reason: 'stopped' });
        const onInstanceStop = () => { instance = undefined; finish({ reason: 'stopped' }); };
        const isActive = () => {
            if (settled || (!instance && !admitted())) return false;
            if ((instance && !ownsInstance()) || (owned.sound && (!owned.sound.media || !findOwnedAudio(owned)))) {
                instance = undefined;
                finish({ reason: 'stopped' });
                return false;
            }
            return true;
        };
        const pause = () => {
            if (!isActive()) return;
            this.#revision++;
            pauseRevision++;
            paused = true;
            state = 'paused';
            if (instance) instance.paused = true;
        };
        const resume = () => {
            if (!isActive()) return;
            this.#revision++;
            pauseRevision++;
            paused = false;
            state = instance ? 'playing' : 'loading';
            if (instance) instance.paused = false;
        };
        const handle: VoicePlayback = {
            finished,
            pause,
            resume,
            get state() { return !settled && ((!instance && !admitted()) || (instance && !ownsInstance())) ? 'stopped' : state; },
            stop: onStop,
        };
        const volume = () => (gain ?? 1) * this.options.getVoiceVolume()
            * (characterId === undefined ? 1 : this.characterVolumes.get(characterId) ?? 1);
        const entry: VoiceEntry = {
            characterId,
            handle,
            inspect: () => {
                if (settled || !admitted() || (instance && !ownsInstance())
                    || (owned.sound && (!owned.sound.media || !findOwnedAudio(owned)))) return;
                const suspended = instance ? audioInstancePaused(owned, instance) : paused;
                return { channel: 'voice', characterId: displayCharacter, loop: false, source,
                    state: suspended ? 'paused' : (instance ? 'playing' : 'loading') };
            },
            pauseOwned: () => {
                if (settled || paused) return () => {};
                pause();
                const revision = pauseRevision;
                return () => { if (!settled && paused && revision === pauseRevision) resume(); };
            },
            updateVolume: updateMaster => {
                if (!isActive()) return;
                if (updateMaster && owned.sound && !owned.disposalRequested) owned.sound.volume = this.options.getMasterVolume();
                if (instance) instance.volume = volume();
            },
        };
        this.entries.add(entry);
        try { source = audioInventorySource(Object.getOwnPropertyDescriptor(options, 'source')?.value ?? defaultSource); } catch { /* Ignore invalid diagnostic metadata. */ }
        if (settled) return handle;
        signal?.addEventListener('abort', onStop, { once: true });
        if (signal?.aborted) onStop();

        const attach = (playing: IMediaInstance) => {
            if (!isActive() || attached) return;
            const candidate = playing as VoiceInstance;
            if (!owned.sound?.instances.includes(candidate) || typeof candidate.listeners !== 'function') { finish({ reason: 'stopped' }); return; }
            attached = true;
            instance = candidate;
            this.#revision++;
            instance.on('stop', onInstanceStop);
            state = paused ? 'paused' : 'playing';
            if (paused) instance.paused = true;
            entry.updateVolume(true);
        };
        const loaded = new Promise<void>((resolve, reject) => {
            if (settled) { resolve(); return; }
            void loadOwnedAudio(owned, url, {
                ...this.options,
                getVolume: this.options.getMasterVolume,
            }, resolve, reject);
        });
        void loaded.then(async () => {
            if (settled) return;
            if (!admitted()) { finish({ reason: 'stopped' }); return; }
            if (!findOwnedAudio(owned)) throw new Error(`Voice '${url}' was replaced before playback.`);
            const playbackStart = start ?? 0;
            const playing = sound.play(owned.alias, {
                complete: () => finish({ reason: 'completed' }),
                end: duration === undefined ? undefined : playbackStart + duration,
                loaded: (_error, _sound, playing) => { if (playing) attach(playing); },
                loop: false,
                start: playbackStart,
                volume: volume(),
            });
            if (playing instanceof Promise) {
                await playing;
                if (!attached && !settled) finish({ reason: 'stopped' });
            } else attach(playing);
        }).catch((error: unknown) => finish(admitted() ? { error, reason: 'failed' } : { reason: 'stopped' }));
        return handle;
    }

    public setCharacterVolumes(volumes: Readonly<Record<string, number>>): void {
        const next = new Map<string, number>();
        for (const id of Object.keys(volumes)) {
            if (id.length === 0 || id.length > maxCharacterIdLength) continue;
            const gain: unknown = Object.getOwnPropertyDescriptor(volumes, id)?.value;
            if (typeof gain !== 'number' || !Number.isFinite(gain) || gain >= 1) continue;
            next.set(id, Math.max(0, gain));
            if (next.size === maxCharacterVolumeEntries) break;
        }
        const previous = this.characterVolumes;
        this.characterVolumes = next;
        for (const entry of this.entries) {
            const id = entry.characterId;
            if (id !== undefined && previous.get(id) !== next.get(id)) entry.updateVolume(false);
        }
    }

    public stop(): void {
        for (const entry of this.entries) entry.handle.stop();
    }

    public updateVolume(): void {
        for (const entry of this.entries) entry.updateVolume(true);
    }
}

function validateOptions(options: VoicePlaybackOptions): void {
    if (options.start !== undefined && (!Number.isFinite(options.start) || options.start < 0)) {
        throw new Error('Voice start must be a finite non-negative number.');
    }
    if (options.duration !== undefined && (!Number.isFinite(options.duration) || options.duration <= 0)) {
        throw new Error('Voice duration must be a finite positive number.');
    }
    if (options.duration !== undefined && !Number.isFinite((options.start ?? 0) + options.duration)) {
        throw new Error('Voice end must be a finite number.');
    }
    if (options.volume !== undefined && (!Number.isFinite(options.volume) || options.volume < 0)) {
        throw new Error('Voice volume must be a finite non-negative number.');
    }
}

const nativeVoiceDescriptors = Object.entries(Object.getOwnPropertyDescriptors(VoicePlaybackSet.prototype));
