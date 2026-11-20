import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    read: vi.fn<(path: string) => Promise<string>>(),
    write: vi.fn<(path: string, text: string, options: { expectedContent: string }, owns: () => boolean) => Promise<void>>(),
}));
vi.mock('../fs', () => ({ fsJoin: vi.fn(), fsMkdir: vi.fn(), fsReadDirectory: vi.fn(), fsReadTextFile: mocks.read, fsWriteTextFile: mocks.write }));
vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { useProjectStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { saveProjectDataFile } from '../saveProjectDataFile';
import { compileSceneDocument, sceneDocumentKey } from '../sceneDocuments/reader';

const projectPath = '/A';
const characterPath = '/A/cast.json';
const manifestPath = '/A/game.json';
const oldCharacters = { hero: { displayName: 'Before', name: 'hero' } };
const oldManifest = { characters: 'cast.json', title: 'Before' };
const disk = new Map<string, string>();

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}

function edit(path: string, content: unknown) {
    useWorkbenchStore.getState().updateTabContent(path, JSON.stringify(content));
    return useWorkbenchStore.getState().tabs.find(tab => tab.id === path)!;
}

function open(path: string, kind: 'characters' | 'manifest' | 'script', textContent = disk.get(path)) {
    useWorkbenchStore.getState().openOrFocusTab({ id: path, kind, path, textContent, title: path });
    return useWorkbenchStore.getState().activeTab()!;
}

describe('saved project data refresh', () => {
    beforeEach(async () => {
        disk.clear();
        disk.set(characterPath, JSON.stringify(oldCharacters));
        disk.set(manifestPath, JSON.stringify(oldManifest));
        mocks.read.mockReset().mockImplementation(path => {
            if (!disk.has(path)) throw new Error(`Missing ${path}`);
            return Promise.resolve(disk.get(path)!);
        });
        mocks.write.mockReset().mockImplementation((path, text, options, owns) => {
            if (!owns()) throw new Error('Project changed');
            if (disk.get(path) !== options.expectedContent) throw new Error('External change');
            disk.set(path, text);
            return Promise.resolve();
        });
        useWorkbenchStore.getState().clearTabs();
        useProjectStore.getState().setProject(projectPath, []);
        expect(await useProjectStore.getState().loadManifest()).toBe(true);
        mocks.read.mockClear();
    });

    it('publishes the committed roster without rereading the project and preserves a reentrant edit', async () => {
        open(characterPath, 'characters');
        const written = { hero: { ...oldCharacters.hero, displayName: 'Written' } };
        const newer = { hero: { ...oldCharacters.hero, displayName: 'Newer draft' } };
        const draft = edit(characterPath, written);
        const unsubscribe = useWorkbenchStore.subscribe(state => {
            if (state.activeTab()?.savedTextContent === draft.textContent && !state.activeTab()?.dirty) {
                edit(characterPath, newer);
            }
        });
        try {
            await expect(saveProjectDataFile(useProjectStore.getState, draft)).resolves.toBe(false);
        } finally { unsubscribe(); }

        expect(mocks.read).not.toHaveBeenCalled();
        expect(useProjectStore.getState().characters).toEqual(written);
        expect(useProjectStore.getState().dirtyFiles.has(characterPath)).toBe(true);
        expect(useWorkbenchStore.getState().activeTab()).toMatchObject({
            dirty: true, savedTextContent: JSON.stringify(written), textContent: JSON.stringify(newer),
        });
        await expect(saveProjectDataFile(useProjectStore.getState, useWorkbenchStore.getState().activeTab()!)).resolves.toBe(true);
        expect(useProjectStore.getState().characters).toEqual(newer);
    });

    it('keeps a newer manifest draft and loads the written catalog after a superseding reload', async () => {
        const path = '/A/scenes/intro.json';
        const commands = [{ text: 'New scene', type: 'dialogue' }];
        disk.set(path, JSON.stringify(commands));
        open(manifestPath, 'manifest');
        const written = { ...oldManifest, scenes: { intro: 'scenes/intro.json' }, startScene: 'intro', title: 'Written' };
        const newer = { ...written, title: 'Newer draft' };
        const tab = edit(manifestPath, written);
        const reading = deferred<string>();
        mocks.read.mockReturnValueOnce(reading.promise);
        const saving = saveProjectDataFile(useProjectStore.getState, tab);
        await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledWith(manifestPath));
        const latest = edit(manifestPath, newer);
        await expect(useProjectStore.getState().loadManifest()).resolves.toBe(true);
        reading.resolve(JSON.stringify(oldManifest));
        await expect(saving).resolves.toBe(false);
        expect(useProjectStore.getState()).toMatchObject({ manifest: written, scenes: { intro: commands } });
        expect(useProjectStore.getState().dirtyFiles.has(manifestPath)).toBe(true);
        expect(useWorkbenchStore.getState().activeTab()).toBe(latest);
        expect(latest.savedTextContent).toBe(JSON.stringify(written));
    });

    it('keeps an open Writer draft when the saved manifest removes its scene', async () => {
        const writerPath = '/A/old.zerith';
        const source = 'say "Draft"\n';
        const key = sceneDocumentKey(writerPath);
        const record = compileSceneDocument(writerPath, source, 3);
        const writerTab = open(writerPath, 'script', source);
        useProjectStore.setState({
            manifest: { ...oldManifest, scenes: { ['__proto__']: 'old.zerith', constructor: 'old.zerith', toString: 'old.zerith' } },
            sceneDocuments: { [key]: record },
            scenePaths: { ['__proto__']: writerPath, constructor: writerPath, toString: writerPath },
            scenes: { ['__proto__']: [], constructor: [], toString: [] },
        });
        useProjectStore.getState().markFileDirty(writerPath);
        open(manifestPath, 'manifest');
        const tab = edit(manifestPath, { ...oldManifest, scenes: {} });

        await expect(saveProjectDataFile(useProjectStore.getState, tab)).resolves.toBe(true);

        expect(useProjectStore.getState().scenePaths).toEqual({});
        expect(useProjectStore.getState().scenes).toEqual({});
        expect(useProjectStore.getState().sceneDocuments[key]).toBe(record);
        expect(useWorkbenchStore.getState().tabs[0]).toBe(writerTab);
        expect(useProjectStore.getState().dirtyFiles.has(writerPath)).toBe(true);
    });

    it('publishes remapped locale, item, and macro files without altering open drafts', async () => {
        const old = { en: 'locale-old.json', fr: 'locale-removed.json', items: 'items-old.json', macros: 'macros-old.json' };
        const next = { en: 'locale-next.json', items: 'items-next.json', macros: 'macros-next.json' };
        useProjectStore.setState({
            items: { key: { description: 'Before', name: 'Old' } },
            localePaths: { en: `/A/${old.en}`, fr: `/A/${old.fr}` },
            locales: { en: { locale: 'en', namespaces: {} }, fr: { locale: 'fr', namespaces: {} } },
            macros: { greet: [] },
            manifest: { ...oldManifest, items: old.items, localization: { locales: { en: old.en, fr: old.fr } }, macros: old.macros },
        });
        const nextBundle = { locale: 'en', namespaces: { intro: { line: 'New' } } };
        const nextMacros = { greet: [{ text: 'New', type: 'dialogue' }] };
        const nextItems = { key: { description: 'After', name: 'New' } };
        disk.set(`/A/${next.en}`, JSON.stringify(nextBundle));
        disk.set(`/A/${next.items}`, JSON.stringify(nextItems));
        disk.set(`/A/${next.macros}`, JSON.stringify(nextMacros));
        for (const file of new Set([...Object.values(old), ...Object.values(next)])) {
            const path = `/A/${file}`;
            open(path, 'script', '{}');
            edit(path, { draft: path });
        }
        const priorTabs = useWorkbenchStore.getState().tabs;
        open(manifestPath, 'manifest');
        const written = { ...oldManifest, items: next.items, localization: { locales: { en: next.en } }, macros: next.macros };

        await expect(saveProjectDataFile(useProjectStore.getState, edit(manifestPath, written))).resolves.toBe(true);

        expect(useProjectStore.getState()).toMatchObject({ items: nextItems, localePaths: { en: `/A/${next.en}` }, locales: { en: nextBundle }, macros: nextMacros });
        expect(Object.keys(useProjectStore.getState().locales)).toEqual(['en']);
        expect(useWorkbenchStore.getState().tabs.slice(0, -1)).toEqual(priorTabs);
        expect([...useProjectStore.getState().dirtyFiles]).toEqual(priorTabs.map(tab => tab.path));
    });

    it('keeps a stale disk write from publishing a roster or reconciling the tab', async () => {
        open(characterPath, 'characters');
        const tab = edit(characterPath, { hero: { displayName: 'Draft' } });
        disk.set(characterPath, '{"hero":{"displayName":"External"}}');

        await expect(saveProjectDataFile(useProjectStore.getState, tab)).rejects.toThrow('External change');

        expect(useWorkbenchStore.getState().activeTab()).toBe(tab);
        expect(useProjectStore.getState().characters).toEqual(oldCharacters);
    });

    it('keeps the committed roster ahead of an earlier overlapping manifest read', async () => {
        const snapshot = deferred<string>();
        mocks.read.mockImplementation(path => path === characterPath ? snapshot.promise : Promise.resolve(disk.get(path)!));
        const reload = useProjectStore.getState().loadManifest();
        await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledWith(characterPath));
        open(characterPath, 'characters');
        const written = { hero: { ...oldCharacters.hero, displayName: 'After' } };
        await expect(saveProjectDataFile(useProjectStore.getState, edit(characterPath, written))).resolves.toBe(true);
        snapshot.resolve(JSON.stringify(oldCharacters));
        await expect(reload).resolves.toBe(true);
        expect(useProjectStore.getState().characters).toEqual(written);
    });

    it('uses the most recent character write when a pending manifest declares that file', async () => {
        const nextPath = '/A/alternate.json';
        const baseline = { alt: { displayName: 'Before', name: 'alt' } };
        const updated = { alt: { ...baseline.alt, displayName: 'After' } };
        disk.set(nextPath, JSON.stringify(baseline));
        const reading = deferred<string>();
        mocks.read.mockImplementation(path => path === nextPath ? reading.promise : Promise.resolve(disk.get(path)!));
        open(manifestPath, 'manifest');
        const writing = saveProjectDataFile(useProjectStore.getState, edit(manifestPath, { ...oldManifest, characters: 'alternate.json' }));
        await vi.waitFor(() => expect(mocks.read).toHaveBeenCalledWith(nextPath));
        open(nextPath, 'characters');
        await expect(saveProjectDataFile(useProjectStore.getState, edit(nextPath, updated))).resolves.toBe(true);
        expect(useProjectStore.getState().characters).toEqual(oldCharacters);
        reading.resolve(JSON.stringify(baseline));

        await expect(writing).resolves.toBe(true);
        expect(useProjectStore.getState().characters).toEqual(updated);
    });

    it('does not reconcile an admitted write into a same-path reopened project', async () => {
        open(characterPath, 'characters');
        const pending = deferred<void>();
        mocks.write.mockReturnValueOnce(pending.promise);
        const saving = saveProjectDataFile(useProjectStore.getState, edit(characterPath, { retired: { displayName: 'Retired' } }));
        useWorkbenchStore.getState().clearTabs();
        useProjectStore.getState().setProject(projectPath, []);
        const replacement = open(characterPath, 'characters');
        const owns = mocks.write.mock.calls[0][3];
        expect(owns()).toBe(false);
        pending.resolve();

        await expect(saving).resolves.toBe(false);
        expect(useWorkbenchStore.getState().activeTab()).toBe(replacement);
        expect(useProjectStore.getState().characters).toEqual({});
    });
});
