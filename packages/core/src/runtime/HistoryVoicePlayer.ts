import type { IAssetManager, IAudioManager } from '../interfaces/managers';
import type { VoicePlayback, VoicePlaybackOptions, VoicePlaybackResult } from '../interfaces/managers/VoicePlayback';
import type { HistoryVoice } from '../managers/historyVoice';

import { normalizeHistoryVoice } from '../managers/historyVoice';
import { parseAudiosheetDescriptor } from '../schemas';
import { voiceCueSourcePath } from '../utils/DialogueVoice';
import { resolveLocalAssetPath } from '../utils/localAssetPath';

type Replay = { controller: AbortController; handle?: VoicePlayback };

export class HistoryVoicePlayer {
    #active: Replay | undefined;
    #revision = 0;
    private readonly assets: IAssetManager;
    private readonly audio: IAudioManager;

    constructor(assets: IAssetManager, audio: IAudioManager) {
        this.assets = assets;
        this.audio = audio;
    }

    public async play(value: unknown, owns: () => boolean): Promise<undefined | VoicePlaybackResult> {
        const admission = this.#revision;
        const voice = normalizeHistoryVoice(value);
        if (!voice || admission !== this.#revision || !owns() || admission !== this.#revision) return;
        this.#revision++;
        const previous = this.#active;
        const replay: Replay = { controller: new AbortController() };
        this.#active = replay;
        const current = () => this.#active === replay && owns() && this.#active === replay;
        try {
            retire(previous);
            if (!current()) return;
            const clip = await this.resolve(voice, current);
            if (!clip || !current()) return;
            const handle = this.audio.playVoiceLine(clip.url, { ...clip.options, signal: replay.controller.signal });
            replay.handle = handle;
            if (!current()) { handle.stop(); return; }
            const result = await handle.finished;
            if (current()) return result;
        } catch (error) {
            if (current()) return { error, reason: 'failed' };
        } finally {
            if (this.#active === replay) {
                this.#active = undefined;
                retire(replay);
            }
        }
    }

    public stop(): void {
        this.#revision++;
        const active = this.#active;
        this.#active = undefined;
        retire(active);
    }

    private async resolve(voice: HistoryVoice, current: () => boolean): Promise<{ options: VoicePlaybackOptions; url: string } | undefined> {
        const options: VoicePlaybackOptions = {
            characterId: voice.characterId,
            source: voice.cue ? { cue: voice.cue, kind: 'cue', sheet: voice.assetUrl } : { kind: 'url', url: voice.assetUrl },
            volume: voice.volume ?? 1,
        };
        let path = voice.assetUrl;
        if (voice.cue) {
            const value = await this.assets.load<unknown>(path.replace(/^\//u, ''));
            if (!current()) return;
            const descriptor = parseAudiosheetDescriptor(value);
            if (!descriptor.success || !Object.hasOwn(descriptor.data.cues, voice.cue)) throw new Error('The history voice cue is unavailable.');
            const cue = descriptor.data.cues[voice.cue];
            const source = resolveLocalAssetPath(voiceCueSourcePath(path, descriptor.data.source));
            if (!source) throw new Error('The history voice cue source is outside the project.');
            path = source;
            options.start = cue.start;
            options.duration = cue.duration;
            options.volume = (voice.volume ?? 1) * (cue.volume ?? 1);
        }
        return { options, url: await this.assets.resolve(path.replace(/^\//u, '')) };
    }
}

function retire(replay: Replay | undefined): void {
    if (replay?.handle?.state === 'playing') replay.handle.pause();
    replay?.controller.abort();
    replay?.handle?.stop();
}
