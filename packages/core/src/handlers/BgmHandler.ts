import type { IAssetManager, IAudioManager, IEventBus, IStateManager } from '../interfaces/managers';
import type { SaveState } from '../managers/SaveManager';
import type { BaseCommand, CommandHandler } from '../types';
import type { Logger } from '../utils/Logger';

import { registerStoryAudioHandler } from '../managers/audio/StoryAudioCheckpoint';
import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';
import { parseAudiosheetDescriptor } from '../schemas';

export interface BgmCommand extends BaseCommand {
    action: 'pause' | 'play' | 'resume' | 'stop';
    assetUrl?: string;
    loop?: boolean;
    type: 'bgm';
    volume?: number;
}

type BgmRequest = { controller: AbortController; resolved?: string; url: string };

type CueReference = {
    cueName: string;
    sheetUrl: string;
};


export class BgmHandler implements CommandHandler<BgmCommand> {
    public autoNext = true;
    public type = 'bgm' as const;
    private readonly assets: IAssetManager;
    private readonly audio: IAudioManager;
    private controlRevision = 0;
    private destroyed = false;
    private epoch = 0;
    private readonly events: IEventBus;
    private isPaused = false;
    private readonly logger: Logger;
    private readonly notifications = new WeakSet<object>();
    private pending: BgmRequest | undefined;
    private readonly requests = new Set<BgmRequest>();
    private snapshotRevision = 0;
    private readonly state: IStateManager;

    constructor(
        assets: IAssetManager,
        audio: IAudioManager,
        logger: Logger,
        state: IStateManager,
        events: IEventBus,
    ) {
        this.assets = assets;
        this.audio = audio;
        this.logger = logger;
        this.state = state;
        this.events = events;
        this.events.on('state:loaded', this.handleStateLoaded);
        const execute = this.execute;
        if (new.target === BgmHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const fields = captureRestoreFields(this, ["epoch", "snapshotRevision", "controlRevision", "pending", "requests", "destroyed", "assets", "audio", "state", "events"]);
            const current = () => fields() && !this.destroyed && Object.getPrototypeOf(this) === BgmHandler.prototype
                && Object.getOwnPropertyDescriptor(this, 'execute')?.value === execute
                && nativeBgmDescriptors.every(([key, descriptor]) => !Object.hasOwn(this, key) && Object.getOwnPropertyDescriptor(BgmHandler.prototype, key)?.value === descriptor.value);
            if (!current()) throw new Error('Bgm presentation ownership changed.');
            return { current, retire: () => { this.epoch++; } };
        } });
        registerStoryAudioHandler(this, audio, 'bgm', {
            current: () => !this.destroyed && Object.getPrototypeOf(this) === BgmHandler.prototype
                && Object.getOwnPropertyDescriptor(this, 'execute')?.value === execute
                && nativeBgmDescriptors.every(([key, descriptor]) => !Object.hasOwn(this, key) && Object.getOwnPropertyDescriptor(BgmHandler.prototype, key)?.value === descriptor.value),
            notify: (save, emit) => {
                const nested = this.notifications.has(save);
                this.notifications.add(save);
                try { emit(); } finally { if (!nested) this.notifications.delete(save); }
            },
            ready: () => !this.pending,
            reset: () => nativeBgmReset.call(this),
            revision: () => this.snapshotRevision,
            signal: (entry, resolved) => {
                const url = entry.source.kind === 'url' ? entry.source.url : `${entry.source.sheet}:${entry.source.cue}`;
                const request: BgmRequest = { controller: new AbortController(), resolved, url };
                this.requests.add(request); this.isPaused = entry.paused; this.state.system.bgm = url;
                return request.controller.signal;
            },
        });
    }

    public destroy() {
        this.destroyed = true;
        this.events.off('state:loaded', this.handleStateLoaded);
        this.reset();
    }

    execute = async (command: BgmCommand) => {
        if (this.destroyed) return;
        const intent = ++this.snapshotRevision;
        if (command.action === 'stop') {
            this.reset();
            if (this.snapshotRevision !== intent + 1) return;
            this.audio.stopBgm();
            this.state.system.bgm = undefined;
            this.logger.info('BGM stopped.');
            return;
        }
        if (command.action === 'pause' || command.action === 'resume') {
            this.controlRevision++;
            const request = this.pending;
            if (request && !this.playing(request)) {
                this.requests.delete(request); this.pending = undefined; this.epoch++; request.controller.abort();
            }
            if (this.snapshotRevision !== intent) return;
            if (command.action === 'pause') {
                this.audio.pauseBgm();
                if (this.audio.currentBgmUrl) { this.isPaused = true; this.logger.info('BGM paused.'); }
            } else if (!this.audio.currentBgmUrl) {
                this.audio.resumeBgm();
                this.logger.warn('Tried to resume BGM, but no track is active.');
            } else if (this.isPaused) {
                this.audio.resumeBgm(); this.isPaused = false;
                this.logger.info(`BGM resumed: ${this.audio.currentBgmUrl}`);
            } else { this.audio.resumeBgm(); this.logger.warn('BGM is not paused, nothing to resume.'); }
            return;
        }
        if (command.action !== 'play' || !command.assetUrl) return;
        const previousRequests = [...this.requests];
        for (const previous of previousRequests) {
            if (!this.playing(previous)) { this.requests.delete(previous); previous.controller.abort(); }
            else if (this.pending === previous) this.state.system.bgm = previous.url;
        }
        if (this.snapshotRevision !== intent) return;
        const epoch = ++this.epoch;
        const controlRevision = this.controlRevision;
        const request: BgmRequest = { controller: new AbortController(), url: command.assetUrl };
        this.requests.add(request); this.pending = request;
        const current = () => !this.destroyed && !request.controller.signal.aborted && epoch === this.epoch;
        const loop = command.loop, volume = command.volume ?? 0.5;
        try {
            const cue = this.parseCueReference(request.url);
            if (cue) await this.playCue(cue, { loop, volume }, request, current);
            else {
                request.resolved = await this.assets.resolve(request.url);
                if (!current()) return;
                await this.audio.playBgm(request.resolved, loop ?? true, volume, { signal: request.controller.signal, source: { kind: 'url', url: request.url } });
            }
            if (!current()) return;
            if (this.audio.isBgmPlaybackCurrent?.(request.controller.signal) === false) {
                request.controller.abort(); this.requests.delete(request); return;
            }
            if (this.controlRevision === controlRevision) this.isPaused = false;
            const cleanupRequests = [...this.requests];
            for (const previous of cleanupRequests) if (previous !== request) { this.requests.delete(previous); previous.controller.abort(); }
            if (!current()) return;
            this.state.system.bgm = request.url;
            this.logger.info(`Playing BGM: ${request.url}`);
        } catch (error) {
            request.controller.abort(); this.requests.delete(request);
            if (!this.destroyed && epoch === this.epoch) this.logger.error(`Failed to load/play BGM: ${request.url}`, error);
        } finally { if (this.pending === request) this.pending = undefined; }
    };

    public reset(): void {
        this.snapshotRevision++; this.epoch++; this.controlRevision++;
        const requests = [...this.requests];
        this.requests.clear(); this.pending = undefined; this.isPaused = false;
        for (const request of requests) request.controller.abort();
    }

    private readonly handleStateLoaded = (...arguments_: unknown[]) => {
        const saveData = arguments_[0] as SaveState;
        if (saveData && this.notifications.has(saveData)) return;
        if (!saveData.system.bgm) return;
        void this.execute({ action: 'play', assetUrl: saveData.system.bgm, type: 'bgm' });
    };

    private parseCueReference(assetUrl: string): CueReference | undefined {
        if (!assetUrl.includes(':') || isHttpUrl(assetUrl)) {
            return undefined;
        }

        const separatorIndex = assetUrl.lastIndexOf(':');
        if (separatorIndex <= 0 || separatorIndex >= assetUrl.length - 1) {
            return undefined;
        }

        const sheetUrl = assetUrl.slice(0, separatorIndex);
        const cueName = assetUrl.slice(separatorIndex + 1);

        if (sheetUrl.length === 0 || cueName.length === 0) {
            return undefined;
        }

        return { cueName, sheetUrl };
    }

    private async playCue(cueReference: CueReference, command: Pick<BgmCommand, 'loop' | 'volume'>, request: BgmRequest, current: () => boolean): Promise<void> {
        const descriptorData = await this.assets.load<unknown>(cueReference.sheetUrl);
        if (!current()) return;
        const parsedDescriptor = parseAudiosheetDescriptor(descriptorData);

        if (!parsedDescriptor.success) {
            throw new Error(`Invalid audiosheet descriptor '${cueReference.sheetUrl}': ${parsedDescriptor.error}`);
        }

        const sourceAssetUrl = resolveSheetSource(cueReference.sheetUrl, parsedDescriptor.data.source);
        const source = await this.assets.resolve(sourceAssetUrl);
        request.resolved = source;
        if (!current()) return;

        await this.audio.loadAudiosheet(cueReference.sheetUrl, {
            ...parsedDescriptor.data,
            source,
        }, { signal: request.controller.signal });
        if (!current()) return;
        await this.audio.playCue(cueReference.sheetUrl, cueReference.cueName, {
            channel: 'bgm',
            loop: command.loop,
            signal: request.controller.signal,
            source: { cue: cueReference.cueName, kind: 'cue', sheet: cueReference.sheetUrl, source: sourceAssetUrl },
            volume: command.volume ?? 0.5,
        });
    }

    private playing(request: BgmRequest): boolean {
        return this.audio.isBgmPlaybackActive?.(request.controller.signal) ?? (!!request.resolved && request.resolved === this.audio.currentBgmUrl);
    }
}

function isHttpUrl(assetUrl: string): boolean {
    return /^[a-z][a-z+.-]*:\/\//i.test(assetUrl);
}

function resolveSheetSource(sheetUrl: string, source: string): string {
    if (source.startsWith('/') || isHttpUrl(source)) {
        return source;
    }

    const directory = sheetUrl.slice(0, Math.max(0, sheetUrl.lastIndexOf('/') + 1));
    return `${directory}${source}`;
}



// eslint-disable-next-line @typescript-eslint/unbound-method
const nativeBgmReset = BgmHandler.prototype.reset;

const nativeBgmDescriptors = Object.entries(Object.getOwnPropertyDescriptors(BgmHandler.prototype));
