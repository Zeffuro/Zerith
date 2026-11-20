import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

import { assertExportPaths, copyProjectPublicFiles } from './scripts/export-paths.mjs';

export { copyProjectPublicFiles } from './scripts/export-paths.mjs';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(currentDirectory, '../..');

function resolveConfiguredPath(configuredPath: string | undefined, fallbackPath: string): string {
    if (!configuredPath) {
        return fallbackPath;
    }

    return path.isAbsolute(configuredPath)
        ? configuredPath
        : path.resolve(workspaceRoot, configuredPath);
}

export default defineConfig(({ command }) => {
    const gameDirectory = resolveConfiguredPath(
        process.env.ZERITH_GAME_DIR,
        path.resolve(workspaceRoot, 'games/classic-vn-starter'),
    );
    const outDirectory = resolveConfiguredPath(
        process.env.ZERITH_OUT_DIR,
        path.resolve(currentDirectory, 'dist'),
    );

    if (command === 'build') assertExportPaths(gameDirectory, outDirectory);

    return {
        appType: 'mpa',
        base: process.env.ZERITH_BASE ?? (command === 'build' ? './' : '/'),
        build: {
            emptyOutDir: true,
            outDir: outDirectory,
            rolldownOptions: {
                output: {
                    assetFileNames: ({ originalFileNames }) => originalFileNames.some(file => file.replaceAll('\\', '/').includes('src/assets/button-art/'))
                        ? 'zerith-player/[name]-[hash][extname]'
                        : 'assets/[name]-[hash][extname]',
                },
            },
        },
        plugins: [{
            apply: 'build',
            generateBundle() {
                // eslint-disable-next-line unicorn/no-this-outside-of-class -- Vite exposes asset emission on the hook context.
                this.emitFile({
                    fileName: 'zerith-player/THIRD_PARTY_NOTICES.txt',
                    source: readFileSync(new URL('src/assets/button-art/THIRD_PARTY_NOTICES.txt', import.meta.url), 'utf8'),
                    type: 'asset',
                });
            },
            name: 'zerith-project-files',
            writeBundle: () => {
                if (process.env.ZERITH_COPY_PROJECT !== 'cli') copyProjectPublicFiles(gameDirectory, outDirectory);
            },
        }],
        publicDir: command === 'serve' ? gameDirectory : false,
        root: currentDirectory,
        server: {
            port: 5173,
        },
    };
});
