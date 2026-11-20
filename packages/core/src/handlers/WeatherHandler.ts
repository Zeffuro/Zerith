import { Container, Graphics } from 'pixi.js';

import type { IDisplayManager, IEventBus, IStateManager } from '../interfaces/managers';
import type { SaveState } from '../managers/SaveManager';
import type { ReducedMotionPreference } from '../runtime/reducedMotion';
import type { BaseCommand, CommandHandler, SystemState } from '../types';
import type { WeatherEffectLayer, WeatherEffectState, WeatherParticleKind, WeatherPreset } from './weather/weatherPresets';

import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { registerPresentationRestorer, skipRestoredPresentationNotification } from '../runtime/presentationRestore';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';
import { WEATHER_PRESET_DEFAULTS } from './weather/weatherPresets';

export { WEATHER_PRESET_DEFAULTS } from './weather/weatherPresets';
export type { WeatherEffectLayer, WeatherEffectState, WeatherParticleKind, WeatherPreset, WeatherPresetConfig } from './weather/weatherPresets';

export interface WeatherCommand extends BaseCommand {
    action?: 'clear' | 'start' | 'stop';
    alpha?: number;
    angle?: number;
    color?: number;
    density?: number;
    fadeIn?: number;
    fadeOut?: number;
    id?: string;
    layer?: WeatherEffectLayer;
    preset?: WeatherPreset;
    size?: number;
    speed?: number;
    type: 'weather';
    wind?: number;
}
interface ActiveWeatherEffect {
    config: ResolvedWeatherConfig;
    container: Container;
    epoch: number;
    fade?: {
        duration: number;
        elapsed: number;
        from: number;
        removeOnComplete: boolean;
        to: number;
    };
    frameRequest?: unknown;
    lastTime: number | undefined;
    particles: Particle[];
}

interface Particle {
    driftPhase: number;
    graphic: Graphics;
    speedMultiplier: number;
    x: number;
    y: number;
}

interface ResolvedWeatherConfig extends WeatherEffectState {
    alpha: number;
    angle: number;
    color: number;
    density: number;
    layer: WeatherEffectLayer;
    particle: WeatherParticleKind;
    size: number;
    speed: number;
    wind: number;
}

const MAX_PARTICLES = 600;

export class WeatherHandler implements CommandHandler<WeatherCommand> {
    public autoNext = true;
    public type = 'weather' as const;
    #epoch = 0;
    #revision = 0;
    private readonly display: IDisplayManager;
    private readonly effects = new Map<string, ActiveWeatherEffect>();
    private readonly events: IEventBus;
    private readonly motion?: ReducedMotionPreference;
    private readonly state: IStateManager;
    private readonly unsubscribeMotion?: () => void;

    constructor(display: IDisplayManager, state: IStateManager, events: IEventBus, motion?: ReducedMotionPreference) {
        this.display = display;
        this.state = state;
        this.events = events;
        this.motion = motion;
        this.events.on('state:loaded', this.handleStateLoaded);
        this.unsubscribeMotion = motion?.subscribe(() => this.updateMotion());
        if (new.target === WeatherHandler) {
            const dependencies = captureRestoreFields(this, ['display', 'effects', 'events', 'motion', 'state']);
            registerPresentationRestorer(this, { current: dependencies, restore: (system, owns) => {
                const current = () => dependencies() && owns();
                if (!current()) throw new Error('Weather restore dependencies changed.');
                restoreWeatherSystem.call(this, system, current);
            } });
        }
        if (new.target === WeatherHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const epoch = this.#epoch, revision = this.#revision;
            const fields = captureRestoreFields(this, ['display', 'effects', 'events', 'execute', 'state']);
            return { current: () => fields() && this.#epoch === epoch && this.#revision === revision, retire: () => { this.#epoch++; } };
        } });
    }

    public destroy(): void {
        this.unsubscribeMotion?.();
        this.events.off('state:loaded', this.handleStateLoaded);
        this.reset();
    }

    execute = (command: WeatherCommand) => {
        this.#revision++;
        switch (command.action ?? 'start') {
            case 'clear': {
                this.clear(command.fadeOut);
                break;
            }

            case 'start': {
                this.start(command);
                break;
            }

            case 'stop': {
                this.stop(command);
                break;
            }
        }
    };

    public hasPendingFiniteEffects(): boolean {
        return [...this.effects.values()].some(effect => effect.fade !== undefined);
    }

    public reset(): void {
        this.#epoch++;
        this.#revision++;
        for (const id of this.effects.keys()) {
            this.destroyEffect(id);
        }
    }

    public restoreSystem(system: SystemState, owns: () => boolean = () => true): void {
        if (!owns()) return;
        resetWeather.call(this);
        if (!owns()) return;
        for (const effect of Object.values(system.weather)) {
            if (!owns()) return;
            startWeather.call(this, { ...effect, action: 'start', fadeIn: 0, type: 'weather' }, owns);
        }
    }

    private clear(fadeOut?: number): void {
        for (const id of this.effects.keys()) {
            this.stopEffect(id, fadeOut, false);
        }
        this.state.system.weather = {};
    }

    private createParticle(config: ResolvedWeatherConfig): Particle {
        const graphic = new Graphics();
        const size = config.size * randomBetween(0.75, 1.35);

        switch (config.particle) {
            case 'ash': {
                graphic
                    .rect(-size / 2, -size / 2, size, size)
                    .fill({
                        alpha: config.alpha,
                        color: config.color,
                    });
                graphic.rotation = randomBetween(0, Math.PI);
                break;
            }

            case 'embers': {
                graphic
                    .circle(0, 0, Math.max(2, size * 2.2))
                    .fill({
                        alpha: config.alpha * 0.25,
                        color: config.color,
                    })
                    .circle(0, 0, Math.max(1, size))
                    .fill({
                        alpha: config.alpha,
                        color: config.color,
                    });
                break;
            }

            case 'rain': {
                const length = Math.max(8, size * 16);
                const angle = toRadians(config.angle);
                graphic
                    .moveTo(0, 0)
                    .lineTo(Math.sin(angle) * length, Math.cos(angle) * length)
                    .stroke({
                        alpha: config.alpha,
                        color: config.color,
                        width: Math.max(1, size),
                    });
                break;
            }

            case 'snow': {
                graphic
                    .circle(0, 0, Math.max(1.5, size))
                    .fill({
                        alpha: config.alpha,
                        color: config.color,
                    });
                break;
            }
        }

        return {
            driftPhase: randomBetween(0, Math.PI * 2),
            graphic,
            speedMultiplier: randomBetween(0.7, 1.3),
            x: randomBetween(-this.display.width * 0.1, this.display.width * 1.1),
            y: randomBetween(-this.display.height * 0.1, this.display.height * 1.1),
        };
    }

    private destroyEffect(id: string): void {
        const effect = this.effects.get(id);
        if (!effect) return;

        if (effect.frameRequest !== undefined) {
            cancelFrame(effect.frameRequest);
        }

        effect.container.removeFromParent();
        effect.container.destroy({ children: true });
        this.effects.delete(id);
    }

    private readonly handleStateLoaded = (saveData: SaveState): void => {
        if (!skipRestoredPresentationNotification(this, saveData)) restoreWeatherSystem.call(this, saveData.system);
    };

    private redrawEffect(config: ResolvedWeatherConfig): ActiveWeatherEffect {
        const particleCount = clamp(Math.round(config.density), 0, MAX_PARTICLES);
        const container = new Container();
        const particles = Array.from({ length: particleCount }, () => this.createParticle(config));

        for (const particle of particles) {
            particle.graphic.position.set(particle.x, particle.y);
            container.addChild(particle.graphic);
        }

        this.display.getLayer(config.layer).addChild(container);

        return {
            config,
            container,
            epoch: this.#epoch,
            lastTime: undefined,
            particles,
        };
    }

    private resetParticleAtBottom(particle: Particle, margin: number): void {
        particle.x = randomBetween(-margin, this.display.width + margin);
        particle.y = randomBetween(this.display.height, this.display.height + margin);
    }

    private resetParticleAtTop(particle: Particle, margin: number): void {
        particle.x = randomBetween(-margin, this.display.width + margin);
        particle.y = randomBetween(-margin, 0);
    }

    private resolveConfig(command: WeatherCommand): ResolvedWeatherConfig {
        const preset = command.preset ?? 'rain';
        const defaults = WEATHER_PRESET_DEFAULTS[preset];
        const id = command.id?.trim() || defaults.defaultId;

        return {
            alpha: sanitizeNumber(command.alpha, defaults.alpha, 0, 1),
            angle: sanitizeNumber(command.angle, defaults.angle, -89, 89),
            color: sanitizeInteger(command.color, defaults.color, 0),
            density: sanitizeNumber(command.density, defaults.density, 0, MAX_PARTICLES),
            id,
            layer: resolveWeatherLayer(command.layer, defaults.layer),
            particle: defaults.particle,
            preset,
            size: sanitizeNumber(command.size, defaults.size, 0.1, 24),
            speed: sanitizeNumber(command.speed, defaults.speed, 0, 4000),
            wind: sanitizeNumber(command.wind, defaults.wind, -2000, 2000),
        };
    }

    private scheduleNextFrame(id: string): void {
        const effect = this.effects.get(id);
        if (!effect || effect.epoch !== this.#epoch || effect.frameRequest !== undefined || this.motion?.enabled) return;

        const epoch = this.#epoch;
        const request = scheduleFrame((time) => {
            if (epoch !== this.#epoch || this.effects.get(id) !== effect || effect.frameRequest !== request) return;
            effect.frameRequest = undefined;
            this.tickEffect(id, time);
        });
        effect.frameRequest = request;
    }

    private serializeConfig(config: ResolvedWeatherConfig): WeatherEffectState {
        return {
            alpha: config.alpha,
            angle: config.angle,
            color: config.color,
            density: config.density,
            id: config.id,
            layer: config.layer,
            preset: config.preset,
            size: config.size,
            speed: config.speed,
            wind: config.wind,
        };
    }

    private start(command: WeatherCommand, owns: () => boolean = () => true): void {
        if (!owns()) return;
        const config = this.resolveConfig(command);
        this.destroyEffect(config.id);
        if (!owns()) return;

        const effect = this.redrawEffect(config);
        if (!owns()) { effect.container.removeFromParent(); effect.container.destroy({ children: true }); return; }
        const fadeIn = sanitizeNumber(command.fadeIn, 0, 0, 60_000);

        if (fadeIn > 0 && !this.motion?.enabled) {
            effect.container.alpha = 0;
            effect.fade = {
                duration: fadeIn,
                elapsed: 0,
                from: 0,
                removeOnComplete: false,
                to: 1,
            };
        }

        this.effects.set(config.id, effect);
        this.state.system.weather[config.id] = this.serializeConfig(config);
        this.scheduleNextFrame(config.id);
    }

    private stop(command: WeatherCommand): void {
        const preset = command.preset ?? 'rain';
        const id = command.id?.trim() || WEATHER_PRESET_DEFAULTS[preset].defaultId;
        this.stopEffect(id, command.fadeOut, true);
    }

    private stopEffect(id: string, fadeOut?: number, persist = true): void {
        const effect = this.effects.get(id);
        if (persist) {
            delete this.state.system.weather[id];
        }

        if (!effect) return;

        const duration = sanitizeNumber(fadeOut, 0, 0, 60_000);
        if (duration <= 0 || this.motion?.enabled) {
            this.destroyEffect(id);
            return;
        }

        effect.fade = {
            duration,
            elapsed: 0,
            from: effect.container.alpha,
            removeOnComplete: true,
            to: 0,
        };
    }

    private tickEffect(id: string, time: number): void {
        const effect = this.effects.get(id);
        if (!effect) return;

        const deltaMs = effect.lastTime === undefined
            ? 16
            : Math.min(time - effect.lastTime, 100);
        effect.lastTime = time;

        const deltaSeconds = deltaMs / 1000;

        this.updateFade(id, effect, deltaMs);
        if (!this.effects.has(id)) return;

        this.updateParticles(effect, deltaSeconds);
        this.scheduleNextFrame(id);
    }

    private updateFade(id: string, effect: ActiveWeatherEffect, deltaMs: number): void {
        if (!effect.fade) return;

        effect.fade.elapsed += deltaMs;
        const progress = clamp(effect.fade.elapsed / effect.fade.duration, 0, 1);
        effect.container.alpha = effect.fade.from + (effect.fade.to - effect.fade.from) * progress;

        if (progress < 1) return;

        const removeOnComplete = effect.fade.removeOnComplete;
        effect.fade = undefined;
        if (removeOnComplete) {
            this.destroyEffect(id);
        }
    }

    private updateMotion(): void {
        for (const [id, effect] of this.effects) {
            if (effect.epoch !== this.#epoch) continue;
            if (!this.motion?.enabled) {
                this.scheduleNextFrame(id);
                continue;
            }

            if (effect.fade?.removeOnComplete) {
                this.destroyEffect(id);
                continue;
            }

            if (effect.frameRequest !== undefined) cancelFrame(effect.frameRequest);
            effect.frameRequest = undefined;
            effect.lastTime = undefined;
            effect.fade = undefined;
            effect.container.alpha = 1;
        }
    }

    private updateParticles(effect: ActiveWeatherEffect, deltaSeconds: number): void {
        const config = effect.config;
        const angle = toRadians(config.angle);
        const baseVelocityX = Math.sin(angle) * config.speed + config.wind;
        const directionY = config.particle === 'embers' ? -1 : 1;
        const baseVelocityY = Math.cos(angle) * config.speed * directionY;
        const margin = 40 + config.size * 20;

        for (const particle of effect.particles) {
            particle.driftPhase += deltaSeconds;

            const drift = config.particle === 'snow' || config.particle === 'ash'
                ? Math.sin(particle.driftPhase * 2) * config.size * 10
                : 0;

            particle.x += (baseVelocityX * particle.speedMultiplier + drift) * deltaSeconds;
            particle.y += baseVelocityY * particle.speedMultiplier * deltaSeconds;

            if (directionY > 0 && particle.y > this.display.height + margin) {
                this.resetParticleAtTop(particle, margin);
            } else if (directionY < 0 && particle.y < -margin) {
                this.resetParticleAtBottom(particle, margin);
            }

            if (particle.x < -margin || particle.x > this.display.width + margin) {
                particle.x = baseVelocityX >= 0
                    ? randomBetween(-margin, 0)
                    : randomBetween(this.display.width, this.display.width + margin);
                particle.y = randomBetween(-margin, this.display.height + margin);
            }

            particle.graphic.position.set(particle.x, particle.y);
        }
    }
}

const resetWeather = Reflect.get(WeatherHandler.prototype, 'reset');
const restoreWeatherSystem = Reflect.get(WeatherHandler.prototype, 'restoreSystem');
const startWeather = Reflect.get(WeatherHandler.prototype, 'start') as (this: WeatherHandler, command: WeatherCommand, owns?: () => boolean) => void;

function cancelFrame(id: unknown): void {
    if (typeof id === 'number' && typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(id);
        return;
    }

    clearTimeout(id as ReturnType<typeof setTimeout>);
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

function randomBetween(min: number, max: number): number {
    return min + Math.random() * (max - min);
}

function resolveWeatherLayer(value: string | undefined, fallback: WeatherEffectLayer): WeatherEffectLayer {
    const layer = value?.trim();
    return layer && layer !== 'ui'
        ? layer
        : fallback;
}

function sanitizeInteger(value: number | undefined, fallback: number, min: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(min, Math.trunc(value));
}

function sanitizeNumber(value: number | undefined, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return clamp(value, min, max);
}

function scheduleFrame(callback: FrameRequestCallback): unknown {
    if (typeof globalThis.requestAnimationFrame === 'function') {
        return globalThis.requestAnimationFrame(callback);
    }

    return setTimeout(() => callback(performance.now()), 16);
}

function toRadians(degrees: number): number {
    return degrees * Math.PI / 180;
}
