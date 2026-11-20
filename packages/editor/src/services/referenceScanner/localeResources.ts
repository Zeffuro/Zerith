import { LocaleResourceProfilesSchema } from '@zeffuro/zerith-core/schemas';

export function localeResourceReferences(manifest: unknown) {
    const profiles = LocaleResourceProfilesSchema.safeParse(own(own(manifest, 'localization'), 'profiles') ?? {});
    const result: { cue?: string; path: (number | string)[]; url: string }[] = [];
    if (!profiles.success) return result;
    for (const [locale, profile] of Object.entries(profiles.data)) {
        const path = ['localization', 'profiles', locale];
        if (profile.font) result.push({ path: [...path, 'font', 'assetUrl'], url: profile.font.assetUrl });
        for (const [key, url] of Object.entries(profile.images ?? {})) result.push({ path: [...path, 'images', key], url });
        for (const [namespace, lines] of Object.entries(profile.voices ?? {})) for (const [lineId, voice] of Object.entries(lines)) {
            const leaf = [...path, 'voices', namespace, lineId];
            result.push(typeof voice === 'string' ? { path: leaf, url: voice } : { cue: voice.cue, path: [...leaf, 'assetUrl'], url: voice.assetUrl });
        }
    }
    return result;
}

function own(value: unknown, key: string): unknown {
    return value && typeof value === 'object' && !Array.isArray(value) ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
}
