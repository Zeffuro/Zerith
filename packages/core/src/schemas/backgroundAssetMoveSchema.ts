import { z } from 'zod';

import type { BackgroundAssetMove } from '../types/GameManifest';
import type { LocalizationConfig } from '../types/Localization';

function assetPath(path: string): boolean {
    return path.startsWith('/assets/')
        && /\.(?:avif|jpeg|jpg|png|webp)$/iu.test(path)
        && !/[\\:%?#]/u.test(path)
        && ![...path].some(character => {
            const code = character.codePointAt(0)!;
            return code < 32 || (code >= 127 && code <= 159);
        })
        && path.slice(1).split('/').every(part => part.length > 0 && !/[. ]$/u.test(part));
}

const BackgroundAssetPath = z.string().max(2048).refine(assetPath, 'Expected a project-relative background image path below /assets/.');
const extension = (path: string) => path.slice(path.lastIndexOf('.')).toLowerCase();

const moveFields = {
    from: BackgroundAssetPath,
    scene: z.string().min(1).max(4096),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    to: BackgroundAssetPath,
};

export const BackgroundAssetMoveSchema: z.ZodType<BackgroundAssetMove> = z.discriminatedUnion('version', [
    z.strictObject({ commandIndex: z.literal(0), ...moveFields, version: z.literal(1) }),
    z.strictObject({ commandIndex: z.number().int().min(1).max(49_999), ...moveFields, version: z.literal(2) }),
]).refine(move => move.from.toLowerCase() !== move.to.toLowerCase() && extension(move.from) === extension(move.to), {
    message: 'Choose distinct source and destination paths with the same image extension.',
    path: ['to'],
});

export function backgroundAssetPathKey(path: string): string | undefined {
    if (path.length > 4096 || /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(path)) return;
    try {
        const url = new URL(path, 'https://project.invalid/');
        if (url.origin === 'https://project.invalid') return decodeURIComponent(url.pathname).toLowerCase();
    } catch {
        return;
    }
}

export function backgroundMoveImagePaths(move: BackgroundAssetMove, localization?: LocalizationConfig): ReadonlySet<string> | undefined {
    const from = move.from.toLowerCase(), to = move.to.toLowerCase();
    const paths = new Set([move.to]);
    for (const profile of Object.values(localization?.profiles ?? {})) {
        for (const [key, url] of Object.entries(profile?.images ?? {})) {
            const path = backgroundAssetPathKey(key);
            if (path === from || backgroundAssetPathKey(url) === from) return;
            if (path !== to) continue;
            if (key !== move.to || !BackgroundAssetPath.safeParse(url).success) return;
            paths.add(url);
        }
    }
    return paths;
}
