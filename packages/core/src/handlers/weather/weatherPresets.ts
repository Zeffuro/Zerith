import type { BuiltInDisplayLayerName } from '../../interfaces/managers';

export type WeatherEffectLayer = ({} & string) | Exclude<BuiltInDisplayLayerName, 'ui'>;

export interface WeatherEffectState {
    alpha?: number;
    angle?: number;
    color?: number;
    density?: number;
    id: string;
    layer?: WeatherEffectLayer;
    preset: WeatherPreset;
    size?: number;
    speed?: number;
    wind?: number;
}

export type WeatherParticleKind = 'ash' | 'embers' | 'rain' | 'snow';

export type WeatherPreset =
    | 'ash'
    | 'ashfall'
    | 'blizzard'
    | 'drizzle'
    | 'embers'
    | 'heavy_rain'
    | 'rain'
    | 'snow'
    | 'snowfall'
    | 'storm';

export interface WeatherPresetConfig {
    alpha: number;
    angle: number;
    color: number;
    defaultId: string;
    density: number;
    label: string;
    layer: WeatherEffectLayer;
    particle: WeatherParticleKind;
    size: number;
    speed: number;
    wind: number;
}

export const WEATHER_PRESET_DEFAULTS: Record<WeatherPreset, WeatherPresetConfig> = {
    ash: {
        alpha: 0.65,
        angle: -8,
        color: 0x9C_A3_AF,
        defaultId: 'ash',
        density: 100,
        label: 'Ashfall',
        layer: 'foregroundEffects',
        particle: 'ash',
        size: 2.4,
        speed: 50,
        wind: 18,
    },
    ashfall: {
        alpha: 0.65,
        angle: -8,
        color: 0x9C_A3_AF,
        defaultId: 'ash',
        density: 100,
        label: 'Ashfall',
        layer: 'foregroundEffects',
        particle: 'ash',
        size: 2.4,
        speed: 50,
        wind: 18,
    },
    blizzard: {
        alpha: 0.95,
        angle: -12,
        color: 0xFF_FF_FF,
        defaultId: 'snow',
        density: 260,
        label: 'Blizzard',
        layer: 'foregroundEffects',
        particle: 'snow',
        size: 2.5,
        speed: 220,
        wind: 160,
    },
    drizzle: {
        alpha: 0.3,
        angle: 6,
        color: 0xC8_DD_FF,
        defaultId: 'rain',
        density: 70,
        label: 'Drizzle',
        layer: 'foregroundEffects',
        particle: 'rain',
        size: 0.8,
        speed: 550,
        wind: 0,
    },
    embers: {
        alpha: 0.9,
        angle: 0,
        color: 0xFF_B0_20,
        defaultId: 'embers',
        density: 65,
        label: 'Embers',
        layer: 'foregroundEffects',
        particle: 'embers',
        size: 2.6,
        speed: 70,
        wind: 10,
    },
    heavy_rain: {
        alpha: 0.55,
        angle: 12,
        color: 0xBF_D8_FF,
        defaultId: 'rain',
        density: 260,
        label: 'Heavy Rain',
        layer: 'foregroundEffects',
        particle: 'rain',
        size: 1.1,
        speed: 1000,
        wind: 45,
    },
    rain: {
        alpha: 0.45,
        angle: 10,
        color: 0xBF_D8_FF,
        defaultId: 'rain',
        density: 140,
        label: 'Rain',
        layer: 'foregroundEffects',
        particle: 'rain',
        size: 1,
        speed: 850,
        wind: 0,
    },
    snow: {
        alpha: 0.95,
        angle: 0,
        color: 0xFF_FF_FF,
        defaultId: 'snow',
        density: 120,
        label: 'Snowfall',
        layer: 'foregroundEffects',
        particle: 'snow',
        size: 3,
        speed: 95,
        wind: 25,
    },
    snowfall: {
        alpha: 0.95,
        angle: 0,
        color: 0xFF_FF_FF,
        defaultId: 'snow',
        density: 120,
        label: 'Snowfall',
        layer: 'foregroundEffects',
        particle: 'snow',
        size: 3,
        speed: 95,
        wind: 25,
    },
    storm: {
        alpha: 0.65,
        angle: 15,
        color: 0xA8_C7_FF,
        defaultId: 'rain',
        density: 340,
        label: 'Storm',
        layer: 'foregroundEffects',
        particle: 'rain',
        size: 1.3,
        speed: 1200,
        wind: 120,
    },
};

