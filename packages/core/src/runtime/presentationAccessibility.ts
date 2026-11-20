import type { AccessibilityConfig } from '../EngineConfig';
import type { IDisplayManager } from '../interfaces/managers';

import { ReducedMotionPreference } from './reducedMotion';

export interface PresentationAccessibilitySettings {
    backgroundOpacity?: number;
    highContrast?: boolean;
    reducedMotion?: boolean;
    textOpacity?: number;
    textSize?: number;
    uiScale?: number;
}

type Appearance = Readonly<{
    backgroundOpacity?: number;
    highContrast: boolean;
    textOpacity: number;
    textSize?: number;
    uiScale: number;
}>;

export class PresentationAccessibility {
    readonly motion: ReducedMotionPreference;
    get appearance(): Appearance { return this.#appearance; }
    #appearance: Appearance;

    readonly #listeners = new Set<() => void>();

    constructor(config: AccessibilityConfig = {}) {
        const systemMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
        this.motion = new ReducedMotionPreference(config.reducedMotion ?? systemMotion);
        this.#appearance = {
            backgroundOpacity: finiteRange(config.backgroundOpacity, 0, 1),
            highContrast: config.highContrast === true,
            textOpacity: finiteRange(config.textOpacity, 0, 1) ?? 1,
            uiScale: finiteRange(config.uiScale, 1, 2) ?? 1,
        };
    }

    public set(settings: PresentationAccessibilitySettings): void {
        const previous = this.#appearance;
        const next: Appearance = {
            backgroundOpacity: Object.hasOwn(settings, 'backgroundOpacity')
                ? finiteRange(settings.backgroundOpacity, 0, 1) : previous.backgroundOpacity,
            highContrast: settings.highContrast ?? previous.highContrast,
            textOpacity: finiteRange(settings.textOpacity, 0, 1) ?? previous.textOpacity,
            textSize: finiteRange(settings.textSize, 10, 96) ?? previous.textSize,
            uiScale: finiteRange(settings.uiScale, 1, 2) ?? previous.uiScale,
        };
        this.#appearance = next;
        if (settings.reducedMotion !== undefined) this.motion.set(settings.reducedMotion);
        if (Object.keys(next).some(key => next[key as keyof Appearance] !== previous[key as keyof Appearance])) {
            for (const listener of this.#listeners) listener();
        }
    }

    public subscribe(listener: () => void): () => void {
        this.#listeners.add(listener);
        return () => { this.#listeners.delete(listener); };
    }
}

export function stageTextScale(display: Pick<IDisplayManager, 'viewportScale'>, uiScale = 1): number {
    const viewport = display.viewportScale ?? 1;
    return viewport > 0 ? Math.max(1, 14 / (24 * viewport)) * uiScale : uiScale;
}

function finiteRange(value: number | undefined, min: number, max: number): number | undefined {
    if (value !== undefined && Number.isFinite(value)) return Math.max(min, Math.min(max, value));
}
