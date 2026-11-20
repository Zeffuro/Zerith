import { resolveLocalAssetPath } from '../utils/localAssetPath';

export type HistoryVoice = Readonly<{
    assetUrl: string;
    characterId?: string;
    cue?: string;
    volume?: number;
}>;

export function normalizeHistoryVoice(value: unknown): HistoryVoice | undefined {
    try {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const prototype: unknown = Object.getPrototypeOf(value);
        if (prototype !== null && prototype !== Object.prototype) return;
        for (const key of Reflect.ownKeys(value)) {
            if (typeof key !== 'string' || !['assetUrl', 'characterId', 'cue', 'volume'].includes(key)) return;
            const field = Object.getOwnPropertyDescriptor(value, key);
            if (!field?.enumerable || !Object.hasOwn(field, 'value')) return;
        }
        const own = (key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;
        const assetUrl = resolveLocalAssetPath(own('assetUrl')), characterId = own('characterId'), cue = own('cue'), volume = own('volume');
        if (!assetUrl || assetUrl.length > 1024 || !validKey(characterId) || !validKey(cue)
            || (volume !== undefined && (typeof volume !== 'number' || !Number.isFinite(volume) || volume < 0))) return;
        return { assetUrl, ...(characterId === undefined ? {} : { characterId }), ...(cue === undefined ? {} : { cue }),
            ...(volume === undefined ? {} : { volume }) };
    } catch { return; }
}

export function withoutMalformedHistoryVoices(system: unknown): unknown {
    if (!system || typeof system !== 'object' || Array.isArray(system)) return system;
    const field = Object.getOwnPropertyDescriptor(system, 'history');
    const history: unknown = field?.value;
    if (!Array.isArray(history) || history.length > 500_000) return system;
    let changed: Record<string, PropertyDescriptor> | undefined;
    for (let index = 0; index < history.length; index++) {
        const slot = Object.getOwnPropertyDescriptor(history, index);
        const entry: unknown = slot?.value;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const voice = Object.getOwnPropertyDescriptor(entry, 'voice');
        if (!voice || (voice.enumerable && normalizeHistoryVoice(voice.value))) continue;
        const rest = Object.getOwnPropertyDescriptors(entry);
        delete rest.voice;
        changed ??= Object.getOwnPropertyDescriptors(history);
        changed[index] = { ...slot, value: Object.create(Object.getPrototypeOf(entry) as null | object, rest) as object };
    }
    if (!changed) return system;
    return Object.create(Object.getPrototypeOf(system) as null | object, {
        ...Object.getOwnPropertyDescriptors(system), history: { ...field, value: Object.defineProperties([], changed) },
    }) as object;
}

function validKey(value: unknown): value is string | undefined {
    return value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value));
}
