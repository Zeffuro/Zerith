import type { CuePlaybackOptions } from '../interfaces/managers';
import type { VoicePlayback, VoicePlaybackOptions } from '../interfaces/managers/VoicePlayback';
import type { AudioCue, AudiosheetDescriptor } from '../types';
import type { OwnedAudio } from './audio/OwnedAudio';
import type { PreparedStorySound } from './audio/StoryAudioCheckpoint';
import type { StoryAudioEntry, StoryAudioSource } from './audio/StoryAudioSnapshot';

import { registerAudioInventory, unregisterAudioInventory } from '../runtime/audioInventory';
import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';
import { createOwnedAudio, disposeOwnedAudio, findOwnedAudio, loadOwnedAudio } from './audio/OwnedAudio';
import { OwnedStoryAudio, type OwnedStoryRequest } from './audio/OwnedStoryAudio';
import { registerStoryAudioHost } from './audio/StoryAudioCheckpoint';
import { parseStoryAudioSnapshot } from './audio/StoryAudioSnapshot';
import { StoryAudioState } from './audio/StoryAudioState';
import { VoicePlaybackSet } from './audio/VoicePlaybackSet';

export interface AudioConfig {
    bgmVolume?: number;
    defaultBlipUrl?: null | string;
    masterVolume?: number;
    muted?: boolean;
    sfxVolume?: number;
    voiceVolume?: number;
}

type AudiosheetRuntimeDescriptor = {
    cues: Record<string, AudioCue>;
    source: string;
};

let nextAudioOwner = 0;

export class AudioManager {
    public bgmVolume: number;
    public currentBgmUrl: string | undefined;
    public masterVolume: number;
    public sfxVolume: number;

    public voiceVolume: number;

    public get muted(): boolean {
        return this._muted;
    }

    public set muted(value: boolean) {
        this._muted = value;
        this.updateSystemVolume();
    }

    private _muted: boolean = false;
    private activeBgm: OwnedStoryRequest | undefined;
    private readonly audio = new Map<string, OwnedAudio>();
    private readonly audiosheets = new Map<string, AudiosheetRuntimeDescriptor>();
    private bgmEpoch = 0;
    private currentBgmVolume = 1;
    private destroyed = false;
    private lastBgm: OwnedStoryRequest | undefined;
    private nextAlias = 0;
    private readonly owner = ++nextAudioOwner;
    private readonly pendingAudio = new Map<string, { cancel: () => void; promise: Promise<void> }>();
    private pendingBgm: OwnedStoryRequest | undefined;
    private pendingBgmEpoch = 0;
    private readonly preparedStoryAudio = new Set<() => void>();
    private readonly restoredAudio = new Set<OwnedAudio>();
    private readonly restoredStarting = new Map<OwnedAudio, number>();
    private readonly sheetLoads = new Map<string, object>();
    private readonly story = new OwnedStoryAudio();
    private readonly storyState = new StoryAudioState();
    private readonly voices = new VoicePlaybackSet({
        allocateAlias: () => `zerith-voice-${this.owner}-${++this.nextAlias}`,
        assertActive: () => this.assertActive(),
        getMasterVolume: () => this._muted ? 0 : this.masterVolume,
        getVoiceVolume: () => this.voiceVolume,
    });

    constructor(config: AudioConfig = {}) {
        this.bgmVolume = config.bgmVolume ?? 1;
        this.sfxVolume = config.sfxVolume ?? 1;
        this.voiceVolume = config.voiceVolume ?? 1;
        this.masterVolume = config.masterVolume ?? 1;
        this._muted = config.muted ?? false;
        if (new.target === AudioManager) {
            const inspectStory = this.storyState.inspect.bind(this.storyState);
            const inspectVoices = this.voices.inspect.bind(this.voices);
            registerAudioInventory(this, visitor => { if (inspectVoices(visitor)) inspectStory(visitor); });
        }
        if (new.target === AudioManager) registerPresentationRestoreOwner(this, { capture: () => {
            const fields = captureRestoreFields(this, ['story', 'voices', 'destroyed', 'bgmEpoch', 'pendingBgm', 'activeBgm', 'lastBgm', 'audio', 'audiosheets', 'pendingAudio', 'sheetLoads', 'storyState']);
            const state = captureRestoreFields(this.storyState, ['admission', 'revision']);
            const story = captureStoryRetirement.call(this.story), voices = captureVoiceRetirement.call(this.voices);
            const current = () => fields() && state() && story.current() && voices.current() && !this.destroyed
                && Object.getPrototypeOf(this) === AudioManager.prototype && nativeAudioDescriptors.every(([key, descriptor]) => {
                    const value = Object.getOwnPropertyDescriptor(AudioManager.prototype, key);
                    return !Object.hasOwn(this, key) && value?.value === descriptor.value && value?.get === descriptor.get && value?.set === descriptor.set;
                });
            if (!current()) throw new Error('Audio presentation ownership changed.');
            return { current, retire: () => { story.retire(); voices.retire(); } };
        } });
        registerStoryAudioHost(this, {
            admission: () => this.storyState.admission,
            capture: () => this.storyState.capture(),
            current: () => !this.destroyed && Object.getPrototypeOf(this) === AudioManager.prototype
                && nativeAudioDescriptors.every(([key, descriptor]) => {
                    const current = Object.getOwnPropertyDescriptor(AudioManager.prototype, key);
                    return !Object.hasOwn(this, key) && current?.value === descriptor.value && current?.get === descriptor.get && current?.set === descriptor.set;
                }),
            restart: (sound, entry, channel, signal) => this.restartStoryAudio(sound, entry, channel, signal),
            revision: () => this.storyState.revision,
            stage: (url, signal) => this.stageStoryAudio(url, signal),
            stop: () => nativeStopAll.call(this),
        });
    }

    public audioExists(url: string): boolean {
        return !this.destroyed && this.findAudio(url)?.sound?.isLoaded === true;
    }

    public destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        unregisterAudioInventory(this);
        this.storyState.revision++;
        for (const dispose of this.preparedStoryAudio) dispose();
        this.story.stop();
        this.sheetLoads.clear();
        this.voices.stop();
        for (const pending of this.pendingAudio.values()) pending.cancel();
        this.pendingAudio.clear();
        this.audiosheets.clear();
        for (const owned of this.audio.values()) this.disposeAudio(owned);
        for (const owned of this.restoredAudio) this.disposeAudio(owned);
        this.restoredAudio.clear(); this.restoredStarting.clear();
        this.audio.clear();
        this.lastBgm = undefined;
        this.currentBgmUrl = undefined;
    }


    public getVolumes(): Required<Omit<AudioConfig, 'defaultBlipUrl'>> {
        return {
            bgmVolume: this.bgmVolume,
            masterVolume: this.masterVolume,
            muted: this._muted,
            sfxVolume: this.sfxVolume,
            voiceVolume: this.voiceVolume
        };
    }


    public init() {
        this.assertActive();
        this.updateSystemVolume();
    }

    public isBgmPlaybackActive(signal: AbortSignal): boolean {
        return this.activeBgm?.signal === signal && this.activeBgm.playing;
    }

    public isBgmPlaybackCurrent(signal: AbortSignal): boolean {
        return !signal.aborted && this.lastBgm?.signal === signal && this.currentBgmUrl !== undefined;
    }

    public async loadAudiosheet(sheetName: string, descriptor: AudiosheetDescriptor, options?: { preload?: boolean; signal?: AbortSignal }): Promise<void> {
        this.assertActive();
        if (options?.signal?.aborted) return;
        this.storyState.admission++; this.storyState.revision++;
        const token = {};
        this.sheetLoads.set(sheetName, token);
        const request = this.story.request(options?.signal);
        try {
            if (options?.preload !== false) await request.wait(this.preloadAudio(descriptor.source));
            this.assertActive();
            if (!request.active || this.sheetLoads.get(sheetName) !== token) return;
            this.audiosheets.set(sheetName, { cues: descriptor.cues, source: descriptor.source });
        } finally {
            request.release();
            if (this.sheetLoads.get(sheetName) === token) this.sheetLoads.delete(sheetName);
        }
    }

    public pauseBgm(): void {
        this.storyState.revision++;
        this.bgmEpoch++;
        this.pendingBgm?.stop();
        this.activeBgm?.pause(true);
    }

    public pauseVoiceLines(): () => void {
        return this.voices.pause();
    }

    public async playBgm(url: string, loop: boolean, volume: number = 1, options?: { signal?: AbortSignal; source?: StoryAudioSource }): Promise<void> {
        this.assertActive();
        if (options?.signal?.aborted) return;
        const request = this.beginBgm(options?.signal);
        this.storyState.begin(request, 'bgm', loop, this.storyEntry(options?.source, loop, volume, 0));
        try {
            await request.wait(this.preloadAudio(url));
            this.assertActive();
            if (!this.admitBgm(request, url, volume)) return;
            await request.start(this.requireAudio(url), { loop, volume: volume * this.bgmVolume });
        } catch (error) { request.stop(); throw error; }
        finally { this.storyState.settled(request); if (!request.playing) request.release(); }
    }

    public async playCue(sheetName: string, cueName: string, options: CuePlaybackOptions = {}): Promise<void> {
        this.assertActive();
        if (options.signal?.aborted) return;
        const descriptor = this.audiosheets.get(sheetName);
        if (!descriptor) throw new Error(`Audiosheet '${sheetName}' is not loaded.`);
        const cue = Object.hasOwn(descriptor.cues, cueName) ? descriptor.cues[cueName] : undefined;
        if (!cue) throw new Error(`Cue '${cueName}' not found in audiosheet '${sheetName}'.`);
        const channel = options.channel ?? 'sfx';
        const volume = (options.volume ?? 1) * (cue.volume ?? 1);
        const request = channel === 'bgm' ? this.beginBgm(options.signal) : this.beginSfx(options.signal);
        const playback = toCuePlaybackOptions(cue, channel, options.loop);
        this.storyState.begin(request, channel, playback.loop, this.storyEntry(options.source, playback.loop, options.volume ?? 1, playback.start, cue.duration, cue.volume ?? 1));
        try {
            await request.wait(this.preloadAudio(descriptor.source));
            this.assertActive();
            if (!request.active || this.audiosheets.get(sheetName) !== descriptor) return;
            if (channel === 'bgm' && !this.admitBgm(request, descriptor.source, volume)) return;
            await request.start(this.requireAudio(descriptor.source), {
                ...toCuePlaybackOptions(cue, channel, options.loop),
                volume: volume * (channel === 'bgm' ? this.bgmVolume : this.sfxVolume),
            });
        } catch (error) { request.stop(); throw error; }
        finally { this.storyState.settled(request); if (!request.playing) request.release(); }
    }

    public async playSfx(url: string, volume: number = 1, options?: { duration?: number; loop?: boolean; signal?: AbortSignal; source?: StoryAudioSource; start?: number }): Promise<void> {
        this.assertActive();
        if (options?.signal?.aborted) return;
        const request = this.beginSfx(options?.signal);
        this.storyState.begin(request, 'sfx', options?.loop ?? false, this.storyEntry(options?.source, options?.loop ?? false, volume, options?.start ?? 0, options?.duration));
        try {
            await request.wait(this.preloadAudio(url));
            this.assertActive();
            if (!request.active) return;
            const start = options?.start;
            await request.start(this.requireAudio(url), {
                end: options?.duration === undefined ? undefined : (start ?? 0) + options.duration,
                loop: options?.loop ?? false, start, volume: volume * this.sfxVolume,
            });
        } catch (error) { request.stop(); throw error; }
        finally { this.storyState.settled(request); if (!request.playing) request.release(); }
    }

    public async playVoice(url: string): Promise<void> {
        this.assertActive();
        const request = this.beginSfx();
        this.storyState.begin(request, 'typing', false);
        try {
            await request.wait(this.preloadAudio(url));
            this.assertActive();
            if (!request.active) return;
            await request.start(this.requireAudio(url), { volume: 0.1 * this.voiceVolume });
        } catch (error) { request.stop(); throw error; }
        finally { this.storyState.settled(request); if (!request.playing) request.release(); }
    }

    public playVoiceCue(sheetName: string, cueName: string, options: VoicePlaybackOptions = {}): VoicePlayback {
        const sheet = this.audiosheets.get(sheetName);
        const cue = sheet && Object.hasOwn(sheet.cues, cueName) ? sheet.cues[cueName] : undefined;
        if (!sheet || !cue) throw new Error(`Unknown voice cue '${sheetName}:${cueName}'.`);
        return this.voices.play(sheet.source, {
            ...options,
            duration: options.duration ?? cue.duration,
            start: options.start ?? cue.start,
            volume: (options.volume ?? 1) * (cue.volume ?? 1),
        }, { cue: cueName, kind: 'cue', sheet: sheetName });
    }

    public playVoiceLine(url: string, options: VoicePlaybackOptions = {}): VoicePlayback {
        return this.voices.play(url, options);
    }

    public preloadAudio(url: string): Promise<void> {
        if (this.destroyed) return Promise.reject(new Error('Audio manager is destroyed.'));
        const existing = this.pendingAudio.get(url);
        if (existing) return existing.promise;
        if (this.audioExists(url)) return Promise.resolve();

        let resolveLoad!: () => void;
        let rejectLoad!: (error: unknown) => void;
        const previous = this.audio.get(url);
        if (previous) this.disposeAudio(previous);
        const owned = createOwnedAudio(`zerith-audio-${this.owner}-${++this.nextAlias}`);
        this.audio.set(url, owned);
        const loaded = new Promise<void>((resolve, reject) => {
            resolveLoad = resolve;
            rejectLoad = reject;
        });
        const pending = {
            cancel: () => rejectLoad(new Error('Audio manager was destroyed while loading.')),
            promise: loaded.then(() => {
                if (this.destroyed) throw new Error('Audio manager was destroyed while loading.');
                if (!this.audioExists(url) || this.audio.get(url) !== owned) {
                    throw new Error(`Audio '${url}' was replaced before loading finished.`);
                }
            }).catch((error: unknown) => {
                this.disposeAudio(owned);
                if (this.audio.get(url) === owned) this.audio.delete(url);
                throw error;
            }).finally(() => {
                if (this.pendingAudio.get(url) === pending) this.pendingAudio.delete(url);
            }),
        };
        this.pendingAudio.set(url, pending);
        void loadOwnedAudio(owned, url, {
            allocateAlias: () => `zerith-audio-${this.owner}-${++this.nextAlias}`,
            assertActive: () => this.assertActive(),
            getVolume: () => this._muted ? 0 : this.masterVolume,
        }, resolveLoad, rejectLoad);
        return pending.promise;
    }

    public resumeBgm(): void {
        this.storyState.revision++;
        this.bgmEpoch++;
        this.pendingBgm?.stop();
        this.activeBgm?.pause(false);
    }

    public setCharacterVoiceVolumes(volumes: Readonly<Record<string, number>>): void {
        this.voices.setCharacterVolumes(volumes);
    }

    public setMasterVolume(v: number) {
        this.masterVolume = v;
        this.updateSystemVolume();
    }

    public setVolume(channel: 'bgm' | 'sfx' | 'voice', v: number) {
        switch (channel) {
            case 'bgm': {
                this.bgmVolume = v;
                this.applyBgmVolume();
                break;
            }
            case 'sfx': {
                this.sfxVolume = v;
                break;
            }
            case 'voice': {
                this.voiceVolume = v;
                this.voices.updateVolume();
                break;
            }
        }
    }

    public stopAll(): void {
        this.storyState.revision++;
        this.bgmEpoch++;
        this.story.stop();
        this.voices.stop();
        this.pruneRestoredAudio();
        this.lastBgm = undefined;
        this.currentBgmUrl = undefined;
    }

    public stopBgm(): void {
        this.storyState.revision++;
        this.bgmEpoch++;
        this.pendingBgm?.stop();
        this.activeBgm?.stop();
        this.lastBgm = undefined;
        this.currentBgmUrl = undefined;
    }

    private admitBgm(request: OwnedStoryRequest, url: string, volume: number): boolean {
        if (!request.active || this.pendingBgm !== request || this.pendingBgmEpoch !== this.bgmEpoch) return false;
        this.activeBgm?.stop();
        if (!request.active || this.pendingBgm !== request || this.pendingBgmEpoch !== this.bgmEpoch) return false;
        this.pendingBgm = undefined;
        this.activeBgm = request;
        this.lastBgm = request;
        this.currentBgmUrl = url;
        this.currentBgmVolume = volume;
        return true;
    }

    private applyBgmVolume() { this.activeBgm?.volume(this.currentBgmVolume * this.bgmVolume); }

    private assertActive() {
        if (this.destroyed) throw new Error('Audio manager is destroyed.');
    }

    private beginBgm(signal?: AbortSignal): OwnedStoryRequest {
        this.bgmEpoch++;
        this.pendingBgm?.stop();
        const identity: { request?: OwnedStoryRequest } = {};
        const request = this.story.request(signal, reason => {
            const request = identity.request;
            if (request) this.storyState.remove(request);
            queueMicrotask(() => this.pruneRestoredAudio());
            if (request && this.pendingBgm === request) this.pendingBgm = undefined;
            if (request && this.activeBgm === request) this.activeBgm = undefined;
            if (request && this.lastBgm === request && reason !== 'ended') {
                this.lastBgm = undefined; this.currentBgmUrl = undefined;
            }
        });
        identity.request = request;
        this.pendingBgm = request;
        this.pendingBgmEpoch = this.bgmEpoch;
        return request;
    }

    private beginSfx(signal?: AbortSignal): OwnedStoryRequest {
        const request = this.story.request(signal, () => { this.storyState.remove(request); queueMicrotask(() => this.pruneRestoredAudio()); });
        return request;
    }

    private disposeAudio(owned: OwnedAudio) {
        disposeOwnedAudio(owned);
    }

    private findAudio(url: string): OwnedAudio | undefined {
        return findOwnedAudio(this.audio.get(url));
    }

    private pruneRestoredAudio(): void {
        for (const owned of this.restoredAudio) {
            if (owned.sound?.instances.length || this.restoredStarting.has(owned)) continue;
            this.restoredAudio.delete(owned); this.disposeAudio(owned);
        }
    }

    private requireAudio(url: string): OwnedAudio {
        const owned = this.findAudio(url);
        if (!owned) throw new Error(`Audio '${url}' was replaced before playback.`);
        return owned;
    }

    private restartStoryAudio(sound: PreparedStorySound, entry: StoryAudioEntry, channel: 'bgm' | 'sfx', signal: AbortSignal): { pending: Promise<void>; stop(): void } {
        sound.adopt();
        const request = channel === 'bgm' ? this.beginBgm(signal) : this.beginSfx(signal);
        const volume = entry.gain * (entry.cueGain ?? 1);
        this.storyState.begin(request, channel, entry.loop, entry);
        this.restoredStarting.set(sound.owned, (this.restoredStarting.get(sound.owned) ?? 0) + 1);
        let pending: Promise<void>;
        if (channel === 'bgm' && !this.admitBgm(request, sound.url, volume)) pending = Promise.resolve();
        else {
            pending = request.start(sound.owned, {
                end: entry.duration === undefined ? undefined : entry.start + entry.duration,
                loop: entry.loop, start: entry.start, volume: volume * (channel === 'bgm' ? this.bgmVolume : this.sfxVolume),
            });
            request.pause(entry.paused);
        }
        return {
            pending: pending.catch((error: unknown) => { request.stop(); throw error; }).finally(() => {
                const remaining = (this.restoredStarting.get(sound.owned) ?? 1) - 1;
                if (remaining) this.restoredStarting.set(sound.owned, remaining); else this.restoredStarting.delete(sound.owned);
                this.storyState.settled(request); if (!request.playing) request.release();
                this.pruneRestoredAudio();
            }),
            stop: () => request.stop(),
        };
    }

    private async stageStoryAudio(url: string, signal: AbortSignal): Promise<PreparedStorySound> {
        this.assertActive();
        const owned = createOwnedAudio(`zerith-audio-${this.owner}-${++this.nextAlias}`);
        let adopted = false;
        let rejectAbort!: (error: unknown) => void;
        const dispose = () => {
            this.preparedStoryAudio.delete(dispose); signal.removeEventListener('abort', abort);
            if (!adopted) { disposeOwnedAudio(owned); rejectAbort(new Error('Story audio preparation was cancelled.')); }
        };
        this.preparedStoryAudio.add(dispose);
        const abort = () => { dispose(); rejectAbort(new Error('Story audio preparation was cancelled.')); };
        const cancelled = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
        signal.addEventListener('abort', abort, { once: true });
        const loaded = new Promise<void>((resolve, reject) => {
            void loadOwnedAudio(owned, url, {
                allocateAlias: () => `zerith-audio-${this.owner}-${++this.nextAlias}`,
                assertActive: () => this.assertActive(),
                getVolume: () => this._muted ? 0 : this.masterVolume,
            }, resolve, reject);
        });
        try {
            if (signal.aborted) abort();
            await Promise.race([loaded, cancelled]);
            if (signal.aborted || !findOwnedAudio(owned) || !owned.sound?.isLoaded) throw new Error('Prepared audio was replaced.');
            signal.removeEventListener('abort', abort);
            return {
                adopt: () => {
                    if (adopted) return;
                    this.preparedStoryAudio.delete(dispose); signal.removeEventListener('abort', abort);
                    this.restoredAudio.add(owned); adopted = true;
                    if (owned.sound) owned.sound.volume = this._muted ? 0 : this.masterVolume;
                },
                dispose,
                isCurrent: () => !this.destroyed && !!findOwnedAudio(owned) && owned.sound?.isLoaded === true,
                owned, url,
            };
        } catch (error) { dispose(); throw error; }
    }

    private storyEntry(source: StoryAudioSource | undefined, loop: boolean, gain: number, start: number, duration?: number, cueGain?: number): StoryAudioEntry | undefined {
        if (!source) return;
        const entry = { gain, loop, paused: false, source, start, ...(duration === undefined ? {} : { duration }), ...(cueGain === undefined ? {} : { cueGain }) };
        try { return parseStoryAudioSnapshot({ bgm: entry, sfx: [], version: 1 }).bgm; } catch { return; }
    }

    private updateSystemVolume() {
        this.voices.updateVolume();
        for (const owned of [...this.audio.values(), ...this.restoredAudio]) {
            const snd = findOwnedAudio(owned)?.sound;
            if (snd) snd.volume = this._muted ? 0 : this.masterVolume;
        }
    }
}

function toCuePlaybackOptions(
    cue: AudioCue,
    channel: 'bgm' | 'sfx',
    loopOverride?: boolean,
): { end?: number; loop: boolean; start: number } {
    const start = cue.start;
    const end = cue.duration === undefined ? undefined : start + cue.duration;

    return {
        end,
        loop: loopOverride ?? cue.loop ?? (channel === 'bgm'),
        start,
    };
}


// Capture the builtin method once; checkpoint cleanup must bypass later overrides.

// eslint-disable-next-line @typescript-eslint/unbound-method
const nativeStopAll = AudioManager.prototype.stopAll;
const nativeAudioDescriptors = Object.entries(Object.getOwnPropertyDescriptors(AudioManager.prototype));

// eslint-disable-next-line @typescript-eslint/unbound-method
const captureStoryRetirement = OwnedStoryAudio.prototype.captureRetirement;
// eslint-disable-next-line @typescript-eslint/unbound-method
const captureVoiceRetirement = VoicePlaybackSet.prototype.captureRetirement;
