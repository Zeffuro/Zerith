import { CanvasTextMetrics } from 'pixi.js';

import type { AssetResolver } from '../Engine';
import type { LocaleResourceProfile } from '../types/Localization';

import { LocaleResourceProfilesSchema } from '../schemas/localizationSchemas';

let ownerId = 0;

export function createLocaleFontOwner(resolve: AssetResolver, owns: () => boolean = () => true, release?: (url: string) => void) {
    const id = ++ownerId;
    const faces = new Set<FontFace>();
    const fonts = globalThis.document?.fonts;
    const Font = globalThis.FontFace;
    let disposed = false;
    let generation = 0;
    let admitted = false;
    return {
        dispose: () => {
            disposed = true; generation++;
            for (const face of faces) fonts?.delete(face);
            if (faces.size > 0) CanvasTextMetrics.clearMetrics();
            faces.clear();
        },
        load: async (profiles: Readonly<Record<string, LocaleResourceProfile>> | undefined): Promise<Record<string, string>> => {
            if (admitted) return {};
            admitted = true;
            const request = ++generation;
            const current = () => !disposed && request === generation && owns();
            const parsed = LocaleResourceProfilesSchema.safeParse(profiles ?? {});
            if (!parsed.success || !current() || !fonts || typeof Font !== 'function') return {};
            const results: [string, string][] = [];
            const entries = Object.entries(parsed.data).filter(([, profile]) => profile.font !== undefined);
            // Sequential admission bounds pending FontFace and URL work to one per owner.
            for (const [index, [locale, profile]] of entries.entries()) {
                if (!current()) break;
                const font = profile.font!;
                let url: string | undefined;
                let face: FontFace | undefined;
                try {
                    url = await resolve(font.assetUrl);
                    if (!current()) break;
                    const alias = `zerith-locale-${id}-${request}-${index}`;
                    face = new Font(alias, `url(${JSON.stringify(url)})`);
                    const loaded = await face.load();
                    if (!current()) break;
                    fonts.add(loaded);
                    faces.add(loaded);
                    results.push([locale, alias]);
                } catch {
                    if (current()) console.warn('[localization] A locale font could not be loaded. Using the game font.');
                } finally {
                    if (url !== undefined) release?.(url);
                }
            }
            if (!current()) {
                for (const face of faces) fonts.delete(face);
                if (faces.size > 0) CanvasTextMetrics.clearMetrics();
                faces.clear();
                return {};
            }
            return Object.fromEntries(results);
        },
    };
}
