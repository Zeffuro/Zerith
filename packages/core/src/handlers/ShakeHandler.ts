import type { IAnimationManager, IDisplayManager } from '../interfaces/managers';
import type { ReducedMotionPreference } from '../runtime/reducedMotion';
import type { BaseCommand, CommandHandler, ExecutionContext } from '../types';

import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { presentationExecutionSignal, waitForPresentationTask } from '../runtime/presentationExecution';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';

export interface ShakeCommand extends BaseCommand {
    duration?: number;
    intensity?: number;
    type: 'shake';
    wait?: boolean;
}

type Offset = { x: number; y: number };

export class ShakeHandler implements CommandHandler<ShakeCommand> {
    public autoNext = true;
    public type = 'shake' as const;
    readonly #appliedOffsets = new Map<Offset, boolean>();
    #epoch = 0;
    #revision = 0;
    private readonly animations: IAnimationManager;
    private readonly display: IDisplayManager;
    private readonly motion?: ReducedMotionPreference;
    private readonly offsets = new Map<Offset, () => void>();

    constructor(animations: IAnimationManager, display: IDisplayManager, motion?: ReducedMotionPreference) {
        this.animations = animations;
        this.display = display;
        this.motion = motion;
        if (new.target === ShakeHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const epoch = this.#epoch, revision = this.#revision;
            const fields = captureRestoreFields(this, ['animations', 'display', 'execute', 'offsets']);
            return { current: () => fields() && this.#epoch === epoch && this.#revision === revision, retire: () => { this.#epoch++; } };
        } });
    }

    public destroy(): void {
        this.reset();
    }

    execute = async (command: ShakeCommand, context?: ExecutionContext) => {
        const signal = presentationExecutionSignal(context);
        if (signal?.aborted || this.motion?.enabled) return;
        const epoch = this.#epoch;
        this.#revision++;
        const duration = (command.duration ?? 500) / 1000;
        const intensity = command.intensity ?? 10;
        const targets = this.getShakeTargets();
        if (signal?.aborted || epoch !== this.#epoch || this.motion?.enabled) return;
        const offset = { x: 0, y: 0 };
        const lifetime = new AbortController();
        const finish = (cancelled = false) => {
            signal?.removeEventListener('abort', abort);
            if (!this.offsets.delete(offset)) return;
            const latest = [...this.#appliedOffsets.keys()].at(-1);
            this.#appliedOffsets.delete(offset);
            this.#revision++;
            unsubscribe?.();
            lifetime.abort();
            try {
                if (epoch !== this.#epoch) return;
                const previous = [...this.#appliedOffsets].at(-1);
                if (latest === offset && signal) this.animations.set(targets, { x: previous?.[0].x ?? 0, y: previous?.[0].y ?? 0 });
                else if (!signal && !previous?.[1]) this.animations.set(targets, { x: 0, y: 0 });
            } finally { if (cancelled) this.animations.killTweensOf(offset); }
        };
        const abort = () => finish(true);
        const unsubscribe = this.motion?.subscribe(() => { if (this.motion?.enabled) abort(); });
        this.offsets.set(offset, abort);
        signal?.addEventListener('abort', abort, { once: true });

        try {
            const animation = this.animations.to(offset, {
                duration: 0.05,
                onComplete: () => finish(),
                onUpdate: () => {
                    if (epoch !== this.#epoch || !this.offsets.has(offset)) return;
                    this.#appliedOffsets.delete(offset);
                    this.#appliedOffsets.set(offset, !!signal);
                    this.animations.set(targets, { x: offset.x, y: offset.y });
                },
                repeat: Math.floor(duration / 0.05),
                x: `random(-${intensity}, ${intensity})`,
                y: `random(-${intensity}, ${intensity})`,
                yoyo: true
            });
            if (command.wait) await waitForPresentationTask(animation, lifetime.signal);
        } finally {
            if (command.wait) finish(signal?.aborted);
        }
    };

    public reset(): void {
        this.#epoch++;
        this.#revision++;
        for (const cancel of this.offsets.values()) cancel();
        this.#appliedOffsets.clear();
        const targets = this.getShakeTargets();
        this.animations.killTweensOf(targets);
        this.animations.set(targets, { x: 0, y: 0 });
    }

    private getShakeTargets() {
        return [
            this.display.getLayer('background'),
            this.display.getLayer('backgroundEffects'),
            this.display.getLayer('sprites'),
            this.display.getLayer('foregroundEffects'),
        ];
    }
}
