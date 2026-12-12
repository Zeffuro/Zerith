#!/usr/bin/env node

import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { assertReleaseReady, createExportReceipt, EXPORT_RECEIPT_FILE, formatReleaseFinding } from '@zeffuro/zerith-core/utils/ReleaseReadiness';
import { zipSync } from 'fflate';
import { build } from 'vite';

import playerPackage from '../package.json' with { type: 'json' };
import { compileGameContent, writeCompiledContentManifest } from './content-compiler.mjs';
import { assertExportPaths, copyProjectPublicFiles, projectExportFiles } from './export-paths.mjs';

function parseArgs(argv) {
    let base;
    let cachePolicy;
    let check = false;
    let game;
    let outDir;
    let zip = false;
    let zipFile;

    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];

        if (arg === '--check') {
            check = true;
            continue;
        }

        if (arg === '--game' && argv[index + 1]) {
            game = argv[index + 1];
            index += 1;
            continue;
        }

        if (arg.startsWith('--game=')) {
            game = arg.slice('--game='.length);
            continue;
        }

        if (arg === '--outDir' && argv[index + 1]) {
            outDir = argv[index + 1];
            index += 1;
            continue;
        }

        if (arg.startsWith('--outDir=')) {
            outDir = arg.slice('--outDir='.length);
            continue;
        }

        if (arg === '--base' && argv[index + 1]) {
            base = argv[index + 1];
            index += 1;
            continue;
        }

        if (arg.startsWith('--base=')) {
            base = arg.slice('--base='.length);
            continue;
        }

        if (arg === '--cachePolicy' && argv[index + 1]) {
            cachePolicy = argv[index + 1];
            index += 1;
            continue;
        }

        if (arg.startsWith('--cachePolicy=')) {
            cachePolicy = arg.slice('--cachePolicy='.length);
            continue;
        }

        if (arg === '--zip') {
            zip = true;
            continue;
        }

        if (arg === '--zipFile' && argv[index + 1]) {
            zipFile = argv[index + 1];
            index += 1;
            continue;
        }

        if (arg.startsWith('--zipFile=')) {
            zipFile = arg.slice('--zipFile='.length);
        }
    }

    return { base, cachePolicy, check, game, outDir, zip, zipFile };
}

function toAbsolutePath(value, rootPath) {
    if (!value) {
        return undefined;
    }

    return path.isAbsolute(value) ? value : path.resolve(rootPath, value);
}

function assertGamePath(gamePath) {
    const manifestPath = path.join(gamePath, 'game.json');
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`Game path must contain a game.json manifest: ${manifestPath}`);
    }
}

function toZipEntryPath(rootDir, filePath) {
    const relativePath = path.relative(rootDir, filePath);
    return relativePath.split(path.sep).join('/');
}

function* outputFiles(rootDir, currentDir = rootDir) {
    const dirEntries = fs.readdirSync(currentDir, { withFileTypes: true });

    for (const entry of dirEntries) {
        if (['.dev_docs', '.git', 'node_modules'].includes(entry.name.toLowerCase())) continue;
        const fullPath = path.join(currentDir, entry.name);

        if (entry.isDirectory()) {
            yield* outputFiles(rootDir, fullPath);
            continue;
        }

        if (!entry.isFile()) {
            continue;
        }

        yield [toZipEntryPath(rootDir, fullPath), fullPath];
    }
}

function createZipArchive(zipEntries, zipPath) {
    const zipBuffer = zipSync(zipEntries, { level: 9 });
    fs.mkdirSync(path.dirname(zipPath), { recursive: true });
    fs.writeFileSync(zipPath, Buffer.from(zipBuffer));

}

async function writeExportReceipt(directory, readiness, target, projectFiles, zipEntries) {
    const hashes = Object.create(null);
    if (zipEntries) {
        for (const [file, bytes] of Object.entries(zipEntries)) {
            hashes[file] = { hash: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
        }
    } else {
        for (const [file, absolute] of outputFiles(directory)) {
            const digest = createHash('sha256');
            let size = 0;
            for await (const bytes of fs.createReadStream(absolute)) {
                digest.update(bytes);
                size += bytes.length;
            }
            hashes[file] = { hash: digest.digest('hex'), size };
        }
    }
    const receipt = createExportReceipt(readiness, target, projectFiles, hashes);
    const bytes = Buffer.from(`${JSON.stringify(receipt, undefined, 2)}\n`);
    fs.writeFileSync(path.join(directory, EXPORT_RECEIPT_FILE), bytes, { flag: 'wx' });
    if (zipEntries) zipEntries[EXPORT_RECEIPT_FILE] = bytes;
}

async function run() {
    const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const repoRoot = path.resolve(packageRoot, '..', '..');
    const invocationRoot = process.env.INIT_CWD
        ? path.resolve(process.env.INIT_CWD)
        : process.cwd();
    const args = parseArgs(process.argv.slice(2));
    const defaultGameRoot = fs.existsSync(path.join(repoRoot, 'games', 'classic-vn-starter', 'game.json'))
        ? repoRoot
        : invocationRoot;
    const gamePath = resolveGamePath(args.game ?? 'games/classic-vn-starter', {
        fallbackRoot: defaultGameRoot,
        invocationRoot,
        preferInvocationRoot: Boolean(args.game),
        repoRoot,
    });

    if (!gamePath) {
        throw new Error('Missing --game value. Example: --game=games/classic-vn-starter');
    }

    assertGamePath(gamePath);
    const gameName = path.basename(gamePath);
    const outputPath = toAbsolutePath(args.outDir, invocationRoot)
        ?? path.resolve(invocationRoot, 'dist', gameName);
    const base = args.base ?? './';
    const zipPath = toAbsolutePath(args.zipFile, invocationRoot)
        ?? `${outputPath}.zip`;

    if (!args.check) assertExportPaths(gamePath, outputPath, args.zip ? zipPath : undefined);
    const cachePolicy = args.cachePolicy ?? 'hashed';
    const sourceInventory = Array.from(projectExportFiles(gamePath), ({ relative }) => relative);
    let readiness;
    const onReleaseCheck = report => { readiness = report; };
    compileGameContent(gamePath, { cachePolicy: 'none', projectFiles: sourceInventory, onReleaseCheck });
    if (args.check) process.stdout.write(`${JSON.stringify(readiness, undefined, 2)}\n`);
    assertReleaseReady(readiness);
    if (args.check) return;

    process.env.ZERITH_GAME_DIR = gamePath;
    process.env.ZERITH_OUT_DIR = outputPath;
    process.env.ZERITH_BASE = base;
    process.env.ZERITH_COPY_PROJECT = 'cli';

    await build({
        configFile: path.resolve(packageRoot, 'vite.config.ts'),
        mode: 'production',
    });

    const projectFiles = copyProjectPublicFiles(gamePath, outputPath);
    const { artifactPath, compiled } = writeCompiledContentManifest(outputPath, outputPath, {
        cachePolicy,
        onReleaseCheck,
        projectFiles,
    });
    assertReleaseReady(readiness);
    const zipEntries = args.zip
        ? Object.fromEntries(Array.from(outputFiles(outputPath), ([file, absolute]) => [file, fs.readFileSync(absolute)]))
        : undefined;
    await writeExportReceipt(outputPath, readiness, { base, cachePolicy, playerVersion: playerPackage.version, profile: 'cli-web' }, projectFiles, zipEntries);
    for (const finding of readiness.findings) process.stderr.write(`${formatReleaseFinding(finding)}\n`);

    process.stdout.write(`Built game from ${gamePath} to ${outputPath} (base: ${base})\n`);
    process.stdout.write(`Compiled content manifest at ${artifactPath}\n`);
    process.stdout.write(`Included export receipt: ${EXPORT_RECEIPT_FILE}\n`);
    process.stdout.write(`Compiled content cache: ${compiled.cache ? 'hashed local files' : 'disabled'}\n`);

    if (zipEntries) {
        createZipArchive(zipEntries, zipPath);
        process.stdout.write(`Created zip archive at ${zipPath}\n`);
    }
}

function resolveGamePath(value, { fallbackRoot, invocationRoot, preferInvocationRoot, repoRoot }) {
    if (!value) {
        return undefined;
    }

    if (path.isAbsolute(value)) {
        return value;
    }

    const roots = preferInvocationRoot
        ? [invocationRoot, repoRoot]
        : [fallbackRoot, invocationRoot, repoRoot];
    for (const rootPath of roots) {
        const candidate = path.resolve(rootPath, value);
        if (fs.existsSync(path.join(candidate, 'game.json'))) {
            return candidate;
        }
    }

    return path.resolve(preferInvocationRoot ? invocationRoot : fallbackRoot, value);
}

run().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
});

