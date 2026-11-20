import { Sprite, Texture } from 'pixi.js';

import type { IAssetManager, IDisplayManager, IEventBus, IStateManager } from '../interfaces/managers';
import type { SaveState } from '../managers/SaveManager';
import type { BaseCommand, CommandHandler, ExecutionContext, SystemState } from '../types';

import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { presentationExecutionSignal } from '../runtime/presentationExecution';
import { registerPresentationRestorer, skipRestoredPresentationNotification } from '../runtime/presentationRestore';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';
import { loadTextureAsset } from '../runtime/textureAssets';
import { emitVisualDescription } from '../runtime/visualDescription';
import { Logger } from '../utils/Logger';

export interface BackgroundCommand extends BaseCommand {
    altText?: string;
    assetUrl: string;
    type: 'background';
}

export class BackgroundHandler implements CommandHandler<BackgroundCommand> {
    public autoNext = true;
    public type = 'background' as const;
    private readonly assets: IAssetManager;
    private destroyed = false;
    private readonly display: IDisplayManager;
    private readonly events: IEventBus;
    private loadSequence = 0;
    private readonly logger = new Logger('[BackgroundHandler]');
    private sprite: Sprite | undefined;
    private readonly state: IStateManager;

    constructor(
        assets: IAssetManager,
        display: IDisplayManager,
        state: IStateManager,
        events: IEventBus,
    ) {
        this.assets = assets;
        this.display = display;
        this.state = state;
        this.events = events;
        this.events.on('state:loaded', this.handleStateLoaded);
        const restore = this.restoreSystem.bind(this);
        const bindings = captureRestoreFields(this, ['assets', 'destroyed', 'display', 'state', 'events']);
        if (new.target === BackgroundHandler) registerPresentationRestorer(this, { current: bindings, restore: (system, owns) => restore(system, owns) });
        const execute = this.execute;
        if (new.target === BackgroundHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const fields = captureRestoreFields(this, ['destroyed', 'loadSequence', 'assets', 'display', 'state', 'sprite']);
            if (!Number.isSafeInteger(this.loadSequence) || this.loadSequence >= Number.MAX_SAFE_INTEGER) throw new Error('Background lifetime is invalid.');
            return { current: () => fields() && Object.getOwnPropertyDescriptor(this, 'execute')?.value === execute && !this.destroyed,
                retire: () => { this.loadSequence++; } };
        } });
    }

    public destroy() {
        this.destroyed = true;
        this.events.off('state:loaded', this.handleStateLoaded);
        this.reset();
    }

    execute = async (command: BackgroundCommand, context?: ExecutionContext, owns: () => boolean = () => true) => {
        const signal = presentationExecutionSignal(context);
        if (!owns() || this.destroyed || signal?.aborted) return;
        const sequence = ++this.loadSequence;
        const current = () => !signal?.aborted && owns() && this.isCurrent(sequence);
        const { assetUrl } = command;
        let texture: Texture | undefined;
        try {
            texture = await loadTextureAsset<Texture>(this.assets, assetUrl);
        } catch (error) {
            if (!current()) return;
            throw error;
        }
        if (!current()) return;
        if (!texture) {
            throw new Error(`Failed to load background texture: ${assetUrl}`);
        }

        if (this.sprite) {
            this.sprite.texture = texture;
            this.sprite.width = this.display.width;
            this.sprite.height = this.display.height;
        } else {
            this.sprite = new Sprite(texture);
            this.sprite.width = this.display.width;
            this.sprite.height = this.display.height;
            this.display.getLayer('background').addChild(this.sprite);
        }

        if (!current()) return;
        this.state.system.background = assetUrl;
        emitVisualDescription(this.events, command.altText, current);
    };

    public reset(): void {
        this.loadSequence += 1;
        this.sprite?.removeFromParent();
        this.sprite?.destroy();
        this.sprite = undefined;
    }

    public async restoreSystem(system: SystemState, owns: () => boolean = () => true): Promise<void> {
        if (!owns()) return;
        this.reset();
        if (owns() && system.background) await this.execute({ assetUrl: system.background, type: 'background' }, undefined, owns);
    }

    private readonly handleStateLoaded = (saveData: SaveState) => {
        if (skipRestoredPresentationNotification(this, saveData)) return;
        this.reset();
        if (!saveData.system.background) return;
        const loading = this.execute({ assetUrl: saveData.system.background, type: 'background' });
        const sequence = this.loadSequence;
        void loading.catch(error => {
            if (this.isCurrent(sequence)) this.logger.error('Failed to restore background.', error);
        });
    };

    private isCurrent(sequence: number): boolean {
        return !this.destroyed && sequence === this.loadSequence;
    }
}
