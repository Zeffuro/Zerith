import { beforeEach, describe, expect, it, vi } from 'vitest';

type BoundaryProject = { dirtyFiles: Set<string>; manifest: { macros?: string }; projectGeneration: number; projectPath: string | undefined; scenePaths: Record<string, string> };

const mocks = vi.hoisted(() => {
    const project: BoundaryProject = { dirtyFiles: new Set(), manifest: {}, projectGeneration: 1, projectPath: '/Game', scenePaths: {} };
    return ({
    flush: vi.fn(),
    project,
    record: undefined as { result?: { success: boolean }; status: string; } | undefined,
    tabs: [] as { dirty?: boolean; path: string; savedTextContent?: string; textContent?: string; }[],
});
});
vi.mock('../../store/storeBootstrap', () => ({ useProjectStore: { getState: () => mocks.project } }));
vi.mock('../../store/useWorkbenchStore', () => ({ useWorkbenchStore: { getState: () => ({ tabs: mocks.tabs }) } }));
vi.mock('../sceneDocuments/reader', () => ({ isWriterScenePath: (path: string) => path.endsWith('.zerith') }));
vi.mock('../sceneDocuments/authority', () => ({ currentSceneDocument: () => mocks.record }));
vi.mock('../sceneDocuments/compilation', () => ({ flushProjectSceneDocuments: mocks.flush }));
vi.mock('../../store/project/projectPreparation', () => ({ resolveProjectFilePath: (root: string, path: string) => root + '/' + path.replace(/^\//u, '') }));

import { localizationSourceProblem, prepareLocalizationSources } from '../localizationSourceBoundary';

beforeEach(() => {
    mocks.project = { dirtyFiles: new Set(), manifest: {}, projectGeneration: 1, projectPath: '/Game', scenePaths: {} };
    mocks.tabs = []; mocks.record = undefined; mocks.flush.mockReset();
});

describe('localization source action boundary', () => {
    it.each(['pending', 'unavailable', 'invalid'] as const)('refuses %s writer source and flushes before review', status => {
        mocks.project.scenePaths.intro = '/Game/intro.zerith';
        mocks.record = { result: { success: false }, status: status === 'invalid' ? 'settled' : status };
        expect(localizationSourceProblem()).toMatch(/invalid writer/);
        expect(() => prepareLocalizationSources()).toThrow(/invalid writer/);
        expect(mocks.flush).toHaveBeenCalledWith('localization review');
    });
    it('allows a freshly settled draft and rejects project ABA during schema callbacks', () => {
        mocks.project.scenePaths.intro = '/Game/intro.zerith';
        mocks.flush.mockImplementation(() => { mocks.record = { result: { success: true }, status: 'settled' }; });
        expect(() => prepareLocalizationSources()).not.toThrow();
        mocks.flush.mockImplementation(() => { mocks.project.projectGeneration++; });
        expect(() => prepareLocalizationSources()).toThrow(/Project changed/);
    });
    it.each(['scene', 'macro'] as const)('requires changed JSON %s to be saved instead of consulting stale projected AST', kind => {
        const path = '/Game/source.json';
        if (kind === 'scene') mocks.project.scenePaths.intro = path;
        else mocks.project.manifest.macros = 'source.json';
        mocks.tabs.push({ path, savedTextContent: 'old', textContent: 'new' });
        expect(() => prepareLocalizationSources()).toThrow(/Save changed JSON source/);
        mocks.tabs = []; mocks.project.dirtyFiles.add(path);
        expect(() => prepareLocalizationSources()).toThrow(/Save changed JSON source/);
    });
    it('accepts a clean managed script tab with only a saved text baseline', () => {
        const path = '/Game/source.json';
        mocks.project.scenePaths.intro = path;
        mocks.tabs.push({ dirty: false, path, savedTextContent: '[]' });
        expect(() => prepareLocalizationSources()).not.toThrow();
    });
    it('allows inline translation edits but blocks unsaved source or namespace changes in the same manifest', () => {
        const original = { localization: { locales: { fr: 'old' }, macroNamespaces: { hello: 'ns' } }, macros: {}, scenes: { intro: [] } };
        const changed = structuredClone(original); changed.localization.locales.fr = 'draft';
        mocks.tabs.push({ dirty: true, path: '/Game/game.json', savedTextContent: JSON.stringify(original), textContent: JSON.stringify(changed) });
        expect(() => prepareLocalizationSources()).not.toThrow();
        changed.localization.macroNamespaces.hello = 'new'; mocks.tabs[0].textContent = JSON.stringify(changed);
        expect(() => prepareLocalizationSources()).toThrow(/Save changed manifest source/);
        mocks.tabs[0].textContent = '{';
        expect(() => prepareLocalizationSources()).toThrow(/invalid manifest/);
    });
});
