import type { IAssetManager, IAudioManager } from '../interfaces/managers';
import type { BaseCommand, CommandHandler, ExecutionContext } from '../types';
import type { Logger } from '../utils/Logger';

import { registerStoryAudioHandler } from '../managers/audio/StoryAudioCheckpoint';
import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { presentationExecutionSignal, waitForPresentationTask } from '../runtime/presentationExecution';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';
import { parseAudiosheetDescriptor } from '../schemas';

export interface SfxCommand extends BaseCommand {
    assetUrl: string;
    type: 'sfx';
    volume?: number;
}

type CueReference = {
    cueName: string;
    sheetUrl: string;
};

export class SfxHandler implements CommandHandler<SfxCommand> {
    public autoNext = true;
    public type = 'sfx' as const;
    private readonly assets: IAssetManager;
    private readonly audio: IAudioManager;
    private destroyed = false;
    private epoch = 0;
    private lifetime = new AbortController();
    private readonly logger: Logger;
    private readonly pending = new Set<object>();
    private snapshotRevision = 0;

    constructor(
        assets: IAssetManager,
        audio: IAudioManager,
        logger: Logger,
    ) {
        this.assets = assets;
        this.audio = audio;
        this.logger = logger;
        const execute = this.execute;
        if (new.target === SfxHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const fields = captureRestoreFields(this, ["epoch", "snapshotRevision", "lifetime", "pending", "destroyed", "assets", "audio"]);
            const current = () => fields() && !this.destroyed && Object.getPrototypeOf(this) === SfxHandler.prototype
                && Object.getOwnPropertyDescriptor(this, 'execute')?.value === execute
                && nativeSfxDescriptors.every(([key, descriptor]) => !Object.hasOwn(this, key) && Object.getOwnPropertyDescriptor(SfxHandler.prototype, key)?.value === descriptor.value);
            if (!current()) throw new Error('Sfx presentation ownership changed.');
            return { current, retire: () => { this.epoch++; } };
        } });
        registerStoryAudioHandler(this, audio, 'sfx', {
            current: () => !this.destroyed && Object.getPrototypeOf(this) === SfxHandler.prototype
                && Object.getOwnPropertyDescriptor(this, 'execute')?.value === execute
                && nativeSfxDescriptors.every(([key, descriptor]) => !Object.hasOwn(this, key) && Object.getOwnPropertyDescriptor(SfxHandler.prototype, key)?.value === descriptor.value),
            notify: (_save, emit) => emit(),
            ready: () => this.pending.size === 0,
            reset: () => nativeSfxReset.call(this),
            revision: () => this.snapshotRevision,
            signal: () => this.lifetime.signal,
        });
    }

    public destroy(): void { this.destroyed = true; this.reset(); }

    execute = async (command: SfxCommand, context?: ExecutionContext) => {
        const cueSignal = presentationExecutionSignal(context);
        if (this.destroyed || cueSignal?.aborted) return;
        this.snapshotRevision++;
        const epoch = this.epoch;
        const signal = cueSignal ? AbortSignal.any([this.lifetime.signal, cueSignal]) : this.lifetime.signal;
        const current = () => !this.destroyed && !signal.aborted && epoch === this.epoch;
        const url = command.assetUrl;
        const volume = command.volume ?? 0.8;
        if (!url) return;

        const cueReference = this.parseCueReference(url);

        const play = async () => {
            if (cueReference) {
                await this.playCue(cueReference, volume, signal, current);
                if (!current()) return;
                this.logger.info(`Played SFX cue: ${url}`);
                return;
            }

            const resolvedUrl = await this.assets.resolve(url);
            if (!current()) return;
            await this.audio.playSfx(resolvedUrl, volume, { signal, source: { kind: 'url', url } });
            if (!current()) return;
            this.logger.info(`Played SFX: ${url}`);
        };
        const pending = {}; this.pending.add(pending);
        try {
            await waitForPresentationTask(play(), cueSignal);
        } catch (error) {
            if (current()) this.logger.error(`Failed to load/play SFX: ${url}`, error);
        } finally { this.pending.delete(pending); }
    };

    public reset(): void {
        this.snapshotRevision++; this.pending.clear(); this.epoch++;
        const previous = this.lifetime;
        this.lifetime = new AbortController();
        if (this.destroyed) this.lifetime.abort();
        previous.abort();
    }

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

    private async playCue(cueReference: CueReference, commandVolume: number, signal: AbortSignal, current: () => boolean): Promise<void> {
        const descriptorData = await this.assets.load<unknown>(cueReference.sheetUrl);
        if (!current()) return;
        const parsedDescriptor = parseAudiosheetDescriptor(descriptorData);

        if (!parsedDescriptor.success) {
            throw new Error(`Invalid audiosheet descriptor '${cueReference.sheetUrl}': ${parsedDescriptor.error}`);
        }

        const sourceAssetUrl = resolveSheetSource(cueReference.sheetUrl, parsedDescriptor.data.source);
        const source = await this.assets.resolve(sourceAssetUrl);
        if (!current()) return;

        await this.audio.loadAudiosheet(cueReference.sheetUrl, {
            ...parsedDescriptor.data,
            source,
        }, { signal });
        if (!current()) return;
        await this.audio.playCue(cueReference.sheetUrl, cueReference.cueName, { signal, source: { cue: cueReference.cueName, kind: 'cue', sheet: cueReference.sheetUrl, source: sourceAssetUrl }, volume: commandVolume });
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
const nativeSfxReset = SfxHandler.prototype.reset;

const nativeSfxDescriptors = Object.entries(Object.getOwnPropertyDescriptors(SfxHandler.prototype));
