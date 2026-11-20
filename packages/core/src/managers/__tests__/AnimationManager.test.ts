import gsap from 'gsap';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AnimationManager } from '../AnimationManager';

afterEach(() => gsap.globalTimeline.clear());

describe('AnimationManager finite effect readiness', () => {
    it('counts paused zero-duration timeline callbacks until they have run', () => {
        const animations = new AnimationManager();
        const timeline = animations.timeline() as gsap.core.Timeline;
        timeline.pause();
        const callback = vi.fn();
        timeline.call(callback);
        expect(callback).not.toHaveBeenCalled();
        expect(animations.hasPendingFiniteEffects()).toBe(true);
        timeline.totalTime(0.1);
        expect(callback).toHaveBeenCalledOnce();
        expect(animations.hasPendingFiniteEffects()).toBe(false);
        animations.clear();
    });

    it('settles all old effects before reporting a throwing interrupt callback', async () => {
        const animations = new AnimationManager();
        const first = animations.to({ x: 0 }, { duration: 10, onInterrupt: () => { throw new Error('Consumer failed.'); }, x: 10 });
        const second = animations.to({ x: 0 }, { duration: 10, x: 10 });
        expect(() => animations.clear()).toThrow(AggregateError);
        await Promise.all([first, second]);
        expect(animations.hasPendingFiniteEffects()).toBe(false);
    });

    it('preserves a new effect admitted by an old interrupt callback during cleanup', async () => {
        const animations = new AnimationManager();
        let replacement: Promise<void> | undefined;
        const original = animations.to({ x: 0 }, { duration: 10, onInterrupt: () => {
            replacement = animations.to({ x: 0 }, { duration: 10, x: 20 });
        }, x: 10 });
        animations.clear(); await original;
        expect(animations.hasPendingFiniteEffects()).toBe(true);
        animations.clear(); await replacement;
        expect(animations.hasPendingFiniteEffects()).toBe(false);
    });

    it('settles synchronously rendered zero-duration effects without retaining them', async () => {
        const animations = new AnimationManager();
        const target = { alpha: 0 };
        await animations.to(target, { alpha: 1, duration: 0, immediateRender: true });
        expect(target.alpha).toBe(1);
        expect(animations.hasPendingFiniteEffects()).toBe(false);
    });

    it('ignores another manager and indefinite presentation loops', async () => {
        const owner = new AnimationManager();
        const other = new AnimationManager();
        const repeat = owner.to({ alpha: 0 }, { alpha: 1, duration: 1, repeat: -1 });
        const foreign = other.to({ x: 0 }, { duration: 10, x: 10 });
        expect(owner.hasPendingFiniteEffects()).toBe(false);
        expect(other.hasPendingFiniteEffects()).toBe(true);
        owner.clear(); other.clear();
        await Promise.all([repeat, foreign]);
    });

    it('counts paused finite effects and settles their pending promises on clear', async () => {
        const animations = new AnimationManager();
        const finished = vi.fn();
        const pending = animations.to({ x: 0 }, { duration: 10, paused: true, x: 10 }).then(finished);
        expect(animations.hasPendingFiniteEffects()).toBe(true);
        animations.clear();
        await pending;
        expect(finished).toHaveBeenCalledOnce();
        expect(animations.hasPendingFiniteEffects()).toBe(false);
    });

    it('prunes completed timelines even when their consumer replaces the completion callback', () => {
        const animations = new AnimationManager();
        const timeline = animations.timeline() as gsap.core.Timeline;
        const completed = vi.fn();
        timeline.to({ x: 0 }, { duration: 1, x: 10 });
        timeline.eventCallback('onComplete', completed);
        expect(animations.hasPendingFiniteEffects()).toBe(true);
        timeline.totalTime(1);
        expect(completed).toHaveBeenCalledOnce();
        expect(animations.hasPendingFiniteEffects()).toBe(false);
    });

    it('retires interrupted effects while leaving an unrelated active tween running', async () => {
        const animations = new AnimationManager();
        const target = { x: 0 };
        const pending = animations.to(target, { duration: 10, x: 10 });
        const other = gsap.to({ x: 0 }, { duration: 10, x: 10 });
        animations.killTweensOf(target);
        await pending;
        expect(animations.hasPendingFiniteEffects()).toBe(false);
        expect(other.parent).not.toBeNull();
        other.kill();
    });
});
