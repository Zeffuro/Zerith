import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectSet, ProjectState } from '../../store/project/types';

const mocks = vi.hoisted(() => ({ readTextFile: vi.fn<(path: string) => Promise<string>>() }));
vi.mock('../fs', () => ({ fsReadTextFile: mocks.readTextFile }));

import { createProjectManifestSlice } from '../../store/project/slices/manifestSlice';
import { localizeSceneMapForPreview } from '../localizationPreview';

describe('manifest loading ownership', () => {
    beforeEach(() => vi.clearAllMocks());
    afterEach(() => vi.unstubAllGlobals());

    it.each([false, true])('does not retain clean models for case-distinct dirty files (native POSIX: %s)', native => {
        if (native) vi.stubGlobal('__TAURI_INTERNALS__', {});
        const manifest = {
            characters: '/data/Characters.json', items: '/data/Items.json',
            localization: { locales: { fr: '/locales/FR.json' } }, macros: '/data/Macros.json',
            scenes: { intro: '/scenes/Intro.json' }, title: 'Committed',
        };
        const loadedCharacters = { hero: { displayName: 'Committed' } };
        const loadedItems = { key: { name: 'Committed key' } };
        const loadedScript = [{ text: 'Committed scene', type: 'dialogue' }];
        const loadedMacros = { greet: [{ text: 'Committed macro', type: 'dialogue' }] };
        const loadedLocale = { locale: 'fr', namespaces: { intro: { line: 'Bonjour' } } };
        const sources: Record<string, unknown> = {
            '/A/data/Characters.json': loadedCharacters, '/A/data/Items.json': loadedItems,
            '/A/data/Macros.json': loadedMacros, '/A/game.json': manifest,
            '/A/locales/FR.json': loadedLocale, '/A/scenes/Intro.json': loadedScript,
        };
        const state = {
            characters: {}, dirtyFiles: new Set(['/A/data/characters.json', '/A/data/items.json', '/A/data/macros.json', '/A/Game.json', '/A/locales/fr.json', '/A/scenes/intro.json']),
            items: {}, localePaths: { fr: '/A/locales/FR.json' }, locales: {}, macros: {}, manifest: { title: 'Stale' },
            projectGeneration: 1, projectPath: '/A', sceneDocuments: {}, sceneNamespaces: { intro: 'Stale' }, scenePaths: { intro: '/A/scenes/Intro.json' }, scenes: { intro: [] },
        } as unknown as ProjectState;
        const set = vi.fn<ProjectSet>();
        const slice = createProjectManifestSlice(set, () => state);
        mocks.readTextFile.mockImplementation(path => Promise.resolve(JSON.stringify(sources[path])));
        return slice.loadManifest().then(opened => {
            expect(opened).toBe(true);
            expect(set).toHaveBeenCalledWith(expect.objectContaining({
                characters: loadedCharacters, items: loadedItems, locales: { fr: loadedLocale }, macros: loadedMacros,
                manifest, sceneNamespaces: { intro: undefined }, scenes: { intro: loadedScript },
            }));
        });
    });

    it('does not install a manifest from an older project session after reopening its path', async () => {
        const state = { dirtyFiles: new Set<string>(), localePaths: {}, locales: {}, projectGeneration: 1, projectPath: '/A', sceneDocuments: {}, sceneNamespaces: {}, scenePaths: {}, scenes: {} };
        const set = vi.fn();
        const slice = createProjectManifestSlice(set, () => state as ProjectState);
        let complete!: (text: string) => void;
        mocks.readTextFile.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
        const loading = slice.loadManifest();
        state.projectGeneration = 3;
        complete('{"title":"old session"}');
        await loading;
        expect(set).not.toHaveBeenCalled();
    });

    it('keeps the newest overlapping reload when an earlier read completes last', async () => {
        const state = { dirtyFiles: new Set<string>(), localePaths: {}, locales: {}, projectGeneration: 1, projectPath: '/A', sceneDocuments: {}, sceneNamespaces: {}, scenePaths: {}, scenes: {} };
        const set = vi.fn();
        const slice = createProjectManifestSlice(set, () => state as ProjectState);
        let complete!: (text: string) => void;
        mocks.readTextFile.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
        mocks.readTextFile.mockResolvedValueOnce('{"title":"new revision"}');
        const older = slice.loadManifest();
        await slice.loadManifest();
        complete('{"title":"old revision"}');
        await older;
        expect(set).toHaveBeenCalledTimes(1);
        expect(set).toHaveBeenCalledWith(expect.objectContaining({ manifest: { title: 'new revision' } }));
    });

    it('publishes only saved macros and keeps them ahead of an overlapping reload and newer draft', async () => {
        const path = '/A/data/macros.json';
        const command = { duration: 1000, text: 'Saved text', type: 'screen_text' };
        const draft = [{ commands: [{ ...command, text: 'Newer draft' }], name: 'caption' }];
        const manifest = { macros: '/data/macros.json', title: 'Project' };
        const state = { dirtyFiles: new Set<string>(), localePaths: {}, locales: {}, macroEntries: draft, macros: {}, manifest,
            projectGeneration: 1, projectPath: '/A', sceneDocuments: {}, sceneNamespaces: {}, scenePaths: {}, scenes: {} } as unknown as ProjectState;
        const set = vi.fn<ProjectSet>((update) => {
            Object.assign(state, typeof update === 'function' ? update(state) : update);
        });
        const slice = createProjectManifestSlice(set, () => state);
        let finishRead!: (text: string) => void;
        mocks.readTextFile.mockResolvedValueOnce(JSON.stringify(manifest));
        mocks.readTextFile.mockReturnValueOnce(new Promise(resolve => { finishRead = resolve; }));
        const reloading = slice.loadManifest();
        const persisted = JSON.stringify({ $schema: 'zerith/macros', caption: [command] });
        slice.recordSavedMacros('/A/archive/data/macros.json', persisted);
        expect(set).not.toHaveBeenCalled();
        slice.recordSavedMacros('/A/data/./macros.json', persisted);
        expect(set).toHaveBeenCalledExactlyOnceWith({ macros: { caption: [command] } });
        const published = state.macros;
        slice.recordSavedMacros(path, persisted);
        expect(set).toHaveBeenCalledOnce();
        finishRead('{}');
        await expect(reloading).resolves.toBe(true);
        expect(state.macros).toBe(published);
        expect(state.macroEntries).toBe(draft);
    });

    it('reloads committed files while retaining models whose source files have unsaved edits', async () => {
        const edited = [{ name: 'unsaved', type: 'label' }];
        const state = {
            characters: { hero: { displayName: 'Unsaved hero' } },
            dirtyFiles: new Set(['/A/data/characters.json', '/A/scenes/intro.json']),
            localePaths: {}, locales: {}, manifest: { characters: '/data/characters.json' }, projectGeneration: 1, projectPath: '/A',
            sceneDocuments: {}, sceneNamespaces: { intro: 'edited' }, scenePaths: { intro: '/A/scenes/intro.json' }, scenes: { intro: edited },
        };
        const set = vi.fn();
        const slice = createProjectManifestSlice(set, () => state as unknown as ProjectState);
        mocks.readTextFile.mockResolvedValueOnce('{"characters":"/data/characters.json","scenes":{"intro":"/scenes/intro.json","other":[]}}');
        mocks.readTextFile.mockResolvedValueOnce('{}');
        mocks.readTextFile.mockResolvedValueOnce('[]');
        await slice.loadManifest();
        expect(set).toHaveBeenCalledWith(expect.objectContaining({ characters: state.characters, scenes: { intro: edited, other: [] } }));
    });

    it.each(['file', 'inline'])('loads %s macro command arrays for localized preview while excluding reserved metadata', async (storage) => {
        const macros = {
            $custom: { owner: 'author' },
            $schema: 'zerith/macros',
            $tags: ['custom metadata'],
            greeting: [{ lineId: 'greet.001', text: 'Source greeting', type: 'dialogue' }],
        };
        const locale = { locale: 'fr', namespaces: { 'scene.greeting': { 'greet.001': 'Bonjour' } } };
        const manifest = {
            localization: { defaultLocale: 'fr', locales: { fr: locale } },
            macros: storage === 'file' ? '/data/macros.json' : macros,
        };
        const state = { dirtyFiles: new Set<string>(), localePaths: {}, locales: {}, macros: {}, projectGeneration: 1, projectPath: '/A', sceneDocuments: {}, sceneNamespaces: {}, scenePaths: {}, scenes: {} } as unknown as ProjectState;
        const set = vi.fn<ProjectSet>((update) => {
            Object.assign(state, typeof update === 'function' ? update(state) : update);
        });
        const slice = createProjectManifestSlice(set, () => state);
        mocks.readTextFile.mockImplementation(path => Promise.resolve(JSON.stringify(path.endsWith('/game.json') ? manifest : macros)));
        await slice.loadManifest();
        expect(set).toHaveBeenCalledOnce();
        expect(state.macros).toEqual({ greeting: macros.greeting });
        expect(localizeSceneMapForPreview(state.macros, {}, state.locales.fr)).toEqual({
            greeting: [{ lineId: 'greet.001', text: 'Bonjour', type: 'dialogue' }],
        });
        expect(state.macros.greeting[0].text).toBe('Source greeting');
    });
});
