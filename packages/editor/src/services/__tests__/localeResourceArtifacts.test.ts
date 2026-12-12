/// <reference types="node" />
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@zeffuro/zerith-core', async () => import('../../../../core/src/utils/ContentCompiler'));
vi.mock('../runtime/runtimeEnvironment', () => ({ isTauriRuntime: () => false }));
vi.mock('../fs', () => ({
    fsReadBinaryFile: async (file: string) => new Uint8Array(await readFile(file)),
    fsReadDirectory: async (file: string) => { const entries = await readdir(file, { withFileTypes: true }); return entries.map(entry => ({ isDirectory: entry.isDirectory(), isFile: entry.isFile(), isSymlink: entry.isSymbolicLink(), name: entry.name })); },
    fsReadTextFile: (file: string) => readFile(file, 'utf8'),
}));

import { localeResourceReferences } from '../referenceScanner/localeResources';
import { prepareWebGameArtifacts } from '../webGameArtifacts';

let directory: string | undefined;
afterEach(async () => { if (directory) { await rm(directory, { force: true, recursive: true }); directory = undefined; } });

it('retains profile fonts/images/audio through editor descriptor hydration and the CLI compiler with exact manifest paths', async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'zerith-locale-resources-'));
    await mkdir(path.join(directory, 'assets'));
    const profiles = { fr: { font: { assetUrl: 'assets/fr.woff2', family: 'French' }, images: { 'assets/source.png': 'assets/fr.png' },
        voices: { ns: { line: { assetUrl: 'assets/voice.json', cue: 'one' } } } } };
    const manifest = { localization: { profiles }, scenes: { A: [{ lineId: 'line', speaker: '', text: 'Source', type: 'dialogue' }] }, startScene: 'A' };
    const source = JSON.stringify(manifest);
    await writeFile(path.join(directory, 'game.json'), source);
    for (const file of ['fr.woff2', 'fr.png', 'voice.ogg']) await writeFile(path.join(directory, 'assets', file), new Uint8Array([1, 2, 3]));
    await writeFile(path.join(directory, 'assets/voice.json'), JSON.stringify({ cues: { one: { duration: 1, start: 0 } }, source: 'voice.ogg' }));
    const prepared = await prepareWebGameArtifacts(directory);
    const compiled = JSON.parse(new TextDecoder().decode(prepared.files['zerith.content.json'])) as { assets: { all: { fonts: string[] } }; cache: { entries: Record<string, unknown> } };
    const compiler = await import(new URL('../../../../player/scripts/content-compiler.mjs', import.meta.url).href) as { compileGameContent: (path: string) => unknown };
    expect(compiled).toEqual(compiler.compileGameContent(directory));
    expect(compiled.assets.all.fonts).toEqual(['assets/fr.woff2']);
    for (const file of ['fr.woff2', 'fr.png', 'voice.ogg', 'voice.json']) {
        expect(compiled.cache.entries).toHaveProperty(`assets/${file}`);
        expect(prepared.files).toHaveProperty(`assets/${file}`);
    }
    expect(await readFile(path.join(directory, 'game.json'), 'utf8')).toBe(source);
    await rm(path.join(directory, 'assets/fr.woff2'));
    await expect(prepareWebGameArtifacts(directory)).rejects.toThrow('Locale resource is unavailable: assets/fr.woff2');
    expect(() => compiler.compileGameContent(directory!)).toThrow('Locale resource is unavailable: assets/fr.woff2');
    await writeFile(path.join(directory, 'assets/fr.woff2'), new Uint8Array([1]));
    await rm(path.join(directory, 'assets/voice.ogg'));
    await expect(prepareWebGameArtifacts(directory)).rejects.toThrow('Locale resource is unavailable: assets/voice.ogg');
    expect(() => compiler.compileGameContent(directory!)).toThrow('Locale resource is unavailable: assets/voice.ogg');
    await writeFile(path.join(directory, 'assets/voice.json'), '{');
    const descriptorError = 'game.json#localization.profiles: Locale voice descriptor is unavailable or invalid: assets/voice.json';
    await expect(prepareWebGameArtifacts(directory)).rejects.toThrow(descriptorError);
    expect(() => compiler.compileGameContent(directory!)).toThrow(descriptorError);
    expect(localeResourceReferences(manifest)).toEqual([
        { path: ['localization', 'profiles', 'fr', 'font', 'assetUrl'], url: 'assets/fr.woff2' },
        { path: ['localization', 'profiles', 'fr', 'images', 'assets/source.png'], url: 'assets/fr.png' },
        { cue: 'one', path: ['localization', 'profiles', 'fr', 'voices', 'ns', 'line', 'assetUrl'], url: 'assets/voice.json' },
    ]);
});
