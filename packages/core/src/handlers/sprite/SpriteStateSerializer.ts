import type { IStateManager } from '../../interfaces/managers';
import type { SaveState } from '../../managers/SaveManager';
import type { SystemState } from '../../types';
import type { SpriteOperationLease } from './SpriteOperationSet';
import type { SpriteCommand, SpriteState } from './types';

type SpriteAlphaRestorer = (id: string, alpha: number, owns: () => boolean) => void;
type SpriteCommandExecutor = (command: SpriteCommand, owns?: () => boolean) => Promise<void>;
type SpriteFrameRestorer = (id: string, animation: string, frame: number, owns?: () => boolean) => Promise<void>;
type SpriteRestoreOwner = (id: string) => SpriteOperationLease;

export class SpriteStateSerializer {
    private readonly executeSpriteCommand: SpriteCommandExecutor;
    private readonly restoreAlpha: SpriteAlphaRestorer | undefined;
    private readonly restoreFailure: ((error: unknown) => void) | undefined;
    private readonly restoreFrame: SpriteFrameRestorer | undefined;
    private readonly restoreOwner: SpriteRestoreOwner | undefined;
    private restoreRevision = 0;
    private readonly state: IStateManager;

    constructor(state: IStateManager, executeSpriteCommand: SpriteCommandExecutor, restoreFrame?: SpriteFrameRestorer, restoreOwner?: SpriteRestoreOwner, restoreFailure?: (error: unknown) => void, restoreAlpha?: SpriteAlphaRestorer) {
        this.state = state;
        this.executeSpriteCommand = executeSpriteCommand;
        this.restoreFrame = restoreFrame;
        this.restoreOwner = restoreOwner;
        this.restoreFailure = restoreFailure;
        this.restoreAlpha = restoreAlpha;
    }

    public getSprite(id: string): SpriteState | undefined {
        const sprites = this.state.system.sprites;
        return Object.hasOwn(sprites, id) ? sprites[id] : undefined;
    }

    public readonly handleStateLoaded = (saveData: SaveState): void => {
        void this.restoreSystem(saveData.system).catch(error => this.restoreFailure?.(error));
    };

    public invalidateRestore(): void { this.restoreRevision++; }

    public removeSprite(id: string): void {
        delete this.state.system.sprites[id];
    }

    public async restoreSystem(system: SystemState, owns: () => boolean = () => true): Promise<void> {
        if (!owns()) return;
        const revision = ++this.restoreRevision;
        await Promise.all(Object.entries(system.sprites).map(([id, sprite]) => {
            if (!owns()) return Promise.resolve();
            const showing = this.executeSpriteCommand({
                action: 'show',
                anchorX: sprite.anchorX,
                anchorY: sprite.anchorY,
                assetUrl: sprite.assetUrl,
                fit: sprite.fit,
                flip: sprite.flip,
                heightRatio: sprite.heightRatio,
                id,
                pose: sprite.pose,
                scaleX: hasRatioSize(sprite) ? undefined : sprite.scaleX,
                scaleY: hasRatioSize(sprite) ? undefined : sprite.scaleY,
                transition: 'instant',
                type: 'sprite',
                widthRatio: sprite.widthRatio,
                x: sprite.xRatio === undefined ? sprite.x : undefined,
                xRatio: sprite.xRatio,
                y: sprite.yRatio === undefined ? sprite.y : undefined,
                yRatio: sprite.yRatio,
                zIndex: sprite.zIndex,
            }, owns);
            const lease = this.restoreOwner?.(id);
            return showing.then(async () => {
                const current = () => owns() && revision === this.restoreRevision && lease?.current() !== false;
                if (!current()) return;
                if (sprite.alpha !== undefined && Number.isFinite(sprite.alpha)) this.restoreAlpha?.(id, sprite.alpha, current);
                if (!current() || !sprite.animation) return;

                if (sprite.animationFrame !== undefined && this.restoreFrame) {
                    await this.restoreFrame(id, sprite.animation, sprite.animationFrame, owns);
                    return;
                }
                await this.executeSpriteCommand({
                    action: 'animate',
                    animation: sprite.animation,
                    id,
                    type: 'sprite',
                }, owns);
            }).finally(() => lease?.release());
        }));
    }

    public saveAnimation(id: string, animation: string): void {
        const sprite = this.getSprite(id);
        if (!sprite) {
            return;
        }

        sprite.animation = animation;
        sprite.animationFrame = undefined;
    }

    public saveAnimationFrame(id: string, animation: string, frame: number): void {
        const sprite = this.getSprite(id);
        if (sprite?.animation === animation) sprite.animationFrame = frame;
    }

    public saveMove(
        id: string,
        position: {
            clearRatioSize?: boolean;
            clearXRatio?: boolean;
            clearYRatio?: boolean;
        } & Pick<SpriteState, 'flip' | 'scaleX' | 'scaleY' | 'x' | 'xRatio' | 'y' | 'yRatio' | 'zIndex'>,
    ): void {
        const sprite = this.getSprite(id);
        if (!sprite) {
            return;
        }

        sprite.x = position.x;
        sprite.y = position.y;
        sprite.xRatio = position.xRatio ?? (position.clearXRatio ? undefined : sprite.xRatio);
        sprite.yRatio = position.yRatio ?? (position.clearYRatio ? undefined : sprite.yRatio);
        sprite.scaleX = position.scaleX ?? sprite.scaleX;
        sprite.scaleY = position.scaleY ?? sprite.scaleY;
        sprite.flip = position.flip ?? sprite.flip;
        sprite.zIndex = position.zIndex ?? sprite.zIndex;
        if (position.clearRatioSize) {
            sprite.widthRatio = undefined;
            sprite.heightRatio = undefined;
            sprite.fit = undefined;
        }
    }

    public savePose(id: string, command: Pick<SpriteCommand, 'assetUrl' | 'pose'>): void {
        const sprite = this.getSprite(id);
        if (!sprite) {
            return;
        }

        sprite.assetUrl = command.assetUrl;
        sprite.pose = command.pose;
        sprite.animation = undefined;
        sprite.animationFrame = undefined;
    }

    public saveShownSprite(id: string, spriteState: SpriteState): void {
        Object.defineProperty(this.state.system.sprites, id, { configurable: true, enumerable: true, value: spriteState, writable: true });
    }
}

function hasRatioSize(sprite: SpriteState): boolean {
    return sprite.widthRatio !== undefined || sprite.heightRatio !== undefined;
}

