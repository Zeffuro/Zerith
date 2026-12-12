import { describe, expect, it, vi } from 'vitest';

import { prepareAssetRefactorPreview } from '../assetRefactorPreview';

const root = '/project';
const oldAssetUrl = '/assets/bg/old.webp';
const newAssetUrl = '/assets/new/renamed.webp';
const manifest = {
    localization: { defaultLocale: 'en', locales: { en: '/en.json' }, profiles: { en: { images: { '/assets/bg/other.webp': oldAssetUrl } } } },
    macros: '/macros.json',
    scenes: { first: '/scenes/first.zerith', second: '/scenes/second.json' },
    startScene: 'first',
};
const writer = `scene first\r\ncommand { "type": "background", "assetUrl": "${oldAssetUrl}" } # keep\r\n: "Hello" [lineId="first.hello"]\r\n`;

function fixture(overrides: Record<string, string> = {}) {
    return savedFiles({
        'assets/bg/old.webp': 'original bytes',
        'assets/bg/ui.sheet.json': '{"format": "grid", "source": "old.webp"}',
        'assets/new/keep.webp': '',
        'en.json': '{ "namespaces": {} }',
        'game.json': JSON.stringify(manifest, undefined, 2),
        'macros.json': `{ "populate": [{"type":"background","assetUrl":"assets/bg/old.webp"}] }`,
        'scenes/first.zerith': writer,
        'scenes/second.json': `{"commands":[{"type":"background","assetUrl":"${oldAssetUrl}"}]}`,
        ...overrides,
    });
}

function savedFiles(files: Record<string, string>) {
    return {
        files,
        readDirectory: vi.fn((directory: string) => {
            const prefix = directory.slice(root.length + 1);
            const seen = new Map<string, { isDirectory: boolean; isFile: boolean; isSymlink: boolean; name: string }>();
            for (const path of Object.keys(files)) {
                if (prefix && !path.startsWith(`${prefix}/`)) continue;
                const [name, child] = (prefix ? path.slice(prefix.length + 1) : path).split('/');
                seen.set(name, { isDirectory: child !== undefined, isFile: child === undefined, isSymlink: false, name });
            }
            return Promise.resolve([...seen.values()]);
        }),
        readText: vi.fn((path: string) => Promise.resolve(files[path.slice(root.length + 1)])),
    };
}

const request = { newAssetUrl, oldAssetUrl, projectPath: root };

describe('saved asset move preview', () => {
    it('plans exact Writer, JSON, macro, descriptor and localized resource edits', async () => {
        const data = fixture();
        const saved = { ...data.files };
        const plan = await prepareAssetRefactorPreview(request, data);
        expect(plan.referenceCount).toBe(5);
        expect(plan.files.map(file => file.filePath)).toEqual([
            '/project/assets/bg/ui.sheet.json', '/project/game.json', '/project/macros.json', '/project/scenes/first.zerith', '/project/scenes/second.json',
        ]);
        expect(plan.files[0].after).toBe('{"format": "grid", "source": "../new/renamed.webp"}');
        expect(plan.files[3].after).toBe(writer.replace(oldAssetUrl, newAssetUrl));
        expect(plan.files[2].after).toBe(saved['macros.json'].replace(oldAssetUrl.slice(1), newAssetUrl.slice(1)));
        expect(data.files).toEqual(saved);
    });

    it('allows Apply only when the sole edited document is exclusively engine configuration', async () => {
        const asset = '/assets/bg/button.webp';
        const player = { buttonArt: { settings: asset.slice(1) } };
        const overrides = { 'assets/bg/button.webp': 'art', 'engine.config.json': JSON.stringify({ player }) };
        const move = { ...request, oldAssetUrl: asset };
        const button = await prepareAssetRefactorPreview(move, fixture(overrides));
        expect(button.buttonArtOnly).toBe(true);

        const dualOwner = fixture({
            ...overrides,
            'engine.config.json': JSON.stringify({ commands: [{ assetUrl: asset, type: 'background' }], player }),
            'game.json': JSON.stringify({ ...manifest, scenes: { ...manifest.scenes, dual: '/engine.config.json' } }),
        });
        const preview = await prepareAssetRefactorPreview(move, dualOwner);
        expect(preview.files).toHaveLength(1);
        expect(preview.referenceCount).toBe(2);
        expect(preview.buttonArtOnly).toBe(false);
    });

    it.each([
        ['/assets/bg/old.webp', 'third-party.json'],
        ['/assets/unused/../bg/old.webp', 'third-party.json'],
        ['/assets/bg/old.webp?cache=1', 'third-party.json'],
        ['/assets/bg/%6Fld.webp', 'third-party.json'],
        ['//assets/bg/old.webp', 'third-party.json'],
    ])('refuses an unmanaged or aliased reference %s', async (assetUrl, path) => {
        const data = fixture({ [path]: JSON.stringify({ image: assetUrl }) });
        await expect(prepareAssetRefactorPreview(request, data)).rejects.toThrow('Cannot verify ownership');
    });

    it('rejects destination collisions, stale ownership, and edits to saved input during the read', async () => {
        await expect(prepareAssetRefactorPreview(request, fixture({ 'assets/new/RENAMED.webp': '' }))).rejects.toThrow('already exists');
        await expect(prepareAssetRefactorPreview({ ...request, isCurrent: () => false }, fixture())).rejects.toThrow('drafts changed');
        const data = fixture();
        let reads = 0;
        data.readText.mockImplementation(path => {
            const text = data.files[path.slice(root.length + 1)];
            return Promise.resolve(path.endsWith('game.json') && ++reads > 1 ? `${text}\n` : text);
        });
        await expect(prepareAssetRefactorPreview(request, data)).rejects.toThrow('Saved source changed');
    });

    it('rejects implicit voice paths and projects that declare runtime plugins', async () => {
        const voices = fixture({ 'game.json': JSON.stringify({ ...manifest, voiceMatching: { directory: '/assets/bg', extension: 'webp' } }) });
        await expect(prepareAssetRefactorPreview(request, voices)).rejects.toThrow('Automatic voice matching');
        const plugins = fixture({ 'game.json': JSON.stringify({ ...manifest, runtimePlugins: ['custom'] }) });
        await expect(prepareAssetRefactorPreview(request, plugins)).rejects.toThrow('runtime plugins');
    });

    it('refuses a path used as a locale selector key and notices a newly occupied destination', async () => {
        const localized = fixture({
            'game.json': JSON.stringify({ ...manifest, localization: { profiles: { en: { images: { [oldAssetUrl]: '/assets/bg/local.webp' } } } } }),
        });
        await expect(prepareAssetRefactorPreview(request, localized)).rejects.toThrow('uses this asset path as a key');
        const data = fixture();
        data.readText.mockImplementation(path => {
            data.files['assets/new/renamed.webp'] = 'another writer';
            return Promise.resolve(data.files[path.slice(root.length + 1)]);
        });
        await expect(prepareAssetRefactorPreview(request, data)).rejects.toThrow('project inventory changed');
    });

    it('refuses ambiguous bare command paths and directory moves of descriptor files', async () => {
        const bare = fixture({ 'scenes/first.zerith': writer.replace(oldAssetUrl, 'bg/old.webp') });
        await expect(prepareAssetRefactorPreview(request, bare)).rejects.toThrow('Cannot verify ownership');
        await expect(prepareAssetRefactorPreview({
            ...request, newAssetUrl: '/assets/new/ui.sheet.json', oldAssetUrl: '/assets/bg/ui.sheet.json',
        }, fixture())).rejects.toThrow('directory-dependent references');
        const descriptor = fixture({ 'assets/bg/ui.sheet.json': '{"format":"grid","source":"assets/bg/old.webp"}' });
        await expect(prepareAssetRefactorPreview(request, descriptor)).rejects.toThrow('Cannot verify ownership');
    });

    it('excludes private transaction staging and blocks preview and export inventory while a move is active', async () => {
        const staged = fixture({ '.zerith-asset-refactor/staging/journal.json': 'private transaction data' });
        const plan = await prepareAssetRefactorPreview(request, staged);
        expect(plan.inputs.map(entry => entry.path)).not.toContain('.zerith-asset-refactor/staging/journal.json');
        const active = fixture({ '.zerith-asset-refactor/active/journal.json': 'private transaction data' });
        await expect(prepareAssetRefactorPreview(request, active)).rejects.toThrow('Recover the interrupted asset move');
    });
});

const openingManifest = { scenes: { first: '/scenes/first.zerith' }, startScene: 'first' };
const openingManifestText = '{\r\n\t"startScene": "first",\r\n\t"scenes": {\r\n\t\t"first": "/scenes/first.zerith"\r\n\t}\r\n}\r\n';
const sha256 = 'a'.repeat(64);
const openingMove = { commandIndex: 0, from: oldAssetUrl, scene: 'first', sha256, to: newAssetUrl, version: 1 };

function openingFixture(overrides: Record<string, string> = {}) {
    return savedFiles({
        'assets/bg/old.webp': 'original bytes',
        'assets/new/keep.webp': '',
        'game.json': openingManifestText,
        'scenes/first.zerith': writer,
        ...overrides,
    });
}

describe('saved Writer background move', () => {
    it('previews the exact Writer edit and a single CRLF manifest insertion with the source digest', async () => {
        const data = openingFixture();
        const saved = { ...data.files };
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 32 * 1024 * 1024 }));
        const preview = await prepareAssetRefactorPreview({ ...request, hashSource }, data);
        expect(hashSource).toHaveBeenCalledExactlyOnceWith('assets/bg/old.webp');
        expect(preview.backgroundMove).toEqual(openingMove);
        expect(preview.referenceCount).toBe(1);
        expect(preview.buttonArtOnly).toBe(false);
        expect(preview.files.map(file => file.relativePath)).toEqual(['scenes/first.zerith', 'game.json']);
        expect(preview.files[0].after).toBe(writer.replace(oldAssetUrl, newAssetUrl));
        const inserted = `,\r\n\t"backgroundAssetMove": {\r\n\t\t"commandIndex": 0,\r\n\t\t"from": "${oldAssetUrl}",\r\n\t\t"scene": "first",\r\n\t\t"sha256": "${sha256}",\r\n\t\t"to": "${newAssetUrl}",\r\n\t\t"version": 1\r\n\t}`;
        const offset = openingManifestText.lastIndexOf('\r\n}');
        const game = preview.files[1];
        expect(game.edits).toEqual([{ after: inserted, before: '', end: offset, start: offset }]);
        expect(game.after).toBe(openingManifestText.slice(0, offset) + inserted + openingManifestText.slice(offset));
        expect(JSON.parse(game.after)).toEqual({ ...openingManifest, backgroundAssetMove: openingMove });
        expect(preview.inputs).toContainEqual({ content: openingManifestText, path: 'game.json' });
        expect(data.files).toEqual(saved);
    });

    it('preserves compact manifests and stays read-only when the host provides no hasher', async () => {
        const manifestText = `  ${JSON.stringify(openingManifest)}\n`;
        const data = openingFixture({ 'game.json': manifestText });
        const readOnly = await prepareAssetRefactorPreview(request, data);
        expect(readOnly.backgroundMove).toBeUndefined();
        expect(readOnly.files.map(file => file.relativePath)).toEqual(['scenes/first.zerith']);
        const plan = await prepareAssetRefactorPreview({ ...request, hashSource: () => Promise.resolve({ hash: sha256, size: 1 }) }, data);
        expect(plan.files[1].after).toBe(`${manifestText.slice(0, -2)},"backgroundAssetMove":${JSON.stringify(openingMove)}}\n`);
    });

    it('rekeys each exact localized image while preserving its target and manifest formatting', async () => {
        const localization = { profiles: { en: { images: { [oldAssetUrl]: '/assets/bg/en.webp' } }, fr: { images: { [oldAssetUrl]: '/assets/bg/fr.webp' } } } };
        const original = JSON.stringify({ ...openingManifest, localization }, undefined, '\t').replaceAll('\n', '\r\n') + '\r\n';
        const data = openingFixture({ 'game.json': original });
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        const plan = await prepareAssetRefactorPreview({ ...request, hashSource }, data);
        expect(plan.referenceCount).toBe(3);
        expect(plan.backgroundMove).toEqual(openingMove);
        const manifest = plan.files[1];
        const edits = manifest.edits.slice(0, -1);
        expect(edits.map(({ after, before }) => ({ after, before }))).toEqual(Array.from({ length: 2 }, () => ({
            after: JSON.stringify(newAssetUrl), before: JSON.stringify(oldAssetUrl),
        })));
        expect(JSON.parse(manifest.after)).toMatchObject({ localization: { profiles: {
            en: { images: { [newAssetUrl]: '/assets/bg/en.webp' } }, fr: { images: { [newAssetUrl]: '/assets/bg/fr.webp' } },
        } } });
        expect(manifest.after.replaceAll('\r\n', '')).not.toContain('\n');
    });

    it('moves a localized target by editing only its manifest value and checking the file hash', async () => {
        const localized = '/assets/bg/fr.webp';
        const localization = { profiles: { fr: { images: { [oldAssetUrl]: localized } } } };
        const manifest = JSON.stringify({ ...openingManifest, localization });
        const data = openingFixture({ 'assets/bg/fr.webp': 'French bytes', 'game.json': manifest });
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        const plan = await prepareAssetRefactorPreview({ ...request, hashSource, oldAssetUrl: localized }, data);
        expect(hashSource).toHaveBeenCalledExactlyOnceWith('assets/bg/fr.webp');
        expect(plan.backgroundMove).toBeUndefined();
        expect(plan.localizedBackgroundSha256).toBe(sha256);
        expect(plan.referenceCount).toBe(1);
        expect(plan.files.map(file => file.relativePath)).toEqual(['game.json']);
        expect(plan.files[0].after).toBe(manifest.replace(localized, newAssetUrl));
        expect(data.files['scenes/first.zerith']).toBe(writer);
    });

    it('rejects a destination key collision before hashing even when the file is absent', async () => {
        const localization = { profiles: { fr: { images: { [newAssetUrl]: '/assets/bg/fr-existing.webp', [oldAssetUrl]: '/assets/bg/fr.webp' } } } };
        const data = openingFixture({ 'game.json': JSON.stringify({ ...openingManifest, localization }) });
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        await expect(prepareAssetRefactorPreview({ ...request, hashSource }, data)).rejects.toThrow('Cannot safely move');
        expect(hashSource).not.toHaveBeenCalled();
    });

    it('records the top-level command index of a later background and edits only its exact quoted token', async () => {
        const oldToken = String.raw`"/assets/bg/\u006fld.webp"`;
        const earlier = 'scene first\r\n# Keep this note 🐈\r\n: "Earlier"\r\nif enabled == true:\r\n  : "Nested"\r\n\r\n';
        const scene = writer.replace('scene first\r\n', earlier).replace(JSON.stringify(oldAssetUrl), oldToken);
        const data = openingFixture({ 'scenes/first.zerith': scene });
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        const preview = await prepareAssetRefactorPreview({ ...request, hashSource }, data);

        const laterMove = { ...openingMove, commandIndex: 2, version: 2 };
        expect(hashSource).toHaveBeenCalledExactlyOnceWith('assets/bg/old.webp');
        expect(preview.backgroundMove).toEqual(laterMove);
        expect(preview.referenceCount).toBe(1);
        expect(preview.files.map(file => file.relativePath)).toEqual(['scenes/first.zerith', 'game.json']);
        const start = scene.indexOf(oldToken);
        expect(preview.files[0].edits).toEqual([{ after: JSON.stringify(newAssetUrl), before: oldToken, end: start + oldToken.length, start }]);
        expect(preview.files[0].after).toBe(scene.replace(oldToken, JSON.stringify(newAssetUrl)));
        expect(JSON.parse(preview.files[1].after)).toEqual({ ...openingManifest, backgroundAssetMove: laterMove });
        expect(preview.inputs).toContainEqual({ content: scene, path: 'scenes/first.zerith' });
        expect(data.files['scenes/first.zerith']).toBe(scene);
    });

    it('refuses a duplicate asset token on a later background command', async () => {
        const scene = writer.replace('scene first\r\n', 'scene first\r\n: "Earlier"\r\n')
            .replace('"assetUrl":', '"assetUrl": "/assets/bg/other.webp", "assetUrl":');
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        await expect(prepareAssetRefactorPreview({ ...request, hashSource }, openingFixture({ 'scenes/first.zerith': scene })))
            .rejects.toThrow('Ambiguous source tokens at [1,"assetUrl"].');
        expect(hashSource).not.toHaveBeenCalled();
    });

    it('keeps multiple background references preview-only', async () => {
        const scene = `${writer}command {"type": "background", "assetUrl": "${oldAssetUrl}"}\r\n`;
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        const plan = await prepareAssetRefactorPreview({ ...request, hashSource }, openingFixture({ 'scenes/first.zerith': scene }));
        expect(plan.referenceCount).toBe(2);
        expect(plan.backgroundMove).toBeUndefined();
        expect(hashSource).not.toHaveBeenCalled();
    });

    it('still applies an opening background move when the story uses goto', async () => {
        const scene = `${writer}label repeat\r\ngoto repeat\r\n`;
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        const plan = await prepareAssetRefactorPreview({ ...request, hashSource }, openingFixture({ 'scenes/first.zerith': scene }));
        expect(plan.backgroundMove).toEqual(openingMove);
        expect(hashSource).toHaveBeenCalledExactlyOnceWith('assets/bg/old.webp');
    });

    const laterScene = writer.replace('scene first\r\n', 'scene first\r\nlabel repeat\r\n: "Earlier"\r\n');

    it.each([
        ['a nested Writer goto', {
            'scenes/first.zerith': `${laterScene}if enabled == true:\r\n  goto repeat\r\n`,
        }],
        ['a jump in an external macro', {
            'game.json': JSON.stringify({ ...openingManifest, macros: '/macros.json' }),
            'macros.json': JSON.stringify({ repeat: [{ to: 'first', type: 'jump' }] }),
            'scenes/first.zerith': `${laterScene}call repeat\r\n`,
        }],
        ['a nested goto in an embedded macro', {
            'game.json': JSON.stringify({ ...openingManifest, macros: {
                repeat: [{ commands: [{ label: 'repeat', type: 'goto' }], type: 'block' }],
            } }),
            'scenes/first.zerith': `${laterScene}call repeat\r\n`,
        }],
        ['a jump to a different scene', {
            'game.json': JSON.stringify({ ...openingManifest, scenes: { entry: '/scenes/entry.zerith', first: '/scenes/first.zerith' }, startScene: 'entry' }),
            'scenes/entry.zerith': 'scene entry\r\n: "Other scene"\r\njump first\r\n',
            'scenes/first.zerith': `${laterScene}jump entry\r\n`,
        }],
    ])('plans a later move with %s', async (_label, overrides) => {
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        const plan = await prepareAssetRefactorPreview({ ...request, hashSource }, openingFixture(overrides));
        expect(hashSource).toHaveBeenCalledExactlyOnceWith('assets/bg/old.webp');
        expect(plan.backgroundMove).toEqual({ ...openingMove, commandIndex: 2, version: 2 });
        expect(plan.files.map(file => file.relativePath)).toEqual(['scenes/first.zerith', 'game.json']);
    });

    it.each([
        ['multiple scenes', {
            'game.json': JSON.stringify({ ...openingManifest, scenes: { first: '/scenes/first.zerith', second: '/scenes/second.json' } }),
            'scenes/second.json': '[]',
        }],
        ['a nested background', { 'scenes/first.zerith': writer.replace('scene first\r\n', 'scene first\r\nif enabled == true:\r\n  ') }],
        ['a later background with a repeated command type', {
            'scenes/first.zerith': writer.replace('scene first\r\n', 'scene first\r\n: "Earlier"\r\n')
                .replace('"type": "background"', '"type": null, "type": "background"'),
        }],
        ['a rootless background URL', { 'scenes/first.zerith': writer.replace(oldAssetUrl, oldAssetUrl.slice(1)) }],
        ['another authored use of the old URL', { 'scenes/first.zerith': `${writer}: "See ${oldAssetUrl} for details"\r\n` }],
        ['an authored alias recognized by Player', { 'scenes/first.zerith': `${writer}: "/ASSETS/bg/old.webp"\r\n` }],
        ['the old URL embedded in an unused macro name', {
            'game.json': JSON.stringify({ ...openingManifest, macros: '/macros.json' }),
            'macros.json': JSON.stringify({ [`Reference ${oldAssetUrl}`]: [] }),
        }],
        ['a single scene that does not match the default start', { 'game.json': JSON.stringify({ scenes: openingManifest.scenes }) }],
        ['an unsupported manifest schema version', { 'game.json': JSON.stringify({ ...openingManifest, schemaVersion: 3 }) }],
        ['a destination locale alias', { 'game.json': JSON.stringify({
            ...openingManifest,
            localization: { profiles: { en: { images: { 'assets/new/%72enamed.webp': '/assets/bg/other.webp' } } } },
        }) }],
        ['a prior move', { 'game.json': JSON.stringify({
            ...openingManifest, backgroundAssetMove: { ...openingMove, from: '/assets/bg/prior.webp', to: '/assets/bg/next.webp' },
        }) }],
        ['a repeated manifest key', { 'game.json': String.raw`{"scenes":{},"s\u0063enes":{"first":"/scenes/first.zerith"},"startScene":"first"}` }],
        ['a repeated opening command type', { 'scenes/first.zerith': writer.replace('"type": "background"', '"type": null, "type": "background"') }],
        ['a case-folded source collision', { 'assets/bg/OLD.webp': 'a different asset' }],
    ])('keeps %s preview-only before hashing', async (_label, overrides) => {
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        const plan = await prepareAssetRefactorPreview({ ...request, hashSource }, openingFixture(overrides));
        expect(hashSource).not.toHaveBeenCalled();
        expect(plan.backgroundMove).toBeUndefined();
        expect(plan.referenceCount).toBe(1);
        expect(plan.files.map(file => file.relativePath)).toEqual(['scenes/first.zerith']);
    });

    it('keeps destinations containing the previous URL preview-only', async () => {
        const hashSource = vi.fn(() => Promise.resolve({ hash: sha256, size: 1 }));
        const plan = await prepareAssetRefactorPreview({ ...request, hashSource, newAssetUrl: `${oldAssetUrl}-updated.webp` }, openingFixture());
        expect(hashSource).not.toHaveBeenCalled();
        expect(plan.backgroundMove).toBeUndefined();
        expect(plan.referenceCount).toBe(1);
    });

    it.each([undefined, { hash: sha256, size: 0 }, { hash: sha256, size: 32 * 1024 * 1024 + 1 }, { hash: 'invalid', size: 1 }])(
        'keeps an unavailable or unsupported source hash preview-only (%j)', async asset => {
            const plan = await prepareAssetRefactorPreview({ ...request, hashSource: () => Promise.resolve(asset) }, openingFixture());
            expect(plan.backgroundMove).toBeUndefined();
            expect(plan.files.map(file => file.relativePath)).toEqual(['scenes/first.zerith']);
        },
    );

    it('checks the saved manifest, inventory and current drafts after hashing the binary', async () => {
        const changed = openingFixture();
        const changedSourceHash = () => {
            changed.files['game.json'] += '\r\n';
            return Promise.resolve({ hash: sha256, size: 1 });
        };
        await expect(prepareAssetRefactorPreview({ ...request, hashSource: changedSourceHash }, changed)).rejects.toThrow('Saved source changed');

        const occupied = openingFixture();
        const occupiedSourceHash = () => {
            occupied.files[newAssetUrl.slice(1)] = 'new destination';
            return Promise.resolve({ hash: sha256, size: 1 });
        };
        await expect(prepareAssetRefactorPreview({ ...request, hashSource: occupiedSourceHash }, occupied)).rejects.toThrow('inventory changed');

        let current = true;
        const stale = () => {
            current = false;
            return Promise.resolve({ hash: sha256, size: 1 });
        };
        await expect(prepareAssetRefactorPreview({ ...request, hashSource: stale, isCurrent: () => current }, openingFixture())).rejects.toThrow('drafts changed');
    });
});
