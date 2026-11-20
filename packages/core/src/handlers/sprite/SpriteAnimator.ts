import type { Sprite, Texture } from 'pixi.js';

import type { ReducedMotionPreference } from '../../runtime/reducedMotion';

interface ActiveAnimation {
    cancel: () => void;
    current?: () => boolean;
    frameId?: number;
    loop: boolean;
    running: boolean;
}

interface RunAnimationOptions {
    canStart?: () => boolean;
    completed?: () => void;
    current?: () => boolean;
    id: string;
    loop: boolean;
    speed: number;
    sprite: Sprite;
    textures: Texture[];
    wait: boolean;
}

export class SpriteAnimator {
    private readonly activeAnimations = new Map<string, ActiveAnimation>();
    private readonly motion?: ReducedMotionPreference;

    constructor(motion?: ReducedMotionPreference) {
        this.motion = motion;
    }

    public hasPendingFiniteEffects(): boolean {
        return [...this.activeAnimations.values()].some(animation => animation.running && !animation.loop && animation.current?.() !== false);
    }

    public async runAnimation(options: RunAnimationOptions): Promise<void> {
        const { canStart, id, loop, textures, wait } = options;
        if (textures.length === 0 || canStart?.() === false) return;

        this.stopAnimation(id);

        const animation: ActiveAnimation = { cancel: () => {}, current: options.current, loop: wait ? false : loop, running: true };
        this.activeAnimations.set(id, animation);

        const playing = this.playAnimation(options, animation);
        if (wait) await playing;
    }

    public stopAllAnimations(): void {
        for (const animation of this.activeAnimations.values()) {
            animation.cancel();
        }

        this.activeAnimations.clear();
    }

    public stopAnimation(id: string): void {
        const existing = this.activeAnimations.get(id);
        if (!existing) {
            return;
        }

        existing.cancel();
        this.activeAnimations.delete(id);
    }

    private playAnimation(options: RunAnimationOptions, animation: ActiveAnimation): Promise<void> {
        const { canStart, completed, id, speed, sprite, textures } = options;
        const { loop } = animation;
        return new Promise((resolve) => {
            let frameIndex = 0;
            let lastTime = performance.now();
            const motionSubscription: { release?: () => void } = {};
            const cancelFrame = () => {
                if (animation.frameId !== undefined) cancelAnimationFrame(animation.frameId);
                animation.frameId = undefined;
            };
            const finish = () => {
                animation.running = false;
                cancelFrame();
                motionSubscription.release?.();
                if (this.activeAnimations.get(id) === animation) this.activeAnimations.delete(id);
                resolve();
            };
            animation.cancel = finish;

            const schedule = () => {
                if (!animation.running || this.motion?.enabled || animation.frameId !== undefined) return;
                const frameId = requestAnimationFrame(time => {
                    if (animation.frameId !== frameId) return;
                    animation.frameId = undefined;
                    tick(time);
                });
                animation.frameId = frameId;
            };
            const tick = (time: number) => {
                if (!animation.running || animation.current?.() === false) {
                    finish();
                    return;
                }

                const elapsed = time - lastTime;
                if (elapsed >= speed) {
                    frameIndex++;
                    if (frameIndex >= textures.length) {
                        if (!loop) {
                            completed?.();
                            finish();
                            return;
                        }
                        frameIndex = 0;
                    }

                    sprite.texture = textures[frameIndex];
                    lastTime = time;
                }

                schedule();
            };
            const applyMotion = () => {
                if (!animation.running || animation.current?.() === false) {
                    finish();
                    return;
                }
                if (!this.motion?.enabled) {
                    lastTime = performance.now();
                    schedule();
                    return;
                }
                cancelFrame();
                if (loop) return;
                sprite.texture = textures.at(-1)!;
                completed?.();
                finish();
            };
            if (canStart?.() === false) { finish(); return; }
            if (loop || !this.motion?.enabled) sprite.texture = textures[0];
            if (!animation.running || canStart?.() === false) { finish(); return; }
            motionSubscription.release = this.motion?.subscribe(applyMotion);
            applyMotion();
        });
    }
}
