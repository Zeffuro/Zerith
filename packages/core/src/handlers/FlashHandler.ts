import { Graphics } from 'pixi.js';

import type { IAnimationManager, IDisplayManager } from '../interfaces/managers';
import type { ReducedMotionPreference } from '../runtime/reducedMotion';
import type { BaseCommand, CommandHandler, ExecutionContext } from '../types';

import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { presentationExecutionSignal, waitForPresentationTask } from '../runtime/presentationExecution';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';

export interface FlashCommand extends BaseCommand {
    color?: number;
    duration?: number;
    type: 'flash';
    wait?: boolean;
}

export class FlashHandler implements CommandHandler<FlashCommand> {
    public autoNext = true;
    public type = 'flash' as const;
    #epoch = 0;
    #revision = 0;
    private readonly activeRects = new Map<Graphics, () => void>();
    private readonly animations: IAnimationManager;
    private readonly display: IDisplayManager;
    private readonly motion?: ReducedMotionPreference;

    constructor(animations: IAnimationManager, display: IDisplayManager, motion?: ReducedMotionPreference) {
        this.animations = animations;
        this.display = display;
        this.motion = motion;
        if (new.target === FlashHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const epoch = this.#epoch, revision = this.#revision;
            const fields = captureRestoreFields(this, ['activeRects', 'animations', 'display', 'execute']);
            return { current: () => fields() && this.#epoch === epoch && this.#revision === revision, retire: () => { this.#epoch++; } };
        } });
    }

    public destroy(): void {
        this.reset();
    }

    execute = async (command: FlashCommand, context?: ExecutionContext) => {
        const signal = presentationExecutionSignal(context);
        if (signal?.aborted || this.motion?.enabled) return;
        const epoch = this.#epoch;
        this.#revision++;
        const color = command.color ?? 0xFF_FF_FF;
        const duration = (command.duration ?? 200) / 1000;

        const rect = new Graphics()
            .rect(0, 0, this.display.width, this.display.height)
            .fill(color);
        const fade = { alpha: 1 };
        const lifetime = new AbortController();
        const finish = (cancelled = false) => {
            signal?.removeEventListener('abort', abort);
            if ((!cancelled && epoch !== this.#epoch) || !this.activeRects.delete(rect)) return;
            this.#revision++;
            unsubscribe?.();
            lifetime.abort();
            try { if (cancelled) this.animations.killTweensOf(fade); }
            finally { rect.destroy(); }
        };
        const abort = () => finish(true);
        const unsubscribe = this.motion?.subscribe(() => { if (this.motion?.enabled) abort(); });
        this.activeRects.set(rect, abort);
        signal?.addEventListener('abort', abort, { once: true });

        try {
            const overlay = this.display.getLayer('overlay');
            if (!this.activeRects.has(rect)) return;
            overlay.addChild(rect);
            if (!this.activeRects.has(rect)) return;
            const tween = this.animations.to(fade, {
                alpha: 0,
                duration,
                ease: "power2.out",
                onComplete: () => finish(),
                onUpdate: () => { if (epoch === this.#epoch && this.activeRects.has(rect)) rect.alpha = fade.alpha; },
            });
            if (command.wait) await waitForPresentationTask(tween, lifetime.signal);
        } finally {
            if (command.wait) finish(signal?.aborted);
        }
    };

    public reset(): void {
        this.#epoch++;
        this.#revision++;
        for (const cancel of this.activeRects.values()) cancel();
    }
}
