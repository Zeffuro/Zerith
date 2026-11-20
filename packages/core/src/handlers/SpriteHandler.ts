import { Sprite, type Texture } from 'pixi.js';

import type { IAssetManager, IDisplayManager, IEventBus, ISpritesheetManager, IStateManager } from '../interfaces/managers';
import type { SaveState } from '../managers/SaveManager';
import type { ReducedMotionPreference } from '../runtime/reducedMotion';
import type { CommandHandler, ExecutionContext, SystemState } from '../types';
import type { GameManifest } from '../types/GameManifest';
import type { Logger } from '../utils/Logger';
import type { SpriteCommand } from './sprite/types';

import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { presentationExecutionSignal } from '../runtime/presentationExecution';
import { registerPresentationRestorer, skipRestoredPresentationNotification } from '../runtime/presentationRestore';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';
import { loadTextureAsset } from '../runtime/textureAssets';
import { emitVisualDescription } from '../runtime/visualDescription';
import { SpriteAnimator } from './sprite/SpriteAnimator';
import { resolveSpritePlacement } from './sprite/SpriteLayout';
import { animateSpriteFrames, SpriteOperationSet } from './sprite/SpriteOperationSet';
import { SpriteStateSerializer } from './sprite/SpriteStateSerializer';
import { SpriteTextureResolver } from './sprite/SpriteTextureResolver';

export type { SpriteCommand, SpriteState } from './sprite/types';

export class SpriteHandler implements CommandHandler<SpriteCommand> {
    public autoNext = true;
    public type = 'sprite' as const;
    private readonly animator: SpriteAnimator;
    private readonly assets: IAssetManager;
    private destroyed = false;
    private readonly display: IDisplayManager;
    private readonly events: IEventBus;
    private readonly logger: Logger;
    private readonly motion?: ReducedMotionPreference;
    private readonly operations = new SpriteOperationSet();
    private readonly serializer: SpriteStateSerializer;
    private sprites: Map<string, Sprite> = new Map();
    private readonly textureResolver: SpriteTextureResolver;

    constructor(
        assets: IAssetManager,
        display: IDisplayManager,
        events: IEventBus,
        logger: Logger,
        spritesheets: ISpritesheetManager,
        state: IStateManager,
        getManifest: () => GameManifest,
        motion?: ReducedMotionPreference,
    ) {
        this.assets = assets;
        this.display = display;
        this.events = events;
        this.logger = logger;
        this.motion = motion;
        this.animator = new SpriteAnimator(motion);
        this.textureResolver = new SpriteTextureResolver(assets, spritesheets, logger, getManifest);
        this.serializer = new SpriteStateSerializer(state, async (command, owns) => {
            await this.execute(command, undefined, owns);
        }, (id, animation, frame, owns) => this.restoreAnimationFrame(id, animation, frame, owns), id => this.operations.captureCurrent(id), error => this.logger.error('Failed to restore sprites.', error), (id, alpha, owns) => {
            if (!owns()) return;
            const saved = this.serializer.getSprite(id), sprite = this.sprites.get(id);
            if (!sprite || !saved || !owns()) return;
            sprite.alpha = alpha;
            if (owns() && this.sprites.get(id) === sprite && this.serializer.getSprite(id) === saved) saved.alpha = alpha;
        });
        this.events.on('state:loaded', this.handleStateLoaded);
        const restore = this.restoreSystem.bind(this);
        const fields = [captureRestoreFields(this, ['animator', 'assets', 'destroyed', 'display', 'events', 'logger', 'motion', 'serializer', 'sprites', 'operations', 'textureResolver']),
            captureRestoreFields(this.animator, ['motion']),
            captureRestoreFields(this.serializer, ['state', 'executeSpriteCommand', 'restoreFrame', 'restoreOwner', 'restoreFailure', 'restoreAlpha']),
            captureRestoreFields(this.textureResolver, ['assets', 'getManifest', 'logger', 'spritesheets'])];
        const bindings = () => fields.every(current => current());
        if (new.target === SpriteHandler) registerPresentationRestorer(this, { current: bindings, restore: (system, owns) => restore(system, owns) }, [this.animator, this.operations, this.serializer, this.textureResolver]);
        const execute = this.execute, operations = this.operations;
        if (new.target === SpriteHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const scope = nativeSpriteRetirement.call(operations);
            return { current: () => Object.getOwnPropertyDescriptor(this, 'execute')?.value === execute
                && Object.getOwnPropertyDescriptor(this, 'operations')?.value === operations && Object.getOwnPropertyDescriptor(this, 'destroyed')?.value === false && scope.current(), retire: scope.retire };
        } });
    }

    public destroy() {
        this.destroyed = true;
        this.events.off('state:loaded', this.handleStateLoaded);
        this.reset();
    }

    execute = async (command: SpriteCommand, context?: ExecutionContext, owns: () => boolean = () => true) => {
        const executionSignal = presentationExecutionSignal(context);
        if (!owns() || this.destroyed || executionSignal?.aborted) return;
        await this.operations.run(command.id, async (operationSignal, active) => {
            const signal = executionSignal ? AbortSignal.any([operationSignal, executionSignal]) : operationSignal;
            const operationCurrent = () => !signal.aborted && active();
            const current = () => operationCurrent() && owns();
            if (!current()) return;
            switch (command.action) {
            case 'animate': {
                await this.animate(command, signal, current, operationCurrent);
                break;
            }
            case 'hide': {
                await this.hide(command, signal, current);
                break;
            }
            case 'move': {
                await this.move(command, signal, current);
                break;
            }
            case 'pose': {
                await this.changePose(command, current);
                break;
            }
            case 'show': {
                await this.show(command, signal, current);
                break;
            }
            }
        });
    };

    public hasPendingFiniteEffects(): boolean { return this.operations.isPending || this.animator.hasPendingFiniteEffects(); }

    reset = () => {
        this.operations.clear();
        this.serializer.invalidateRestore();
        this.animator.stopAllAnimations();

        for (const sprite of this.sprites.values()) {
            sprite.removeFromParent();
            sprite.destroy();
        }
        this.sprites.clear();
    };

    public async restoreAnimationFrame(id: string, animation: string, frame: number, owns: () => boolean = () => true): Promise<void> {
        if (!owns() || this.destroyed) return;
        await this.operations.run(id, async (_signal, active) => {
            const current = () => owns() && active();
            const sprite = this.sprites.get(id);
            const resolved = await this.textureResolver.resolveAnimation(id, animation);
            if (!current() || !sprite || this.sprites.get(id) !== sprite || !resolved || !Number.isSafeInteger(frame) || frame < 0 || frame >= resolved.textures.length) return;
            this.animator.stopAnimation(id);
            sprite.texture = resolved.textures[frame];
            this.serializer.saveAnimation(id, animation);
            this.serializer.saveAnimationFrame(id, animation, frame);
        });
    }

    public async restoreSystem(system: SystemState, owns: () => boolean = () => true): Promise<void> {
        if (this.destroyed) throw new Error('Sprite handler is destroyed.');
        if (owns()) await this.serializer.restoreSystem(system, owns);
    }

    private async animate(command: SpriteCommand, signal: AbortSignal, current: () => boolean, operationCurrent: () => boolean) {
        if (!command.animation) {
            this.logger.warn(`Sprite 'animate' requires an animation name (id: '${command.id}')`);
            return;
        }

        const sprite = this.sprites.get(command.id);
        if (!sprite) {
            this.logger.warn(`Sprite '${command.id}' not found for 'animate'`);
            return;
        }

        const resolvedAnimation = await this.textureResolver.resolveAnimation(command.id, command.animation);
        const ownsSprite = () => !sprite.destroyed && this.sprites.get(command.id) === sprite;
        const canStart = () => current() && ownsSprite();
        if (!canStart() || !resolvedAnimation?.textures.length) {
            return;
        }

        const cancel = () => this.animator.stopAnimation(command.id);
        signal.addEventListener('abort', cancel, { once: true });
        this.serializer.saveAnimation(command.id, command.animation);
        try { await this.animator.runAnimation({
            canStart,
            completed: () => {
                if (current() && this.sprites.get(command.id) === sprite) this.serializer.saveAnimationFrame(command.id, command.animation!, resolvedAnimation.textures.length - 1);
            },
            // Once its first frame is admitted, a loop outlives the restore suspension.
            current: resolvedAnimation.loop ? () => operationCurrent() && ownsSprite() : canStart,
            id: command.id,
            loop: resolvedAnimation.loop,
            speed: resolvedAnimation.speed,
            sprite,
            textures: resolvedAnimation.textures,
            wait: Boolean(command.wait && !resolvedAnimation.loop),
        }); } finally { signal.removeEventListener('abort', cancel); }
        if (this.sprites.get(command.id) === sprite) emitVisualDescription(this.events, command.altText, current);
    }

    private async changePose(command: SpriteCommand, current: () => boolean) {
        this.animator.stopAnimation(command.id);

        const texture = await this.textureResolver.resolveTexture(command);
        if (!current()) return;
        if (!texture) {
            this.logger.warn(`Sprite 'pose' could not resolve texture (id: '${command.id}')`);
            return;
        }

        const sprite = this.sprites.get(command.id);
        if (!sprite) { this.logger.warn(`Sprite '${command.id}' not found for 'pose'`); return; }

        sprite.texture = texture;

        if (command.flip !== undefined) {
            sprite.scale.x = command.flip ? -Math.abs(sprite.scale.x) : Math.abs(sprite.scale.x);
        }

        this.serializer.savePose(command.id, command);
        emitVisualDescription(this.events, command.altText, current);
    }

    private fadeIn(sprite: Sprite, duration: number, signal: AbortSignal, current: () => boolean): Promise<void> {
        sprite.alpha = this.motion?.enabled ? 1 : 0;
        return animateSpriteFrames(duration, progress => { sprite.alpha = progress; }, signal, current, this.motion);
    }

    private fadeOut(sprite: Sprite, duration: number, signal: AbortSignal, current: () => boolean): Promise<void> {
        return animateSpriteFrames(duration, progress => { sprite.alpha = 1 - progress; }, signal, current, this.motion);
    }

    private readonly handleStateLoaded = (save: SaveState): void => {
        if (!skipRestoredPresentationNotification(this, save)) this.serializer.handleStateLoaded(save);
    };

    private async hide(command: SpriteCommand, signal: AbortSignal, current: () => boolean) {
        this.animator.stopAnimation(command.id);

        const sprite = this.sprites.get(command.id);
        if (!sprite) return;

        if (command.transition === 'fade') await this.fadeOut(sprite, command.duration ?? 300, signal, current);
        if (!current() || this.sprites.get(command.id) !== sprite) return;

        sprite.removeFromParent();
        sprite.destroy();
        this.sprites.delete(command.id);

        this.serializer.removeSprite(command.id);
        emitVisualDescription(this.events, command.altText, current);
    }

    private async move(command: SpriteCommand, signal: AbortSignal, current: () => boolean) {
        const sprite = this.sprites.get(command.id);
        if (!sprite) { this.logger.warn(`Sprite '${command.id}' not found for 'move'`); return; }

        if (command.scaleX !== undefined || command.scaleY !== undefined) {
            sprite.scale.set(command.scaleX ?? sprite.scale.x, command.scaleY ?? sprite.scale.y);
        }
        if (command.zIndex !== undefined) sprite.zIndex = command.zIndex;

        const targetX = resolveMoveAxisPosition(command.x, command.xRatio, this.display.width, sprite.x);
        const targetY = resolveMoveAxisPosition(command.y, command.yRatio, this.display.height, sprite.y);
        const duration = command.duration ?? 300;

        if (duration <= 0 || command.transition === 'instant' || this.motion?.enabled) {
            sprite.position.set(targetX, targetY);
            if (command.flip !== undefined) {
                sprite.scale.x = command.flip ? -Math.abs(sprite.scale.x) : Math.abs(sprite.scale.x);
            }
            this.saveMove(sprite, command, current);
            return;
        }

        const startX = sprite.x, startY = sprite.y;
        await animateSpriteFrames(duration, progress => {
                sprite.position.set(
                    startX + (targetX - startX) * progress,
                    startY + (targetY - startY) * progress
                );
                if (progress === 1 && command.flip !== undefined) {
                        sprite.scale.x = command.flip ? -Math.abs(sprite.scale.x) : Math.abs(sprite.scale.x);
                    }
        }, signal, current, this.motion);

        if (current() && this.sprites.get(command.id) === sprite) this.saveMove(sprite, command, current);
    }

    private saveMove(sprite: Sprite, command: SpriteCommand, current: () => boolean): void {
        this.serializer.saveMove(command.id, {
            clearRatioSize: command.scaleX !== undefined || command.scaleY !== undefined,
            clearXRatio: command.x !== undefined,
            clearYRatio: command.y !== undefined,
            flip: sprite.scale.x < 0,
            scaleX: sprite.scale.x,
            scaleY: sprite.scale.y,
            x: sprite.x,
            xRatio: command.xRatio,
            y: sprite.y,
            yRatio: command.yRatio,
            zIndex: sprite.zIndex,
        });
        emitVisualDescription(this.events, command.altText, current);
    }

    private async show(command: SpriteCommand, signal: AbortSignal, current: () => boolean) {
        this.animator.stopAnimation(command.id);
        const texture = await this.textureResolver.resolveTexture(command);
        if (!current()) return;
        if (!texture) {
            if (command.assetUrl) {
                const fallback = await loadTextureAsset<Texture>(this.assets, command.assetUrl);
                if (current()) return this.showWithTexture(command, fallback, signal, current);
                return;
            }
            this.logger.warn(`Sprite 'show' could not resolve texture (id: '${command.id}')`);
            return;
        }
        await this.showWithTexture(command, texture, signal, current);
    }

    private async showWithTexture(command: SpriteCommand, texture: Texture, signal: AbortSignal, current: () => boolean) {
        if (!current()) return;
        let sprite = this.sprites.get(command.id);
        if (sprite) {
            sprite.texture = texture;
        } else {
            sprite = new Sprite(texture);
            sprite.label = `zerith-sprite:${command.id}`;
            this.sprites.set(command.id, sprite);
            const layer = this.display.getLayer('sprites');
            layer.sortableChildren = true;
            layer.addChild(sprite);
        }

        if (!current()) return;
        const charData = this.textureResolver.findCharacter(command.id);
        if (!current()) return;
        const defaults = charData?.displayDefaults;
        const placement = resolveSpritePlacement({
            command,
            defaults,
            displayHeight: this.display.height,
            displayWidth: this.display.width,
            textureHeight: texture.height,
            textureWidth: texture.width,
        });

        sprite.anchor.set(
            placement.anchorX,
            placement.anchorY
        );
        sprite.position.set(placement.x, placement.y);
        if (command.zIndex !== undefined) sprite.zIndex = command.zIndex;

        const sX = placement.scaleX;
        const sY = placement.scaleY;
        if (sX !== undefined || sY !== undefined) {
            sprite.scale.set(sX ?? sprite.scale.x, sY ?? sprite.scale.y);
        }

        if (placement.flip) {
            sprite.scale.x = -Math.abs(sprite.scale.x);
        }
        const hasScaleOverride = command.scaleX !== undefined
            || command.scaleY !== undefined
            || defaults?.scaleX !== undefined
            || defaults?.scaleY !== undefined;
        const widthRatio = hasScaleOverride ? undefined : command.widthRatio ?? defaults?.widthRatio;
        const heightRatio = hasScaleOverride ? undefined : command.heightRatio ?? defaults?.heightRatio;
        const fit = widthRatio !== undefined || heightRatio !== undefined
            ? command.fit ?? defaults?.fit
            : undefined;

        if (command.transition === 'fade') {
            await this.fadeIn(sprite, command.duration ?? 300, signal, current);
        } else {
            sprite.alpha = 1;
        }

        if (!current() || this.sprites.get(command.id) !== sprite) return;
        this.serializer.saveShownSprite(command.id, {
            anchorX: sprite.anchor.x,
            anchorY: sprite.anchor.y,
            assetUrl: command.assetUrl,
            fit,
            flip: placement.flip,
            heightRatio,
            pose: command.pose,
            scaleX: sprite.scale.x,
            scaleY: sprite.scale.y,
            widthRatio,
            x: sprite.x,
            xRatio: command.xRatio ?? defaults?.xRatio,
            y: sprite.y,
            yRatio: command.yRatio ?? defaults?.yRatio,
            zIndex: sprite.zIndex,
        });
        emitVisualDescription(this.events, command.altText, current);
    }
}

const nativeSpriteRetirement = Reflect.get(SpriteOperationSet.prototype, 'captureRetirement');

function resolveMoveAxisPosition(
    absoluteValue: number | undefined,
    ratioValue: number | undefined,
    displaySize: number,
    fallback: number,
): number {
    if (absoluteValue !== undefined) return absoluteValue;
    if (ratioValue !== undefined) return displaySize * ratioValue;
    return fallback;
}
