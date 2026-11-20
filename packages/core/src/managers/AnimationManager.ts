import gsap from 'gsap';

import type { IAnimationManager } from '../interfaces/managers';

type GsapTimeline = gsap.core.Timeline;
type GsapTween = gsap.core.Tween;

export class AnimationManager implements IAnimationManager {
    private readonly timelines: Set<GsapTimeline> = new Set();
    private readonly tweens = new Map<GsapTween, () => void>();

    public clear(): void {
        const timelines = [...this.timelines];
        const tweens = [...this.tweens];
        this.timelines.clear();
        this.tweens.clear();
        const errors: unknown[] = [];
        for (const timeline of timelines) {
            try { timeline.kill(); } catch (error) { errors.push(error); }
        }
        for (const [tween, settle] of tweens) {
            try { tween.kill(); } catch (error) { errors.push(error); }
            finally { settle(); }
        }
        if (errors.length > 0) throw new AggregateError(errors, 'Animation cleanup failed.');
    }

    public destroy() {
        this.clear();
    }

    public hasPendingFiniteEffects(): boolean {
        let pending = false;
        for (const timeline of this.timelines) {
            if (!timeline.parent || timeline.totalProgress() === 1) this.timelines.delete(timeline);
            else if (timeline.repeat() !== -1 && (timeline.duration() > 0 || timeline.getChildren(false, true, true).length > 0)) pending = true;
        }
        for (const [tween, settle] of this.tweens) {
            if (!tween.parent || tween.totalProgress() === 1) settle();
            else if (tween.repeat() !== -1) pending = true;
        }
        return pending;
    }

    public killTweensOf(target: unknown): void {
        gsap.killTweensOf(target as gsap.TweenTarget);
    }

    public set(target: unknown, variables: unknown): void {
        gsap.set(target as gsap.TweenTarget, variables as gsap.TweenVars);
    }

    public timeline(): unknown {
        const timeline = gsap.timeline();
        this.timelines.add(timeline);

        timeline.eventCallback('onComplete', () => {
            this.timelines.delete(timeline);
        });

        return timeline;
    }

    public to(target: unknown, variables: unknown): Promise<void> {
        return new Promise((resolve) => {
            const inputVariables = typeof variables === 'object' && variables !== null
                ? variables as Record<string, unknown>
                : {};

            const originalComplete = inputVariables.onComplete as (() => void) | undefined;
            const originalInterrupt = inputVariables.onInterrupt as (() => void) | undefined;

            let settled = false;
            const current: { tween?: GsapTween } = {};
            const settle = () => {
                if (settled) return;
                settled = true;
                if (current.tween) this.tweens.delete(current.tween);
                resolve();
            };
            const tween = gsap.to(target as gsap.TweenTarget, {
                ...inputVariables,
                onComplete: () => {
                    try { originalComplete?.(); } finally { settle(); }
                },
                onInterrupt: () => {
                    try { originalInterrupt?.(); } finally { settle(); }
                },
            });

            current.tween = tween;
            if (!settled) this.tweens.set(tween, settle);
        });
    }
}

