import type { Container } from 'pixi.js';

import type { IAnimationManager, IDisplayManager } from '../interfaces/managers';
import type { ReducedMotionPreference } from '../runtime/reducedMotion';
import type { BaseCommand, CommandHandler, ExecutionContext } from '../types';

import { presentationExecutionSignal } from '../runtime/presentationExecution';

export interface CameraCommand extends BaseCommand {
    duration?: number;
    hold?: number;
    motion?: 'ease' | 'linear';
    type: 'camera';
    xRatio?: number;
    yRatio?: number;
    zoom?: number;
}

const worldLayers = ['background', 'backgroundEffects', 'sprites', 'foregroundEffects'] as const;

export class CameraHandler implements CommandHandler<CameraCommand> {
    public autoNext = true;
    public type = 'camera' as const;
    #cancel?: () => void;
    #revision = 0;
    private readonly animations: IAnimationManager;
    private readonly display: IDisplayManager;
    private readonly motion?: (() => boolean) | ReducedMotionPreference;

    constructor(animations: IAnimationManager, display: IDisplayManager, motion?: (() => boolean) | ReducedMotionPreference) {
        this.animations = animations;
        this.display = display;
        this.motion = motion;
    }

    public destroy(): void {
        this.reset();
    }

    public async execute(command: CameraCommand, context?: ExecutionContext): Promise<void> {
        const signal = presentationExecutionSignal(context);
        if (signal?.aborted) return;
        const revision = ++this.#revision;
        const current = () => this.#revision === revision && !signal?.aborted;
        this.#cancel?.();
        if (!current()) return;

        const duration = command.duration ?? 350;
        const hold = command.hold ?? 0;
        const total = duration * 2 + hold;
        if (total <= 0) return;

        const zoom = command.zoom ?? 1;
        const margin = 0.5 / zoom;
        const offsetX = this.display.width * (0.5 - zoom * clampedFocus(command.xRatio, margin));
        const offsetY = this.display.height * (0.5 - zoom * clampedFocus(command.yRatio, margin));
        const targets = worldLayers.flatMap(layer => captureCameraTarget(this.display.getLayer(layer)) ?? []);
        const clock = { elapsed: 0 };
        let unsubscribe: (() => void) | undefined;
        let settle: () => void;
        const cancelled = new Promise<void>(resolve => { settle = resolve; });
        const cancel = () => {
            if (this.#cancel !== cancel) return;
            this.#cancel = undefined;
            signal?.removeEventListener('abort', cancel);
            unsubscribe?.();
            try {
                for (const target of targets) target.frame(1, 0, 0);
            }
            finally {
                try { this.animations.killTweensOf(clock); }
                finally { settle(); }
            }
        };
        if (!current()) return;
        this.#cancel = cancel;
        signal?.addEventListener('abort', cancel, { once: true });

        const setFrame = (progress: number) => {
            if (this.#cancel !== cancel) return;
            for (const target of targets) target.frame(1 + progress * (zoom - 1), progress * offsetX, progress * offsetY);
        };
        try {
            const preference = typeof this.motion === 'function' ? undefined : this.motion;
            let staticFraming = duration === 0 || (typeof this.motion === 'function' ? this.motion() : preference?.enabled);
            unsubscribe = preference?.subscribe(() => {
                if (!preference.enabled) return;
                staticFraming = true;
                setFrame(1);
            });
            if (staticFraming) setFrame(1);
            if (this.#cancel !== cancel) return;
            const animation = this.animations.to(clock, {
                duration: total / 1000,
                ease: 'none',
                elapsed: total,
                onUpdate: staticFraming ? undefined : () => {
                    if (staticFraming) return;
                    const travel = Math.max(0, Math.min(1, clock.elapsed / duration, (total - clock.elapsed) / duration));
                    const progress = command.motion === 'linear' ? travel : travel * travel * (3 - 2 * travel);
                    setFrame(progress);
                },
            });
            await Promise.race([animation, cancelled]);
        } finally {
            cancel();
        }
    }

    public reset(): void {
        this.#revision++;
        this.#cancel?.();
    }
}

function captureCameraTarget(layer: Container) {
    layer.updateLocalTransform();
    const { a, b, c, d } = layer.localTransform;
    const determinant = a * d - b * c;
    if (!determinant) return;
    const { x: pivotX, y: pivotY } = layer.pivot;
    const { x: scaleX, y: scaleY } = layer.scale;
    return {
        frame: (zoom: number, offsetX: number, offsetY: number) => {
            if (layer.destroyed) return;
            // Translate in stage coordinates through the baseline transform while shake owns position.
            layer.pivot.set(pivotX - (d * offsetX - c * offsetY) / (determinant * zoom),
                pivotY - (a * offsetY - b * offsetX) / (determinant * zoom));
            layer.scale.set(scaleX * zoom, scaleY * zoom);
        },
    };
}

function clampedFocus(ratio: number | undefined, margin: number): number {
    return Math.max(margin, Math.min(1 - margin, ratio ?? 0.5));
}
