import type { AudioInventorySource } from '../../runtime/audioInventory';

export interface VoicePlayback {
    readonly finished: Promise<VoicePlaybackResult>;
    pause(): void;
    resume(): void;
    readonly state: 'completed' | 'failed' | 'loading' | 'paused' | 'playing' | 'stopped';
    stop(): void;
}

export interface VoicePlaybackOptions {
    characterId?: string;
    duration?: number;
    signal?: AbortSignal;
    source?: AudioInventorySource;
    start?: number;
    volume?: number;
}

export type VoicePlaybackResult = { error: unknown; reason: 'failed' } | { reason: 'completed' | 'stopped' };
