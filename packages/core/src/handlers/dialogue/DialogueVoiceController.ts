import type { IAssetManager, IAudioManager, VoicePlayback, VoicePlaybackResult } from '../../interfaces/managers';
import type { DialogueVoiceAttachment } from '../../types';
import type { Logger } from '../../utils/Logger';

import { parseAudiosheetDescriptor } from '../../schemas';
import { voiceCueSourcePath } from '../../utils/DialogueVoice';

export class DialogueVoiceController {
    #epoch = 0;
    private readonly assets: IAssetManager;
    private readonly audio: IAudioManager;
    private current: { advance: () => void; handle: VoicePlayback } | undefined;
    private readonly handles = new Set<VoicePlayback>();
    private readonly logger: Logger;
    private readonly pauseRevisions = new WeakMap<VoicePlayback, number>();

    constructor(assets: IAssetManager, audio: IAudioManager, logger: Logger) {
        this.assets = assets;
        this.audio = audio;
        this.logger = logger;
    }

    public advance(): void { this.current?.advance(); }

    public pause(): () => void {
        const paused = [...this.handles].filter(handle => handle.state !== 'paused').map(handle => {
            handle.pause();
            return { handle, revision: this.pauseRevisions.get(handle) };
        });
        return () => {
            for (const { handle, revision } of paused.splice(0)) {
                if (this.pauseRevisions.get(handle) === revision) handle.resume();
            }
        };
    }

    public reset(): void {
        const handles = [...this.handles];
        this.retire();
        this.current = undefined;
        for (const handle of handles) handle.stop();
    }

    public retire(): void { this.#epoch++; }

    public start(attachment: DialogueVoiceAttachment | undefined, signal: AbortSignal, characterVolume = 1, ownsPending: () => boolean = () => true, characterId?: string): undefined | VoicePlayback {
        const epoch = ++this.#epoch;
        const current = () => epoch === this.#epoch && ownsPending();
        const previous = this.current;
        this.current = undefined;
        previous?.advance();
        if (!current() || !attachment || signal.aborted) return undefined;
        const handles = [...this.handles];
        for (const handle of handles) handle.stop();
        if (!current() || signal.aborted) return undefined;
        const controller = new AbortController();
        let playback: undefined | VoicePlayback;
        let settled = false;
        let paused = false;
        let outcome: VoicePlayback['state'] = 'loading';
        let resolveFinished!: (result: VoicePlaybackResult) => void;
        const finished = new Promise<VoicePlaybackResult>(resolve => { resolveFinished = resolve; });
        const finish = (result: VoicePlaybackResult) => {
            if (settled) return;
            settled = true;
            outcome = result.reason;
            signal.removeEventListener('abort', onAdvance);
            this.handles.delete(handle);
            resolveFinished(result);
            if (result.reason === 'failed') this.logger.warn(`Dialogue voice failed: ${attachment.assetUrl}`, result.error);
        };
        const stop = () => {
            if (settled) return;
            finish({ reason: 'stopped' });
            controller.abort();
            playback?.stop();
        };
        const onAdvance = () => {
            if (settled) return;
            if (attachment.onAdvance !== 'continue' || playback?.state !== 'playing') stop();
        };
        const handle: VoicePlayback = {
            finished,
            pause: () => {
                if (!settled) { this.pauseRevisions.set(handle, (this.pauseRevisions.get(handle) ?? 0) + 1); paused = true; playback?.pause(); }
            },
            resume: () => {
                if (!settled) { this.pauseRevisions.set(handle, (this.pauseRevisions.get(handle) ?? 0) + 1); paused = false; playback?.resume(); }
            },
            get state() { return settled ? outcome : (paused ? 'paused' : playback?.state ?? 'loading'); },
            stop,
        };
        this.handles.add(handle);
        this.current = { advance: onAdvance, handle };
        signal.addEventListener('abort', onAdvance, { once: true });
        void this.resolve(attachment, controller.signal, current).then(resolved => {
            if (!current()) { stop(); return; }
            if (!resolved || settled) return;
            const options = { ...(characterId === undefined ? {} : { characterId }), signal: controller.signal, volume: (attachment.volume ?? 1) * characterVolume };
            playback = resolved.cue
                ? this.audio.playVoiceCue(resolved.url, resolved.cue, options)
                : this.audio.playVoiceLine(resolved.url, { ...options, source: { kind: 'url', url: attachment.assetUrl } });
            if (settled) { playback.stop(); return; }
            if (!current()) { stop(); return; }
            if (paused) playback.pause();
            return playback.finished.then(finish);
        }).catch((error: unknown) => { if (current()) finish({ error, reason: 'failed' }); else stop(); });
        return handle;
    }

    private async resolve(attachment: DialogueVoiceAttachment, signal: AbortSignal, current: () => boolean): Promise<{ cue?: string; url: string } | undefined> {
        if (!attachment.cue) {
            const url = await this.assets.resolve(attachment.assetUrl);
            return signal.aborted || !current() ? undefined : { url };
        }
        const descriptor = parseAudiosheetDescriptor(await this.assets.load<unknown>(attachment.assetUrl));
        if (signal.aborted || !current()) return undefined;
        if (!descriptor.success) throw new Error(`Invalid voice audiosheet '${attachment.assetUrl}': ${descriptor.error}`);
        const sourcePath = voiceCueSourcePath(attachment.assetUrl, descriptor.data.source);
        const url = await this.assets.resolve(sourcePath);
        if (signal.aborted || !current()) return undefined;
        await this.audio.loadAudiosheet(attachment.assetUrl, { ...descriptor.data, source: url }, { preload: false });
        return signal.aborted || !current() ? undefined : { cue: attachment.cue, url: attachment.assetUrl };
    }
}
