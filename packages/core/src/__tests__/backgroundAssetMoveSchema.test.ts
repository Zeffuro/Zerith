import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import type { BackgroundAssetMove, CompiledContentManifest, Script } from '../types';

import { GameManifestSchema } from '../schemas';
import { collectReleaseReadiness } from '../utils/ReleaseReadiness';
import { sha256Bytes } from '../utils/sha256';

const move: BackgroundAssetMove = {
    commandIndex: 0,
    from: '/assets/bg/old.webp',
    scene: 'opening',
    sha256: 'a'.repeat(64),
    to: '/assets/bg/new.webp',
    version: 1,
};
const later: BackgroundAssetMove = { ...move, commandIndex: 2, version: 2 };

describe('background asset move record', () => {
    it('accepts both record versions and keeps projects without a record compatible', () => {
        expect(GameManifestSchema.parse({ backgroundAssetMove: move }).backgroundAssetMove).toEqual(move);
        expect(GameManifestSchema.parse({ backgroundAssetMove: later }).backgroundAssetMove).toEqual(later);
        expect(GameManifestSchema.parse({}).backgroundAssetMove).toBeUndefined();
    });

    it.each([
        { commandIndex: -1 },
        { commandIndex: 1 },
        { to: '/assets/bg/%2e%2e/new.webp' },
        { to: '/assets/../new.webp' },
        { to: '/assets/bg/OLD.webp' },
        { to: '/assets/bg/new.jpg' },
        { from: 'https://example.com/old.webp' },
        { sha256: 'bad' },
        { version: 2 },
        { commandIndex: -1, version: 2 },
        { commandIndex: 1.5, version: 2 },
        { commandIndex: 50_000, version: 2 },
        { commandIndex: 1, version: 3 },
        { unknown: true },
    ])('rejects an invalid record with %j', patch => {
        expect(GameManifestSchema.safeParse({ backgroundAssetMove: { ...move, ...patch } }).success).toBe(false);
    });

    it('requires the authored command and keeps the previous path unoccupied in an export', () => {
        const dependencies = { audio: [], audiosheets: [], spritesheets: [], textures: [] };
        const compiled: CompiledContentManifest = {
            $schema: 'zerith/compiled-content',
            assets: { all: dependencies, byScene: {}, global: dependencies },
            compilerVersion: 1,
            scenes: {},
            source: {},
        };
        const project: { backgroundAssetMove: BackgroundAssetMove; startScene: string } = { backgroundAssetMove: move, startScene: 'opening' };
        const check = (opening: Script, inventory: string[], manifest = project, extra: Record<string, Script> = {}, macros: Record<string, Script> = {}) =>
            collectReleaseReadiness(manifest, { opening, ...extra }, compiled, inventory, { locales: {}, macros })
            .findings.filter(finding => finding.source === 'game.json#backgroundAssetMove').map(finding => finding.message);
        const opening = [{ assetUrl: move.to, type: 'background' }];
        expect(check(opening, [move.to.slice(1)])).toEqual([]);
        expect(check(opening, [move.to.slice(1), 'assets/bg/OLD.webp'])).toEqual(['The previous background path is occupied.']);
        expect(check(opening, [])).toEqual(['The renamed background file is missing.']);
        expect(check([{ assetUrl: move.from, type: 'background' }], [])).toEqual(['The recorded command must use the renamed background.']);
        expect(check(opening, [move.to.slice(1)], project, { other: [] })).toEqual(['Background save migration requires a single-scene project.']);
        const localized = { ...project, localization: { profiles: { fr: { images: { 'assets/bg/OLD.webp': '/assets/translated.webp' } } } } };
        expect(check(opening, [move.to.slice(1), 'assets/translated.webp'], localized)).toEqual(['The background move has an invalid localized image mapping.']);
        const rekeyed = { ...project, localization: { profiles: { fr: { images: { [move.to]: '/assets/translated.webp' } } } } };
        expect(check(opening, [move.to.slice(1), 'assets/translated.webp'], rekeyed)).toEqual([]);
        expect(check(opening, [move.to.slice(1)], rekeyed)).toEqual(['A localized background file for the move is missing.']);
        const laterProject = { ...project, backgroundAssetMove: later };
        const before = [{ assetUrl: '/assets/bg/earlier.webp', type: 'background' }, { text: 'Before', type: 'dialogue' }];
        expect(check([...before, ...opening], [later.to.slice(1)], laterProject)).toEqual([]);
        const laterInAnotherScene = { ...laterProject, backgroundAssetMove: { ...later, scene: 'other' } };
        expect(check([], [later.to.slice(1)], laterInAnotherScene, { other: [...before, ...opening] })).toEqual([]);
        expect(check(opening, [later.to.slice(1)], laterProject)).toEqual(['The recorded command must use the renamed background.']);
        const macros = { revisit: [{ options: [{ commands: [{ to: 'opening', type: 'jump' }], text: 'Again' }], type: 'choice' }] };
        expect(check([...before, ...opening, { name: 'revisit', type: 'call' }], [later.to.slice(1)], laterProject, {}, macros)).toEqual([]);
        expect(check([...before, ...opening], [later.to.slice(1)], laterProject, {}, { $example: macros.revisit })).toEqual([]);
        expect(check([...opening, { label: 'again', type: 'goto' }], [move.to.slice(1)], project, {}, macros)).toEqual([]);
    });

    it('hashes binary artwork using the same SHA-256 as the exporter', () => {
        const bytes = Uint8Array.from({ length: 128 }, (_, index) => index + 128);
        expect(sha256Bytes(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
    });
});
