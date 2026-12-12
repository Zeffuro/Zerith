/// <reference types="node" />
import type { CompiledContentManifest, GameManifest } from '@zeffuro/zerith-core';

import { unzipSync } from 'fflate';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { exportGameForBrowser } from '../browserExportGame';
import { exportGame } from '../exportGame';
import { browserFsAdapter } from '../fs/browserFsAdapter';
import { checkWebRelease, prepareWebGameArtifacts } from '../webGameArtifacts';
import { MemoryDirectoryHandle } from './browserFsAdapter.test-utilities';

const native = vi.hoisted(() => ({
    afterBinaryRead: undefined as ((path: string) => Promise<void>) | undefined,
    binaryReads: [] as string[], desktop: false, invoke: vi.fn(),
}));
vi.mock('@zeffuro/zerith-core', async () => import('../../../../core/src/utils/ContentCompiler'));
vi.mock('../runtime/runtimeEnvironment', () => ({ isTauriRuntime: () => native.desktop }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('../fs', () => ({
    fsReadBinaryFile: async (path: string) => {
        native.binaryReads.push(path);
        const bytes = new Uint8Array(await readFile(path));
        await native.afterBinaryRead?.(path);
        return bytes;
    },
    fsReadDirectory: async (path: string) => {
        const entries = await readdir(path, { withFileTypes: true });
        return entries.map((entry) => ({
            isDirectory: entry.isDirectory(),
            isFile: entry.isFile(),
            isSymlink: entry.isSymbolicLink(),
            name: entry.name,
        }));
    },
    fsReadTextFile: (path: string) => readFile(path, 'utf8'),
}));

const fixtures = ['classic-vn-starter', 'example-game'];
const temporaryDirectories: string[] = [];
const dialogue = (text: string, lineId?: string) => ({ lineId, speaker: '', text, type: 'dialogue' });

beforeEach(() => {
    native.afterBinaryRead = undefined;
    native.binaryReads = [];
    native.invoke.mockImplementation(async (command: string, arguments_: { gamePath: string; paths: string[] }) => {
        if (command === 'hash_export_sources') {
            const result: Record<string, { hash: string; size: number }> = {};
            for (const relative of arguments_.paths) {
                try {
                    const bytes = new Uint8Array(await readFile(path.join(arguments_.gamePath, relative)));
                    result[relative] = { hash: hashBytes(bytes), size: bytes.length };
                } catch { /* Missing optional cache sources are omitted by the native reader. */ }
            }
            return result;
        }
        return { outDirectory: 'C:/ゲーム export', stderr: '', stdout: 'Exported', zipPath: 'C:/ゲーム export.zip' };
    });
});

afterEach(async () => {
    native.desktop = false;
    vi.restoreAllMocks();
    for (const directory of temporaryDirectories.splice(0)) await rm(directory, { force: true, recursive: true });
});

describe('shared installed and browser web exports', () => {
    it('keeps mixed writer/JSON source files intact with browser, native-prepared and CLI metadata parity', async () => {
        const { directory, manifest, writer } = await mixedSourceFixture();
        const prepared = await prepareWebGameArtifacts(directory);
        const nativePrepared = await prepareWebGameArtifacts(directory, {}, { nativeProjectFiles: true });
        const source = new URL('../../../../player/scripts/content-compiler.mjs', import.meta.url).href;
        const cli = await import(source) as { compileGameContent: (path: string) => unknown };
        const compiled = JSON.parse(decode(prepared.files['zerith.content.json'])) as {
            assets: { all: { audio: string[]; textures: string[] } };
            cache: { entries: Record<string, { hash: string; kind: string; size: number }> };
            scenes: Record<string, { commandCount: number; localeNamespace?: string; nextScenes?: string[]; schemaVersion?: number }>;
        };
        expect(compiled).toEqual(cli.compileGameContent(directory));
        expect(decode(nativePrepared.files['zerith.content.json'])).toBe(decode(prepared.files['zerith.content.json']));
        expect(compiled.scenes.opening).toMatchObject({ commandCount: 3, localeNamespace: 'scene.opening', nextScenes: ['ending'], schemaVersion: 2 });
        expect(compiled.scenes.legacy).not.toHaveProperty('schemaVersion');
        expect(compiled.assets.all).toMatchObject({ audio: ['assets/chime.ogg'], textures: ['assets/bg.webp'] });
        expect(compiled.cache.entries['scenes/opening.zerith']).toEqual({ hash: hashBytes(new TextEncoder().encode(writer)), kind: 'content', size: new TextEncoder().encode(writer).length });
        expect(decode(prepared.files['scenes/opening.zerith'])).toBe(writer);
        expect(decode(prepared.files['game.json'])).toBe(manifest);
        const nativeSources = nativePrepared.nativeFiles.map(file => ({ ...file, sourcePath: file.sourcePath.replaceAll('\\', '/') }));
        expect(nativeSources).toContainEqual({ path: 'scenes/opening.zerith', sha256: hashBytes(prepared.files['scenes/opening.zerith']), sourcePath: `${directory.replaceAll('\\', '/')}/scenes/opening.zerith` });
        expect(nativeSources).toContainEqual({ path: 'game.json', sha256: hashBytes(prepared.files['game.json']), sourcePath: `${directory.replaceAll('\\', '/')}/game.json` });
        expect(decode(nativePrepared.files['export-receipt.json'])).toBe(decode(prepared.files['export-receipt.json']));
        expect(nativePrepared.files).not.toHaveProperty('game.json');
        expect(await readFile(path.join(directory, 'game.json'), 'utf8')).toBe(manifest);
        expect(await readdir(path.join(directory, 'scenes'))).toEqual(['ending.json', 'legacy.json', 'opening.zerith']);
    });

    it('reports a missing scene and local asset before a browser or native writer runs', async () => {
        const { directory, manifest, writer } = await mixedSourceFixture();
        await writeFile(path.join(directory, 'scenes/opening.zerith'), writer.replace('jump ending', 'jump deleted'));
        await rm(path.join(directory, 'assets/bg.webp'));
        const report = await checkWebRelease(directory);
        expect(report.findings.filter(finding => finding.severity === 'error')).toEqual([
            { message: 'Missing project asset: assets/bg.webp', severity: 'error', source: 'scenes/opening.zerith' },
            { message: "Scene 'opening' jumps to missing scene 'deleted'. (command path 2)", severity: 'error', source: 'scenes/opening.zerith' },
        ]);
        native.invoke.mockClear();
        await expect(prepareWebGameArtifacts(directory, {}, { nativeProjectFiles: true })).rejects.toThrow('Missing project asset');
        expect(native.invoke).not.toHaveBeenCalled();
        await writeFile(path.join(directory, 'game.json'), JSON.stringify({ ...JSON.parse(manifest), localization: { profiles: { fr: { font: { assetUrl: 'assets/french.woff2', family: 'French' } } } } }));
        await expect(checkWebRelease(directory)).rejects.toThrow('game.json#localization.profiles');
    });

    it('matches the CLI check for saved localization, dialogue IDs, macro and route findings', async () => {
        const { directory } = await mixedSourceFixture();
        const namespaces = { 'scene.intro': { changed: 'Traduit', unused: 'Inutilisé' } };
        const sourceHashes = { 'scene.intro': { changed: `sha256-v1:${'0'.repeat(64)}` } };
        const locales = { fr: 'locales/fr.json' };
        const commands: Record<string, unknown>[] = [
            dialogue('Changed', 'changed'), dialogue('No ID'), dialogue('First duplicate', 'dup'), dialogue('Second duplicate', 'dup'),
            { label: 'unknownLabel', type: 'goto' }, { name: 'missingMacro', type: 'call' },
        ];
        const scenes = { intro: { commands, localeNamespace: ' scene.intro ' } };
        await mkdir(path.join(directory, 'locales'));
        await writeFile(path.join(directory, 'game.json'), `\uFEFF${JSON.stringify({
            id: 'readiness-fixture', localization: { locales }, macros: 'macros.json',
            scenes, startScene: 'intro',
        })}`);
        await writeFile(path.join(directory, 'locales/fr.json'), `\uFEFF${JSON.stringify({ locale: 'fr', namespaces, sourceHashes })}`);
        await writeFile(path.join(directory, 'macros.json'), JSON.stringify({ $schema: 'zerith/macros', orphan: [{ to: 'missingScene', type: 'jump' }] }));
        const cli = fileURLToPath(new URL('../../../../player/scripts/build-game.mjs', import.meta.url));
        const check = () => spawnSync(process.execPath, [cli, '--game', directory, '--check'], { encoding: 'utf8' });
        const good = check();
        expect(good.status, good.stderr).toBe(0);
        const report = await checkWebRelease(directory);
        expect(JSON.parse(good.stdout)).toEqual(report);
        expect(report.findings.filter(finding => finding.message.includes('unknownLabel'))).toHaveLength(1);
        const { BaseCommandSchema, SchemaRegistry } = await import('@zeffuro/zerith-core/schemas');
        SchemaRegistry.register('unrelated-editor-command', BaseCommandSchema);
        try {
            expect(await checkWebRelease(directory)).toEqual(report);
        } finally {
            delete SchemaRegistry.schemas['unrelated-editor-command'];
        }
        expect(report.findings.map(finding => finding.message)).toEqual(expect.arrayContaining([
            'Dialogue has no stable line ID.', 'Duplicate dialogue line ID scene.intro:dup.',
            "Locale 'fr' is missing scene.intro:dup.", "Locale 'fr' has unused entry scene.intro:unused.",
            "Locale 'fr' needs review for scene.intro:changed.", "Macro 'missingMacro' is not defined in saved content.",
            "Macro 'orphan' jumps to missing scene 'missingScene'.", "Story route coverage is incomplete from 'intro'.",
        ]));
        expect(report.findings.every(finding => finding.severity === 'warning')).toBe(true);
        commands.push({ to: 'missingScene', type: 'jump' });
        await writeFile(path.join(directory, 'game.json'), JSON.stringify({ id: 'readiness-fixture', localization: { locales }, scenes, startScene: 'intro' }));
        const bad = check();
        expect(bad.status).toBe(1);
        expect(JSON.parse(bad.stdout)).toEqual(await checkWebRelease(directory));
        expect(bad.stderr).toContain("jumps to missing scene 'missingScene'");
        await writeFile(path.join(directory, 'game.json'), JSON.stringify({ scenes: { opening: [] } }));
        const missingStart = check();
        expect(missingStart.status).toBe(1);
        expect(JSON.parse(missingStart.stdout)).toEqual(await checkWebRelease(directory));
        expect(missingStart.stderr).toContain("Start scene 'intro' is not defined.");
    });

    it('uses the same inventory for automatic voices in browser, native-prepared and CLI exports', async () => {
        const { directory, manifest, writer } = await mixedSourceFixture();
        const voiceMatching = { directory: 'assets/voice', extension: 'wav' };
        const enabled = JSON.stringify({ ...(JSON.parse(manifest) as GameManifest), localization: { macroNamespaces: { entrance: 'cast.café' } }, voiceMatching });
        await writeFile(path.join(directory, 'game.json'), enabled);
        await writeFile(path.join(directory, 'macros.json'), JSON.stringify({ entrance: [
            { lineId: 'opening.hello', text: 'Macro greeting', type: 'dialogue' },
            { lineId: 'missing', text: 'Missing', type: 'dialogue' },
            { lineId: 'duplicate', text: 'First', type: 'dialogue' },
            { lineId: 'duplicate', text: 'Second', type: 'dialogue' },
        ] }));
        const matched = ['assets/voice/cast.café/opening.hello.wav', 'assets/voice/scene.opening/opening.hello.wav'];
        const rejected = ['assets/voice/cast.café/duplicate.wav', 'assets/voice/cast.café/Missing.wav'];
        for (const relative of [...matched, ...rejected]) {
            const file = path.join(directory, relative);
            await mkdir(path.dirname(file), { recursive: true });
            await writeFile(file, 'voice bytes');
        }
        const source = new URL('../../../../player/scripts/content-compiler.mjs', import.meta.url).href;
        const cli = await import(source) as { compileGameContent: (path: string, options: { cachePolicy: 'hashed' | 'none' }) => unknown };
        for (const cachePolicy of ['hashed', 'none'] as const) {
            const browser = await prepareWebGameArtifacts(directory, { base: '/hosted/story/', cachePolicy });
            const desktop = await prepareWebGameArtifacts(directory, { cachePolicy }, { nativeProjectFiles: true });
            const compiled = JSON.parse(decode(browser.files['zerith.content.json'])) as CompiledContentManifest;
            expect(compiled).toEqual(cli.compileGameContent(directory, { cachePolicy }));
            expect(decode(desktop.files['zerith.content.json'])).toBe(decode(browser.files['zerith.content.json']));
            expect(compiled.voiceMatching).toEqual({ ...voiceMatching, paths: matched });
            expect(compiled.assets.all.audio).toEqual(matched);
            expect(compiled.assets.global.audio).toEqual([]);
            if (cachePolicy === 'hashed') {
                for (const file of matched) expect(compiled.cache?.entries[file]).toMatchObject({ kind: 'asset', size: 11 });
                for (const file of rejected) expect(compiled.cache?.entries[file]).toBeUndefined();
            } else expect(compiled).not.toHaveProperty('cache');
            expect(decode(browser.files['game.json'])).toBe(enabled);
            expect(decode(browser.files['scenes/opening.zerith'])).toBe(writer);
            expect(browser.projectFiles).toEqual(expect.arrayContaining([...matched, ...rejected]));
        }
        await writeFile(path.join(directory, 'game.json'), manifest);
        const disabled = await prepareWebGameArtifacts(directory);
        const compiled = JSON.parse(decode(disabled.files['zerith.content.json'])) as CompiledContentManifest;
        expect(compiled).not.toHaveProperty('voiceMatching');
        expect(compiled.assets.all.audio).toEqual([]);
        expect(compiled).toEqual(cli.compileGameContent(directory, { cachePolicy: 'hashed' }));
    });

    it('compiles and hashes the buffered browser export when project files change during preparation', async () => {
        const { directory, manifest, writer } = await mixedSourceFixture();
        const voiceMatching = { directory: 'assets/voices', extension: 'wav' };
        const voice = 'assets/voices/scene.opening/opening.hello.wav';
        const scene = 'scenes/opening.zerith';
        await writeFile(path.join(directory, 'game.json'), `\uFEFF${JSON.stringify({ ...(JSON.parse(manifest) as GameManifest), voiceMatching })}`);
        await mkdir(path.dirname(path.join(directory, voice)), { recursive: true });
        await writeFile(path.join(directory, voice), 'copied clip');
        native.afterBinaryRead = async file => {
            if (file.endsWith(scene)) await writeFile(file, 'scene changed\n: "Different" [lineId="changed"]');
            if (file.endsWith(voice)) await writeFile(file, 'changed clip');
        };

        const browser = await prepareWebGameArtifacts(directory);
        const compiled = JSON.parse(decode(browser.files['zerith.content.json'])) as CompiledContentManifest;
        expect(decode(browser.files[scene])).toBe(writer);
        expect(decode(browser.files[voice])).toBe('copied clip');
        expect(compiled.voiceMatching).toEqual({ ...voiceMatching, paths: [voice] });
        expect(compiled.cache?.entries[scene]?.hash).toBe(hashBytes(browser.files[scene]));
        expect(compiled.cache?.entries[voice]?.hash).toBe(hashBytes(browser.files[voice]));
        expect(await readFile(path.join(directory, voice), 'utf8')).toBe('changed clip');
        expect(await readFile(path.join(directory, scene), 'utf8')).toContain('Different');
    });

    it.skipIf(process.platform === 'win32')('refuses a literal backslash before export path normalization', async () => {
        const { directory } = await mixedSourceFixture();
        await writeFile(path.join(directory, 'assets', String.raw`voice\scene.opening\opening.hello.wav`), 'literal path');
        await expect(prepareWebGameArtifacts(directory)).rejects.toThrow('name containing a backslash');
        await expect(prepareWebGameArtifacts(directory, {}, { nativeProjectFiles: true })).rejects.toThrow('name containing a backslash');
    });

    it.each([false, true])('rejects invalid writer scenes with source locations before exporting (native references: %s)', async nativeProjectFiles => {
        const { directory } = await mixedSourceFixture();
        await writeFile(path.join(directory, 'scenes/opening.zerith'), 'scene opening\r\nunsupported text');
        native.invoke.mockClear();
        await expect(prepareWebGameArtifacts(directory, {}, { nativeProjectFiles })).rejects.toThrow('scenes/opening.zerith:2:1:');
        expect(native.invoke).not.toHaveBeenCalled();
        expect(await readdir(path.join(directory, 'scenes'))).toEqual(['ending.json', 'legacy.json', 'opening.zerith']);
    });

    for (const fixture of fixtures) {
        it(`writes complete ${fixture} browser folder artifacts without a download`, async () => {
            const game = fixturePath(fixture);
            const source = new MemoryDirectoryHandle('source');
            const parent = new MemoryDirectoryHandle('exports');
            vi.spyOn(browserFsAdapter, 'getDirectoryHandle').mockResolvedValue(source);
            const result = await exportGame(game, { browserFolder: { folderName: 'playable', parent }, download: false });
            const files: Record<string, Uint8Array> = {};
            async function collect(directory: MemoryDirectoryHandle, prefix = ''): Promise<void> {
                for (const [name, file] of directory.files) {
                    const contents = await file.getFile();
                    files[`${prefix}${name}`] = new Uint8Array(await contents.arrayBuffer());
                }
                for (const [name, child] of directory.directories) await collect(child, `${prefix}${name}/`);
            }
            await collect(parent.directories.get('playable')!);
            const prepared = await prepareWebGameArtifacts(game);
            expect(fileHashes(files)).toEqual(fileHashes(prepared.files));
            expect(result.outDirectory).toBe('exports/playable');
            expect(result.artifactManifest).toEqual(prepared.artifactManifest);
            await expect(exportGame(game, { browserFolder: { folderName: 'playable', parent } })).rejects.toThrow('exists');
        });
        it(`embeds all runtime chunks and complete ${fixture} content with CLI compiler parity`, async () => {
            const game = fixturePath(fixture);
            const prepared = await prepareWebGameArtifacts(game);
            const source = new URL('../../../../player/scripts/content-compiler.mjs', import.meta.url).href;
            const cli = await import(source) as { compileGameContent: (path: string) => unknown };
            const compiled = JSON.parse(decode(prepared.files['zerith.content.json'])) as { scenes: Record<string, { nextScenes?: string[] }> };
            expect(compiled).toEqual(cli.compileGameContent(game));
            expect(Object.values(compiled.scenes).some((scene) => scene.nextScenes?.length)).toBe(true);
            expect(prepared.projectFiles).toContain('game.json');
            expect(prepared.playerFileCount).toBeGreaterThan(1);
            expect(Object.keys(prepared.files).filter((path) => path.startsWith('zerith-player/'))).toHaveLength(prepared.playerFileCount - 1);
            expect(decode(prepared.files['index.html'])).toContain('./zerith-player/');
            expect(prepared.artifactManifest.fileHashes?.['zerith.content.json']).toMatch(/^[a-f0-9]{64}$/u);
            for (const projectFile of prepared.projectFiles) {
                expect(hashBytes(prepared.files[projectFile])).toBe(hashBytes(new Uint8Array(await readFile(path.join(game, projectFile)))));
            }

            native.desktop = true;
            native.binaryReads = [];
            const desktop = await exportGame(game, { outDir: 'C:/ゲーム export', zip: true });
            const call = native.invoke.mock.calls.at(-1) as [string, { request: { files: { bytes?: number[]; path: string; sourcePath?: string }[] } }];
            expect(call[0]).toBe('export_game');
            const hashes: Record<string, string> = {};
            for (const file of call[1].request.files) {
                if (file.sourcePath) {
                    expect(file.sourcePath.replaceAll('\\', '/')).toBe(`${game.replaceAll('\\', '/')}/${file.path}`);
                    expect(file.bytes).toBeUndefined();
                    hashes[file.path] = hashBytes(new Uint8Array(await readFile(file.sourcePath)));
                } else {
                    hashes[file.path] = hashBytes(new Uint8Array(file.bytes!));
                }
            }
            expect(native.binaryReads).toEqual([]);
            expect(hashes).toEqual(fileHashes(prepared.files));
            expect(desktop.artifactManifest).toEqual(prepared.artifactManifest);
            expect(desktop.outDirectory).toBe('C:/ゲーム export');
        });
    }

    it('downloads a playable browser ZIP with the same assembled files', async () => {
        const game = fixturePath('classic-vn-starter');
        let downloaded: Blob | undefined;
        vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
            downloaded = blob as Blob;
            return 'blob:export-test';
        });
        const link = { click: vi.fn(), download: '', href: '', remove: vi.fn(), style: { display: '' } };
        vi.stubGlobal('document', { body: { append: vi.fn() }, createElement: () => link });
        try {
            const result = await exportGameForBrowser(game, { zip: false, zipFile: '日本語 game.zip' });
            expect(link.click).toHaveBeenCalledOnce();
            expect(link.download).toBe('日本語 game.zip');
            expect(result.stderr).toContain('zip archives');
            const entries = unzipSync(new Uint8Array(await downloaded!.arrayBuffer()));
            const prepared = await prepareWebGameArtifacts(game);
            expect(fileHashes(entries)).toEqual(fileHashes(prepared.files));
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('honors host base paths and disables the compiled cache', async () => {
        const result = await prepareWebGameArtifacts(fixturePath('classic-vn-starter'), { base: '/games/my-game/', cachePolicy: 'none' });
        expect(decode(result.files['index.html'])).toContain('/games/my-game/zerith-player/');
        expect(decode(result.files['index.html'])).toContain('<meta name="zerith-base-url" content="/games/my-game/" />');
        expect(JSON.parse(decode(result.files['zerith.content.json']))).not.toHaveProperty('cache');
        await expect(prepareWebGameArtifacts(fixturePath('classic-vn-starter'), { base: 'javascript:alert(1)' })).rejects.toThrow('Export base');
    });

    it('escapes base URL attribute values without changing project files', async () => {
        const game = fixturePath('classic-vn-starter');
        const result = await prepareWebGameArtifacts(game, { base: '/games/a&b' });
        const index = decode(result.files['index.html']);
        expect(index).toContain('content="/games/a&amp;b/"');
        expect(index).toContain('/games/a&amp;b/zerith-player/');
        expect(hashBytes(result.files['game.json'])).toBe(hashBytes(new Uint8Array(await readFile(path.join(game, 'game.json')))));
    });

    it.each(['//other.test/game', String.raw`/games/\other`, '/games/?query=1', '/games/#fragment', 'https://', '/games/\u0000bad'])('rejects ambiguous or malformed export base %s', async base => {
        await expect(prepareWebGameArtifacts(fixturePath('classic-vn-starter'), { base })).rejects.toThrow('Export base');
    });

    it('omits private directories from browser, native references, and CLI public files', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'zerith-private-export-test-'));
        const out = await mkdtemp(path.join(tmpdir(), 'zerith-public-output-test-'));
        temporaryDirectories.push(directory, out);
        await writeFile(path.join(directory, 'game.json'), '{}');
        for (const folder of ['.dev_docs', 'assets/.dev_docs', '.git', 'node_modules']) {
            await mkdir(path.join(directory, folder), { recursive: true });
            await writeFile(path.join(directory, folder, 'private.txt'), 'do not copy');
        }
        await writeFile(path.join(directory, 'assets', 'public.txt'), 'public');
        const browser = await prepareWebGameArtifacts(directory);
        const desktop = await prepareWebGameArtifacts(directory, {}, { nativeProjectFiles: true });
        expect(browser.projectFiles).toEqual(['assets/public.txt', 'game.json']);
        expect(desktop.projectFiles).toEqual(browser.projectFiles);
        expect(desktop.nativeFiles.map((file) => file.path)).toEqual(browser.projectFiles);
        expect(Object.keys(browser.files).some((file) => file.includes('.dev_docs'))).toBe(false);
        const source = new URL('../../../../player/vite.config.ts', import.meta.url).href;
        const cli = await import(source) as { copyProjectPublicFiles: (game: string, out: string) => void };
        cli.copyProjectPublicFiles(directory, out);
        expect(await readdir(out)).toEqual(['assets', 'game.json']);
        expect(await readdir(path.join(out, 'assets'))).toEqual(['public.txt']);
        await writeFile(path.join(directory, 'game.json'), JSON.stringify({ scenes: { private: '/.dev_docs/private.txt' } }));
        await expect(prepareWebGameArtifacts(directory)).rejects.toThrow('Private project files');
        await expect(prepareWebGameArtifacts(directory, {}, { nativeProjectFiles: true })).rejects.toThrow('Private project files');
    });

    it('rejects runtime collisions and manifest references escaping the project before native writes', async () => {
        const directory = await mkdtemp(path.join(tmpdir(), 'zerith-export-test-'));
        temporaryDirectories.push(directory);
        await writeFile(path.join(directory, 'game.json'), '{}');
        await writeFile(path.join(directory, 'index.html'), 'existing project index');
        await expect(prepareWebGameArtifacts(directory)).rejects.toThrow('conflicts with player');
        await rm(path.join(directory, 'index.html'));
        await writeFile(path.join(directory, 'game.json'), JSON.stringify({ scenes: { escape: '../private.json' } }));
        native.desktop = true;
        native.invoke.mockClear();
        await expect(exportGame(directory)).rejects.toThrow('escapes its directory');
        expect(native.invoke).not.toHaveBeenCalled();
    });
});

function decode(bytes: Uint8Array): string {
    return new TextDecoder().decode(bytes);
}

function fileHashes(files: Record<string, Uint8Array>): Record<string, string> {
    return Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, hashBytes(bytes)]));
}


function fixturePath(name: string): string {
    return fileURLToPath(new URL(`../../../../../games/${name}`, import.meta.url));
}

function hashBytes(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
}

async function mixedSourceFixture(): Promise<{ directory: string; manifest: string; writer: string }> {
    const directory = await mkdtemp(path.join(tmpdir(), 'zerith-mixed-source-export-'));
    temporaryDirectories.push(directory);
    await mkdir(path.join(directory, 'scenes'));
    await mkdir(path.join(directory, 'assets'));
    const manifest = JSON.stringify({
        macros: 'macros.json', scenes: { ending: 'scenes/ending.json', legacy: 'scenes/legacy.json', opening: 'scenes/opening.zerith' },
        schemaVersion: 2, startScene: 'opening', title: 'Mixed source fixture',
    });
    const writer = '# Preserve this direction.\r\nscene opening\r\nnamespace scene.opening\r\ncall entrance\r\naria: "Hello 🐈" [lineId="opening.hello"]\r\njump ending\r\n';
    await writeFile(path.join(directory, 'game.json'), manifest);
    await writeFile(path.join(directory, 'scenes/opening.zerith'), writer);
    await writeFile(path.join(directory, 'scenes/ending.json'), JSON.stringify({ commands: [], custom: { keep: true }, localeNamespace: 'scene.ending', schemaVersion: 2 }));
    await writeFile(path.join(directory, 'scenes/legacy.json'), JSON.stringify([{ extension: true, speaker: 7, text: 'Legacy JSON remains lenient', type: 'dialogue' }]));
    await writeFile(path.join(directory, 'macros.json'), JSON.stringify({ entrance: [{ assetUrl: 'assets/bg.webp', type: 'background' }, { assetUrl: 'assets/chime.ogg', type: 'sfx' }] }));
    await writeFile(path.join(directory, 'assets/bg.webp'), new Uint8Array([1, 2]));
    await writeFile(path.join(directory, 'assets/chime.ogg'), new Uint8Array([3, 4]));
    return { directory, manifest, writer };
}
