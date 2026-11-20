import type { Container } from 'pixi.js';

import type { IBaseManager } from './IBaseManager';

export const BUILT_IN_DISPLAY_LAYERS = [
    'background',
    'backgroundEffects',
    'sprites',
    'foregroundEffects',
    'ui',
    'overlay',
] as const;

export type BuiltInDisplayLayerName = typeof BUILT_IN_DISPLAY_LAYERS[number];
export type DisplayLayerName = ({} & string) | BuiltInDisplayLayerName;

export interface IDisplayManager extends IBaseManager {
    acquireRenderSuspension?(): () => void;
    canvas: HTMLCanvasElement | undefined;
    captureThumbnailDataUrl?(): string | undefined;
    clearLayers?(): void;
    getLayer(name: DisplayLayerName): Container;
    readonly height: number;
    init(canvas: HTMLCanvasElement): Promise<void>;
    render?(): void;
    subscribeViewport?(listener: () => void): () => void;
    readonly viewportScale?: number;
    readonly width: number;
}

