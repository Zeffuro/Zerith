import type { StoryAudioSource } from '../../managers/audio/StoryAudioSnapshot';
import type { AudioConfig } from '../../managers/AudioManager';
import type { AudiosheetDescriptor } from '../../types';
import type { IBaseManager } from './IBaseManager';
import type { VoicePlayback, VoicePlaybackOptions } from './VoicePlayback';

export interface CuePlaybackOptions {
    channel?: 'bgm' | 'sfx';
    loop?: boolean;
    signal?: AbortSignal;
    source?: StoryAudioSource;
    volume?: number;
}

export interface IAudioManager extends IBaseManager {
    audioExists(url: string): boolean;
    bgmVolume: number;
    currentBgmUrl: string | undefined;
    getVolumes(): Required<Omit<AudioConfig, 'defaultBlipUrl'>>;
    isBgmPlaybackActive?(signal: AbortSignal): boolean;
    isBgmPlaybackCurrent?(signal: AbortSignal): boolean;
    loadAudiosheet(sheetName: string, descriptor: AudiosheetDescriptor, options?: { preload?: boolean; signal?: AbortSignal }): Promise<void>;
    masterVolume: number;
    muted: boolean;
    pauseBgm(): void;
    pauseVoiceLines(): () => void;
    playBgm(url: string, loop: boolean, volume?: number, options?: { signal?: AbortSignal; source?: StoryAudioSource }): Promise<void>;
    playCue(sheetName: string, cueName: string, options?: CuePlaybackOptions): Promise<void>;
    playSfx(url: string, volume?: number, options?: SfxPlaybackOptions): Promise<void>;
    /** Typing blips; use playVoiceLine for recorded dialogue. */
    playVoice(url: string): Promise<void>;
    playVoiceCue(sheetName: string, cueName: string, options?: VoicePlaybackOptions): VoicePlayback;
    /** Owns a decoded clip until completion or cancellation, without retaining it in the preload cache. */
    playVoiceLine(url: string, options?: VoicePlaybackOptions): VoicePlayback;
    preloadAudio(url: string): Promise<void>;
    resumeBgm(): void;
    setCharacterVoiceVolumes?(volumes: Readonly<Record<string, number>>): void;
    setMasterVolume(v: number): void;
    setVolume(channel: 'bgm' | 'sfx' | 'voice', v: number): void;
    sfxVolume: number;
    stopAll(): void;
    stopBgm(): void;
    voiceVolume: number;
}

export interface SfxPlaybackOptions {
    duration?: number;
    loop?: boolean;
    signal?: AbortSignal;
    source?: StoryAudioSource;
    start?: number;
}


