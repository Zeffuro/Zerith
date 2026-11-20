import { Graphics } from 'pixi.js';

import type { IAnimationManager, IDisplayManager, IEventBus, IStateManager } from '../interfaces/managers';
import type { SaveState } from '../managers/SaveManager';
import type { ReducedMotionPreference } from '../runtime/reducedMotion';
import type { BaseCommand, CommandHandler, ExecutionContext, SystemState } from '../types';

import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { presentationExecutionSignal, waitForPresentationTask } from '../runtime/presentationExecution';
import { registerPresentationRestorer, skipRestoredPresentationNotification } from '../runtime/presentationRestore';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';

export interface TransitionCommand extends BaseCommand {
    action: 'fade_in' | 'fade_out';
    duration?: number;
    type: 'transition';
}

export class TransitionHandler implements CommandHandler<TransitionCommand> {
    public autoNext = true;
    public type = 'transition' as const;
    private readonly animations: IAnimationManager;
    private cancelFade?: () => void;
    private destroyed = false;
    private readonly display: IDisplayManager;
    private epoch = 0;
    private readonly events: IEventBus | undefined;
    private fadeRect: Graphics | undefined;
    private readonly motion?: ReducedMotionPreference;
    private readonly state: IStateManager | undefined;

    constructor(animations: IAnimationManager, display: IDisplayManager, state?: IStateManager, events?: IEventBus,
        motion?: ReducedMotionPreference) {
        this.animations = animations;
        this.display = display;
        this.state = state;
        this.events = events;
        this.motion = motion;
        this.events?.on('state:loaded', this.handleStateLoaded);
        const restore = this.restoreSystem.bind(this);
        const bindings = captureRestoreFields(this, ['animations', 'display', 'state', 'events']);
        if (new.target === TransitionHandler) registerPresentationRestorer(this, { current: bindings, restore: system => restore(system) });
        const execute = this.execute;
        if (new.target === TransitionHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const fields = captureRestoreFields(this, ['destroyed', 'epoch', 'fadeRect', 'state', 'display']);
            if (!Number.isSafeInteger(this.epoch) || this.epoch >= Number.MAX_SAFE_INTEGER) throw new Error('Transition lifetime is invalid.');
            return { current: () => fields() && Object.getOwnPropertyDescriptor(this, 'execute')?.value === execute && !this.destroyed,
                retire: () => { this.epoch++; } };
        } });
    }

    public destroy(): void {
        this.destroyed = true;
        this.events?.off('state:loaded', this.handleStateLoaded);
        this.reset();
    }

    execute = async (command: TransitionCommand, context?: ExecutionContext) => {
        const signal = presentationExecutionSignal(context);
        if (this.destroyed || signal?.aborted) return;
        const epoch = ++this.epoch;
        this.cancelFade?.();
        if (this.destroyed || signal?.aborted || epoch !== this.epoch) return;
        const duration = (command.duration ?? 500) / 1000;

        if (!this.fadeRect) {
            this.fadeRect = new Graphics()
                .rect(0, 0, this.display.width, this.display.height)
                .fill(0x00_00_00);
            this.fadeRect.alpha = command.action === 'fade_out' ? 0 : 1;
            this.display.getLayer('overlay').addChild(this.fadeRect);
        }

        const fadeRect = this.fadeRect;
        const targetAlpha = command.action === 'fade_out' ? 1 : 0;
        const current = () => !this.destroyed && !signal?.aborted && epoch === this.epoch && this.fadeRect === fadeRect;
        const commit = () => {
            if (!current()) return;
            fadeRect.alpha = targetAlpha;
            if (this.state) this.state.system.fadeAlpha = targetAlpha;
        };
        if (!current()) return;
        if (this.motion?.enabled) {
            commit();
            return;
        }

        const tween = { alpha: fadeRect.alpha };
        const lifetime = new AbortController();
        const cancel = () => {
            if (lifetime.signal.aborted) return;
            lifetime.abort();
            this.animations.killTweensOf(tween);
        };
        this.cancelFade = cancel;
        const unsubscribe = this.motion?.subscribe(() => {
            if (!this.motion?.enabled || lifetime.signal.aborted) return;
            commit();
            cancel();
        });
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            const task = this.animations.to(tween, {
                alpha: targetAlpha,
                duration,
                ease: 'power2.inOut',
                onUpdate: () => { if (current() && !lifetime.signal.aborted) fadeRect.alpha = tween.alpha; },
            });
            await waitForPresentationTask(task, lifetime.signal);
            if (!lifetime.signal.aborted) commit();
        } finally {
            if (this.cancelFade === cancel) this.cancelFade = undefined;
            signal?.removeEventListener('abort', cancel);
            unsubscribe?.();
        }
    };

    public reset(): void {
        this.epoch++;
        if (this.fadeRect) {
            this.animations.killTweensOf(this.fadeRect);
        }
        this.cancelFade?.();
        this.cancelFade = undefined;
        this.fadeRect?.removeFromParent();
        this.fadeRect?.destroy();
        this.fadeRect = undefined;
    }

    public restoreSystem(system: SystemState): void {
        this.reset();
        if (this.destroyed) return;
        const alpha = Object.getOwnPropertyDescriptor(system, 'fadeAlpha')?.value as unknown;
        if (typeof alpha !== 'number' || !Number.isFinite(alpha) || alpha < 0 || alpha > 1) return;
        this.fadeRect = new Graphics().rect(0, 0, this.display.width, this.display.height).fill(0x00_00_00);
        this.fadeRect.alpha = alpha;
        this.display.getLayer('overlay').addChild(this.fadeRect);
    }

    private readonly handleStateLoaded = (save: SaveState): void => {
        if (!skipRestoredPresentationNotification(this, save)) this.restoreSystem(save.system);
    };
}
