import type { LocaleBundle } from '@zeffuro/zerith-core';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    mkdir: vi.fn<() => Promise<void>>(),
    read: vi.fn<(path: string) => Promise<string>>(),
    write: vi.fn<(path: string, text: string, options?: { createOnly?: boolean; expectedContent?: string }, isCurrent?: () => boolean) => Promise<void>>(),
}));
vi.mock('../fs', () => ({ fsJoin: vi.fn(), fsMkdir: mocks.mkdir, fsReadDirectory: vi.fn(), fsReadTextFile: mocks.read, fsWriteTextFile: mocks.write }));
vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { updateLocaleBundleEntries } from '../../components/tools/localizationPanelModel';
import { loadProjectManifest } from '../../store/project/projectPreparation';
import { useProjectStore } from '../../store/storeBootstrap';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import {
    createLocalizationLocale,
    editLocalizationDraft,
    getLocalizationDraftBundle,
    getLocalizationDraftTab,
    getLocalizationSavedBundle,
    prepareLocalizationDraft,
    saveLocalizationDraft,
    saveLocalizationFileDraft,
    saveLocalizationResources,
} from '../localizationDrafts';
import { localizationEntryKey, ownLocalizationText, ownLocalizationValue } from '../localizationRecords';
import { readDrafts } from '../recovery/draftStorage';
import { restoreRecoveryDraft, startRecoverySession } from '../recovery/recoverySession';
import { useRecoveryStore } from '../recovery/recoveryState';
import { saveAllFiles } from '../saveAllFiles';

const en: LocaleBundle = { locale: 'en', namespaces: { intro: { greeting: 'Hello' } } };
const nl: LocaleBundle = { locale: 'nl', namespaces: { intro: { greeting: 'Hallo' } } };
const enPath = '/Game/locales/en.json';
const manifestPath = '/Game/game.json';
const disk = new Map<string, string>();
const loadManifest = vi.fn<() => Promise<boolean>>();
let stopRecovery: (() => void) | undefined;

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}

function greeting(locale: string, value: string) {
    editLocalizationDraft(locale, bundle => ({ ...bundle, namespaces: { ...bundle.namespaces, intro: { ...bundle.namespaces.intro, greeting: value } } }));
}

function project(inline = false) {
    useProjectStore.getState().setProject('/Game', []);
    useProjectStore.setState({
        loadManifest,
        localePaths: inline ? {} : { en: enPath, nl: '/Game/locales/nl.json' },
        locales: { en, nl },
    });
    disk.set(manifestPath, JSON.stringify({ localization: { defaultLocale: 'en', locales: inline ? { en, nl } : { en: '/locales/en.json', nl: '/locales/nl.json' } }, title: 'Game' }, undefined, 2));
}

beforeEach(() => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject(undefined, []);
    disk.clear();
    disk.set(enPath, `${JSON.stringify(en, undefined, 2)}\n`);
    disk.set('/Game/locales/nl.json', JSON.stringify(nl));
    loadManifest.mockReset().mockResolvedValue(true);
    mocks.read.mockReset().mockImplementation(path => {
        if (!disk.has(path)) throw new Error('Missing file');
        return Promise.resolve(disk.get(path)!);
    });
    mocks.mkdir.mockReset().mockResolvedValue();
    mocks.write.mockReset().mockImplementation((path: string, text: string, options?: { createOnly?: boolean; expectedContent?: string }, isCurrent?: () => boolean) => {
        if (isCurrent && !isCurrent()) throw new Error('Project changed');
        if (options?.createOnly && disk.has(path)) throw new Error('Already exists');
        if (options?.expectedContent !== undefined && disk.get(path) !== options.expectedContent) throw new Error('External change');
        disk.set(path, text);
        return Promise.resolve();
    });
    project();
});
afterEach(() => { stopRecovery?.(); stopRecovery = undefined; });

describe('locale resource saves', () => {
    const replacement = { voices: { intro: { greeting: { assetUrl: 'assets/voice/en.wav', cue: 'greeting', onAdvance: 'continue' as const, volume: 0.8 } } } };

    it('updates only the chosen own profile and refreshes a clean inline manifest tab and store', async () => {
        const previous = { font: { assetUrl: 'assets/font.woff', family: ' Existing family ' }, notes: { author: 'Keep' } };
        const manifest = {
            extension: { key: true },
            localization: {
                defaultLocale: 'en',
                locales: { ['__proto__']: special('__proto__'), en, nl: 'locales/nl.json' },
                macroNamespaces: { scene: ' Keep ' },
                profiles: { ' __proto__ ': previous, nl: { font: { assetUrl: 'assets/font.woff', family: ' Untouched family ' } } },
            },
        };
        const source = JSON.stringify(manifest);
        disk.set(manifestPath, source);
        const loaded = await reopen();
        const baseline = ownLocalizationValue(loaded.manifest.localization?.profiles, '__proto__');
        expect(baseline?.font?.family).toBe('Existing family');
        await prepareLocalizationDraft('__proto__');
        loadManifest.mockImplementation(async () => { useProjectStore.setState(await loadProjectManifest('/Game')); return true; });

        await saveLocalizationResources('__proto__', baseline, replacement);

        const written = disk.get(manifestPath)!;
        expect(mocks.write).toHaveBeenCalledWith(manifestPath, written, { expectedContent: source }, expect.any(Function));
        expect(JSON.parse(written)).toEqual({ ...manifest, localization: { ...manifest.localization, profiles: { ...manifest.localization.profiles, ' __proto__ ': { ...replacement, notes: previous.notes } } } });
        expect(getLocalizationDraftTab('__proto__')).toMatchObject({ dirty: false, savedTextContent: written, textContent: written });
        expect(ownLocalizationValue(useProjectStore.getState().manifest?.localization?.profiles, '__proto__')).toEqual({ ...replacement, notes: previous.notes });
        expect(disk.get(enPath)).toBe(`${JSON.stringify(en, undefined, 2)}\n`);
    });

    it('adds a literal prototype-named profile without altering existing manifest metadata', async () => {
        const original = JSON.stringify({ localization: { locales: { ['__proto__']: special('__proto__') } }, title: 'Metadata from disk' });
        disk.set(manifestPath, original);
        await reopen();
        await saveLocalizationResources('__proto__', undefined, replacement);
        const written = JSON.parse(disk.get(manifestPath)!) as { localization: { profiles: Record<string, unknown> }; title: string };
        expect(Object.hasOwn(written.localization.profiles, '__proto__')).toBe(true);
        expect(ownLocalizationValue(written.localization.profiles, '__proto__')).toEqual(replacement);
        expect(written.title).toBe('Metadata from disk');
    });

    it('preserves supported custom inline commands through raw manifest saves and a resource update', async () => {
        const commands = [{ payload: { key: true }, type: 'custom-project-command' }];
        const manifest = { localization: { locales: { en: 'locales/en.json' } }, scenes: { intro: commands }, title: 'Original' };
        disk.set(manifestPath, JSON.stringify(manifest));
        const loaded = await reopen();
        expect(loaded.scenes.intro).toEqual(commands);
        const id = 'raw-manifest';
        useWorkbenchStore.getState().openOrFocusTab({ id, kind: 'json', path: manifestPath, textContent: disk.get(manifestPath), title: 'game.json' });

        useWorkbenchStore.getState().updateTabContent(id, JSON.stringify({ ...manifest, title: 'Edited in JSON' }));
        await saveLocalizationFileDraft(manifestPath);
        await saveLocalizationResources('en', undefined, replacement);

        const updated = { ...manifest, localization: { ...manifest.localization, profiles: { en: replacement } }, title: 'Edited in JSON' };
        const written = disk.get(manifestPath)!;
        const refreshed = useWorkbenchStore.getState().tabs[0];
        expect(refreshed).toMatchObject({ dirty: false, savedTextContent: written, textContent: written });
        expect(JSON.parse(written)).toEqual(updated);

        useWorkbenchStore.getState().updateTabContent(id, JSON.stringify(JSON.parse(refreshed.textContent!) as unknown, undefined, 2));
        await saveLocalizationFileDraft(manifestPath);
        expect(JSON.parse(disk.get(manifestPath)!)).toEqual(updated);
    });

    it('rejects invalid resource data in a raw manifest with only external locales', async () => {
        const source = disk.get(manifestPath)!;
        const id = 'raw-manifest';
        const text = JSON.stringify({ localization: { locales: { en: 'locales/en.json' }, profiles: { en: { font: { assetUrl: 'data:invalid', family: 'Font' } } } } });
        useWorkbenchStore.getState().openOrFocusTab({ id, kind: 'json', path: manifestPath, textContent: source, title: 'game.json' });
        useWorkbenchStore.getState().updateTabContent(id, text);
        await expect(saveLocalizationFileDraft(manifestPath)).rejects.toThrow('Expected a relative resource path or HTTP(S) URL.');
        expect(disk.get(manifestPath)).toBe(source);
        expect(mocks.write).not.toHaveBeenCalled();
        expect(useWorkbenchStore.getState().tabs[0]).toMatchObject({ dirty: true, savedTextContent: source, textContent: text });
    });

    it('clears an emptied resource profile and skips subsequent no-op clears', async () => {
        const original = { images: { 'assets/base.png': 'assets/en.png' } };
        const manifest = { localization: { locales: { en, nl }, profiles: { en: original, nl: replacement } } };
        disk.set(manifestPath, JSON.stringify(manifest));
        await saveLocalizationResources('en', original, { images: {}, voices: { intro: {} } });
        expect(JSON.parse(disk.get(manifestPath)!)).toEqual({ localization: { locales: { en, nl }, profiles: { nl: replacement } } });

        await saveLocalizationResources('en', undefined, {});
        expect(mocks.write).toHaveBeenCalledTimes(1);
        expect(loadManifest).toHaveBeenCalledTimes(1);
    });

    it.each(['manifest', 'text'] as const)('blocks a dirty %s editor for the manifest without losing its edits', async kind => {
        project(true);
        const source = disk.get(manifestPath)!;
        const id = 'open-manifest';
        useWorkbenchStore.getState().openOrFocusTab({ id, kind, path: manifestPath, textContent: source, title: 'game.json' });
        greeting('en', 'Unsaved inline edit');
        const tab = getLocalizationDraftTab('en');
        await expect(saveLocalizationResources('en', undefined, replacement)).rejects.toThrow('manifest or an inline locale has unsaved or newer edits');
        expect(mocks.write).not.toHaveBeenCalled();
        expect(disk.get(manifestPath)).toBe(source);
        expect(getLocalizationDraftTab('en')).toBe(tab);
    });

    it.each(['before saving', 'at admission'] as const)('blocks an unpublished raw manifest buffer %s', async timing => {
        const source = disk.get(manifestPath)!;
        const draft = { basis: 'file' as const, session: {}, text: '{invalid' };
        const tab = { dirty: false, id: 'raw-manifest', kind: 'json' as const, path: manifestPath, savedTextContent: source, textContent: source, title: 'game.json' };
        useWorkbenchStore.getState().openOrFocusTab(tab);
        const publishDraft = () => useWorkbenchStore.setState({ tabs: [{ ...tab, jsonEditorDraft: draft }] });
        if (timing === 'before saving') {
            publishDraft();
        } else {
            const write = mocks.write.getMockImplementation()!;
            mocks.write.mockImplementationOnce((...arguments_) => {
                publishDraft();
                return write(...arguments_);
            });
        }

        await expect(saveLocalizationResources('en', undefined, replacement)).rejects.toThrow('manifest or an inline locale has unsaved or newer edits');
        expect(disk.get(manifestPath)).toBe(source);
        expect(useWorkbenchStore.getState().tabs[0]).toEqual({ ...tab, jsonEditorDraft: draft });
        expect(useProjectStore.getState().dirtyFiles.has(manifestPath)).toBe(false);
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it('rejects an external selected profile change even without an open manifest editor', async () => {
        const source = JSON.stringify({ localization: { locales: { en, nl }, profiles: { en: { images: { 'assets/base.png': 'assets/en.png' } } } } });
        disk.set(manifestPath, source);
        await expect(saveLocalizationResources('en', undefined, replacement)).rejects.toThrow('Locale resources changed on disk');
        expect(mocks.write).not.toHaveBeenCalled();
        expect(disk.get(manifestPath)).toBe(source);
    });

    it('preserves an unrelated external disk edit made just before write admission', async () => {
        const external = JSON.stringify({ localization: { locales: { en, nl } }, title: 'External title' });
        const write = mocks.write.getMockImplementation()!;
        mocks.write.mockImplementationOnce((...arguments_) => {
            disk.set(manifestPath, external);
            return write(...arguments_);
        });
        await expect(saveLocalizationResources('en', undefined, replacement)).rejects.toThrow('External change');
        expect(disk.get(manifestPath)).toBe(external);
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it.each(['generation', 'selection'] as const)('refuses a stale %s at write admission', async stale => {
        let current = true;
        const original = disk.get(manifestPath);
        const write = mocks.write.getMockImplementation()!;
        mocks.write.mockImplementationOnce((...arguments_) => {
            if (stale === 'generation') useProjectStore.setState(state => ({ projectGeneration: state.projectGeneration + 1 }));
            else current = false;
            return write(...arguments_);
        });
        await expect(saveLocalizationResources('en', undefined, replacement, () => current)).rejects.toThrow(/Project changed|draft changed/);
        expect(disk.get(manifestPath)).toBe(original);
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it('validates the manifest-wide profile limit without writing', async () => {
        const profiles = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`test-${index}`, replacement]));
        const original = JSON.stringify({ localization: { locales: { en, nl }, profiles } });
        disk.set(manifestPath, original);
        await expect(saveLocalizationResources('en', undefined, replacement)).rejects.toThrow('Record exceeds 64 keys');
        expect(mocks.write).not.toHaveBeenCalled();
        expect(disk.get(manifestPath)).toBe(original);
    });

    it('keeps a newer inline draft and its original baseline after an admitted write', async () => {
        project(true);
        const source = disk.get(manifestPath);
        await prepareLocalizationDraft('en');
        const writing = deferred<void>();
        const write = mocks.write.getMockImplementation()!;
        mocks.write.mockImplementationOnce(async (...arguments_) => {
            await write(...arguments_);
            await writing.promise;
        });
        const saving = saveLocalizationResources('en', undefined, replacement);
        await vi.waitFor(() => expect(disk.get(manifestPath)).not.toBe(source));
        greeting('en', 'Newer inline draft');
        writing.resolve();
        await expect(saving).rejects.toThrow('Copy any unsaved manifest edits, reopen game.json, then merge those edits before saving');
        expect(getLocalizationDraftTab('en')).toMatchObject({ dirty: true, savedTextContent: source });
        expect(getLocalizationDraftBundle('en')?.namespaces.intro.greeting).toBe('Newer inline draft');
        const written = disk.get(manifestPath);
        await expect(saveLocalizationDraft('en')).rejects.toThrow('External change');
        expect(disk.get(manifestPath)).toBe(written);
    });
});

describe('localization file drafts', () => {

    it('loads an ordinary backing tab without changing the active panel and retains exact baseline bytes', async () => {
        useWorkbenchStore.setState({ activeTabId: 'panel' });
        const tab = await prepareLocalizationDraft('en');
        expect(tab).toMatchObject({ kind: 'json', path: enPath, savedTextContent: disk.get(enPath), textContent: disk.get(enPath) });
        expect(useWorkbenchStore.getState().activeTabId).toBe('panel');
        expect(getLocalizationDraftBundle('en')).toEqual(en);
        expect(getLocalizationSavedBundle('en')).toEqual(en);
    });

    it('reuses a raw dirty tab and merges localization operations into its current values', async () => {
        const raw = JSON.stringify({ ...en, namespaces: { intro: { extra: 'Keep', greeting: 'Raw edit' } } });
        useWorkbenchStore.getState().openOrFocusTab({ id: 'raw', kind: 'text', path: enPath, savedTextContent: disk.get(enPath), textContent: raw, title: 'raw' });
        useWorkbenchStore.getState().updateTabContent('raw', raw);
        const tab = await prepareLocalizationDraft('en');
        expect(tab.id).toBe('raw');
        greeting('en', 'Panel edit');
        expect(getLocalizationDraftBundle('en')?.namespaces.intro).toEqual({ extra: 'Keep', greeting: 'Panel edit' });
        expect(useWorkbenchStore.getState().tabs).toHaveLength(1);
    });

    it('retains both locale drafts and marks their backing files dirty', async () => {
        await prepareLocalizationDraft('en');
        greeting('en', 'English draft');
        await prepareLocalizationDraft('nl');
        greeting('nl', 'Dutch draft');
        await prepareLocalizationDraft('en');
        expect(getLocalizationDraftBundle('en')?.namespaces.intro.greeting).toBe('English draft');
        expect(getLocalizationDraftBundle('nl')?.namespaces.intro.greeting).toBe('Dutch draft');
        expect([...useProjectStore.getState().dirtyFiles]).toEqual([enPath, '/Game/locales/nl.json']);
    });

    it('returns to the exact saved bytes and clears dirty state after a semantic revert', async () => {
        const baseline = disk.get(enPath);
        await prepareLocalizationDraft('en');
        greeting('en', 'Draft');
        greeting('en', 'Hello');
        expect(getLocalizationDraftTab('en')).toMatchObject({ dirty: false, textContent: baseline });
        expect(useProjectStore.getState().dirtyFiles.size).toBe(0);
    });

    it.each([true, false])('retains exact saved bytes for schema-normalized fields on revert (inline=%s)', async inline => {
        project(inline);
        const normalized = { ...en, locale: ' en ' };
        const path = inline ? manifestPath : enPath;
        const text = JSON.stringify(inline ? { localization: { locales: { en: normalized } } } : normalized, undefined, 2);
        disk.set(path, text);
        await prepareLocalizationDraft('en');
        greeting('en', 'Changed');
        greeting('en', 'Hello');
        expect(getLocalizationDraftTab('en')).toMatchObject({ dirty: false, textContent: text });
    });

    it.each([true, false])('preserves persisted drafts after project close/reopen (inline=%s)', async inline => {
        project(inline);
        const data = new Map<string, string>();
        const storage = { getItem: (key: string) => data.get(key) ?? '', setItem: (key: string, value: string) => { data.set(key, value); } };
        useSettingsStore.getState().setRecoveryEnabled(true);
        stopRecovery = startRecoverySession(storage);
        await prepareLocalizationDraft('en');
        greeting('en', 'Recovered draft');
        const saved = getLocalizationDraftTab('en')?.savedTextContent;
        useProjectStore.getState().setProject(undefined, []);
        useWorkbenchStore.getState().clearTabs();
        project(inline);
        const recovered = readDrafts(storage)[0].files[0];
        expect(recovered).toMatchObject({ kind: inline ? 'manifest' : 'json', path: inline ? manifestPath : enPath, savedText: saved });
        expect(JSON.parse(recovered.text)).toMatchObject(inline ? { localization: { locales: { en: { namespaces: { intro: { greeting: 'Recovered draft' } } } } } } : { namespaces: { intro: { greeting: 'Recovered draft' } } });
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it('ignores a stale baseline read after reopening the same project', async () => {
        const reading = deferred<string>();
        mocks.read.mockReturnValueOnce(reading.promise);
        const preparing = prepareLocalizationDraft('en');
        project();
        reading.resolve(JSON.stringify(en));
        await expect(preparing).rejects.toThrow('Project changed');
        expect(useWorkbenchStore.getState().tabs).toHaveLength(0);
    });

    it('reuses a tab opened while its baseline read was pending', async () => {
        const reading = deferred<string>();
        mocks.read.mockReturnValueOnce(reading.promise);
        const preparing = prepareLocalizationDraft('en');
        useWorkbenchStore.getState().openOrFocusTab({ id: 'raw', kind: 'json', path: enPath, savedTextContent: JSON.stringify(en), textContent: JSON.stringify(en), title: 'raw' });
        greeting('en', 'Concurrent draft');
        reading.resolve(JSON.stringify(en));
        const prepared = await preparing;
        expect(prepared.id).toBe('raw');
        expect(getLocalizationDraftBundle('en')?.namespaces.intro.greeting).toBe('Concurrent draft');
        expect(useWorkbenchStore.getState().tabs).toHaveLength(1);
    });

    it.each(['savedTextContent', 'textContent'] as const)('blocks editing a tab with invalid %s', async field => {
        useWorkbenchStore.getState().openOrFocusTab({ id: 'bad', kind: 'json', path: enPath, savedTextContent: JSON.stringify(en), textContent: JSON.stringify(en), title: 'bad' });
        useWorkbenchStore.setState(state => ({ tabs: state.tabs.map(tab => ({ ...tab, [field]: '{' })) }));
        await expect(prepareLocalizationDraft('en')).rejects.toThrow();
        expect(() => greeting('en', 'Lost')).toThrow();
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it('blocks duplicate path aliases before an edit or save can overwrite a raw draft', async () => {
        await prepareLocalizationDraft('en');
        useWorkbenchStore.getState().openOrFocusTab({ id: 'alias', kind: 'text', path: '/Game/locales/./en.json', textContent: JSON.stringify(en), title: 'alias' });
        useWorkbenchStore.getState().updateTabContent('alias', JSON.stringify({ ...en, note: 'raw draft' }));
        expect(() => greeting('en', 'Overwritten')).toThrow('Multiple editors');
        await expect(saveLocalizationDraft('en')).rejects.toThrow('Multiple editors');
        expect(mocks.write).not.toHaveBeenCalled();
    });
});

describe('localization guarded saves and inline manifests', () => {
    it('does not reconcile Save All into a closed and reopened locale tab', async () => {
        await prepareLocalizationDraft('en');
        greeting('en', 'Earlier draft');
        const writing = deferred<void>();
        mocks.write.mockReturnValueOnce(writing.promise);
        const pending = saveAllFiles(useProjectStore.getState);
        await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledOnce());
        const old = getLocalizationDraftTab('en')!;
        useWorkbenchStore.getState().closeTab(old.id);
        await prepareLocalizationDraft('en');
        const replacement = getLocalizationDraftTab('en')!;
        writing.resolve();
        expect(await pending).toMatchObject({ saved: [], skipped: [enPath] });
        expect(getLocalizationDraftTab('en')).toBe(replacement);
        expect(replacement.savedTextContent).toBe(disk.get(enPath));
    });
    it.each(['remove', 'rename', 'externalize'] as const)('saves valid raw inline locale %s edits through the guarded file path', async change => {
        project(true);
        await prepareLocalizationDraft('en');
        const tab = getLocalizationDraftTab('en')!;
        const data = JSON.parse(tab.textContent!) as { localization: { locales: Record<string, unknown> } };
        if (change === 'externalize') data.localization.locales.en = '/locales/en.json';
        else {
            delete data.localization.locales.en;
            if (change === 'rename') data.localization.locales.renamed = { ...en, locale: 'renamed' };
        }
        const text = JSON.stringify(data);
        useWorkbenchStore.getState().updateTabContent(tab.id, text);
        await saveLocalizationFileDraft(manifestPath);
        expect(disk.get(manifestPath)).toBe(text);
        expect(useWorkbenchStore.getState().tabs.find(entry => entry.id === tab.id)).toMatchObject({ dirty: false, savedTextContent: text });
    });
    it('rejects an invalid inline manifest even when its locale bundle is valid', async () => {
        project(true);
        await prepareLocalizationDraft('en');
        const tab = getLocalizationDraftTab('en')!;
        const data = JSON.parse(tab.textContent!) as Record<string, unknown>;
        data.title = 42;
        useWorkbenchStore.getState().updateTabContent(tab.id, JSON.stringify(data));
        await expect(saveLocalizationDraft('en')).rejects.toThrow();
        expect(mocks.write).not.toHaveBeenCalled();
        expect(getLocalizationDraftTab('en')?.dirty).toBe(true);
    });
    it('saves file edits with exact expectedContent and clears only the captured revision', async () => {
        const baseline = disk.get(enPath);
        await prepareLocalizationDraft('en');
        greeting('en', 'Saved');
        const text = getLocalizationDraftTab('en')?.textContent;
        await saveLocalizationDraft('en');
        expect(mocks.write).toHaveBeenCalledWith(enPath, text, { expectedContent: baseline }, expect.any(Function));
        expect(getLocalizationDraftTab('en')).toMatchObject({ dirty: false, savedTextContent: text, textContent: text });
        expect(loadManifest).toHaveBeenCalledTimes(1);
    });

    it.each(['External change', 'Permission denied'])('retains edits and baseline after %s', async error => {
        await prepareLocalizationDraft('en');
        greeting('en', 'Draft');
        const tab = getLocalizationDraftTab('en');
        mocks.write.mockRejectedValueOnce(new Error(error));
        await expect(saveLocalizationDraft('en')).rejects.toThrow(error);
        expect(getLocalizationDraftTab('en')).toBe(tab);
        expect(tab?.dirty).toBe(true);
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it('keeps a newer mid-save edit dirty while advancing the written baseline', async () => {
        await prepareLocalizationDraft('en');
        greeting('en', 'Earlier');
        const written = getLocalizationDraftTab('en')?.textContent;
        mocks.write.mockImplementationOnce(() => { greeting('en', 'Newer'); return Promise.resolve(); });
        await expect(saveLocalizationDraft('en')).rejects.toThrow('Newer edits remain unsaved');
        expect(getLocalizationDraftTab('en')).toMatchObject({ dirty: true, savedTextContent: written });
        expect(getLocalizationDraftBundle('en')?.namespaces.intro.greeting).toBe('Newer');
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it('does not reconcile a pending save into the same-path reopened project', async () => {
        await prepareLocalizationDraft('en');
        greeting('en', 'Old draft');
        const writing = deferred<void>();
        mocks.write.mockReturnValueOnce(writing.promise);
        const saving = saveLocalizationDraft('en');
        await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
        useWorkbenchStore.getState().clearTabs();
        project();
        await prepareLocalizationDraft('en');
        greeting('en', 'Replacement draft');
        const replacement = getLocalizationDraftTab('en');
        writing.resolve();
        await expect(saving).rejects.toThrow('Project changed');
        expect(getLocalizationDraftTab('en')).toBe(replacement);
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it('does not reconcile into a closed and reopened same-ID tab within the session', async () => {
        await prepareLocalizationDraft('en');
        greeting('en', 'Draft');
        const writing = deferred<void>();
        mocks.write.mockReturnValueOnce(writing.promise);
        const saving = saveLocalizationDraft('en');
        await vi.waitFor(() => expect(mocks.write).toHaveBeenCalledTimes(1));
        const old = getLocalizationDraftTab('en')!;
        useWorkbenchStore.getState().closeTab(old.id);
        useWorkbenchStore.getState().openOrFocusTab(old);
        writing.resolve();
        await expect(saving).rejects.toThrow('Project changed');
        expect(getLocalizationDraftTab('en')?.savedTextContent).toBe(old.savedTextContent);
        expect(getLocalizationDraftTab('en')?.dirty).toBe(true);
    });

    it('reports a failed refresh after saving while retaining the successfully written baseline', async () => {
        await prepareLocalizationDraft('en');
        greeting('en', 'Saved');
        loadManifest.mockResolvedValueOnce(false);
        await expect(saveLocalizationDraft('en')).rejects.toThrow('refreshing the project failed');
        expect(getLocalizationDraftTab('en')).toMatchObject({ dirty: false, savedTextContent: disk.get(enPath) });
    });

    it('rejects a stale refresh without changing the replacement session', async () => {
        await prepareLocalizationDraft('en');
        greeting('en', 'Saved');
        const loading = deferred<boolean>();
        loadManifest.mockReturnValueOnce(loading.promise);
        const saving = saveLocalizationDraft('en');
        await vi.waitFor(() => expect(loadManifest).toHaveBeenCalledTimes(1));
        useWorkbenchStore.getState().clearTabs();
        project();
        await prepareLocalizationDraft('en');
        greeting('en', 'Replacement');
        const replacement = getLocalizationDraftTab('en');
        loading.resolve(true);
        await expect(saving).rejects.toThrow('Project changed');
        expect(getLocalizationDraftTab('en')).toBe(replacement);
    });

    it('edits inline locales in the manifest draft without externalizing or losing sibling edits', async () => {
        project(true);
        await prepareLocalizationDraft('en');
        const tab = getLocalizationDraftTab('en')!;
        const raw = JSON.parse(tab.textContent!) as { title: string };
        raw.title = 'Other draft';
        useWorkbenchStore.getState().updateTabContent(tab.id, JSON.stringify(raw));
        greeting('en', 'Inline draft');
        await prepareLocalizationDraft('nl');
        greeting('nl', 'Dutch draft');
        expect(getLocalizationDraftTab('en')).toBe(getLocalizationDraftTab('nl'));
        await saveLocalizationDraft('en');
        const saved = JSON.parse(disk.get(manifestPath)!) as { localization: { locales: Record<string, LocaleBundle> }; title: string; };
        expect(saved.title).toBe('Other draft');
        expect(saved.localization.locales.en.namespaces.intro.greeting).toBe('Inline draft');
        expect(saved.localization.locales.nl.namespaces.intro.greeting).toBe('Dutch draft');
        expect(mocks.write).toHaveBeenCalledTimes(1);
        expect(mocks.mkdir).not.toHaveBeenCalled();
    });

    it('restores exact inline baseline bytes on revert but retains unrelated manifest drafts', async () => {
        project(true);
        await prepareLocalizationDraft('en');
        const baseline = getLocalizationDraftTab('en')?.savedTextContent;
        greeting('en', 'Changed');
        greeting('en', 'Hello');
        expect(getLocalizationDraftTab('en')).toMatchObject({ dirty: false, textContent: baseline });
        const tab = getLocalizationDraftTab('en')!;
        useWorkbenchStore.getState().updateTabContent(tab.id, JSON.stringify({ ...(JSON.parse(tab.textContent!) as Record<string, unknown>), title: 'Other draft' }));
        greeting('en', 'Changed');
        greeting('en', 'Hello');
        expect(getLocalizationDraftTab('en')?.dirty).toBe(true);
        expect(JSON.parse(getLocalizationDraftTab('en')!.textContent!) as unknown).toMatchObject({ title: 'Other draft' });
    });
});

describe('new locale creation safety', () => {
    it('can add a locale after closing a modified manifest and reopening its saved bytes', async () => {
        const workbench = useWorkbenchStore.getState();
        const manifest = { id: 'manifest', kind: 'manifest' as const, path: manifestPath, textContent: disk.get(manifestPath), title: 'game.json' };
        workbench.openOrFocusTab(manifest);
        workbench.updateTabContent(manifest.id, '{invalid');
        await expect(createLocalizationLocale('fr', { ...en, locale: 'fr' })).rejects.toThrow('unsaved');
        expect(mocks.write).not.toHaveBeenCalled();

        workbench.closeTab(manifest.id);
        workbench.openOrFocusTab(manifest);
        expect(useProjectStore.getState().isFileDirty(manifestPath)).toBe(false);
        await createLocalizationLocale('fr', { ...en, locale: 'fr' });
        expect(mocks.write.mock.calls.map(call => call[0])).toEqual(['/Game/locales/fr.json', manifestPath]);
        expect(JSON.parse(disk.get(manifestPath)!) as unknown).toMatchObject({ localization: { locales: { fr: '/locales/fr.json' } } });
    });

    it('creates the bundle before a guarded manifest reference and reconciles a clean manifest tab', async () => {
        const baseline = disk.get(manifestPath)!;
        useWorkbenchStore.getState().openOrFocusTab({ id: 'manifest', kind: 'manifest', path: manifestPath, textContent: baseline, title: 'game.json' });
        await createLocalizationLocale('fr', { ...en, locale: 'fr' });
        expect(mocks.write.mock.calls.map(call => call[0])).toEqual(['/Game/locales/fr.json', manifestPath]);
        expect(mocks.write).toHaveBeenNthCalledWith(1, '/Game/locales/fr.json', expect.any(String), { createOnly: true }, expect.any(Function));
        expect(mocks.write).toHaveBeenNthCalledWith(2, manifestPath, expect.any(String), { expectedContent: baseline }, expect.any(Function));
        expect(useWorkbenchStore.getState().tabs[0]).toMatchObject({ dirty: false, savedTextContent: disk.get(manifestPath), textContent: disk.get(manifestPath) });
    });

    it.each(['EN', 'e/n'])('rejects normalized filename collision for %s', async name => {
        const configuredName = name === 'e/n' ? 'e?n' : 'en';
        useProjectStore.setState({ locales: { [configuredName]: { ...en, locale: configuredName } } });
        disk.set(manifestPath, JSON.stringify({ localization: { locales: { [configuredName]: { ...en, locale: configuredName } } } }));
        await expect(createLocalizationLocale(name, { ...en, locale: name })).rejects.toThrow('conflicts');
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it('blocks dirty manifest aliases before creating a bundle', async () => {
        const raw = disk.get(manifestPath)!;
        useWorkbenchStore.getState().openOrFocusTab({ id: 'raw', kind: 'text', path: '/Game/./game.json', textContent: raw, title: 'raw' });
        useWorkbenchStore.getState().updateTabContent('raw', raw);
        await expect(createLocalizationLocale('fr', { ...en, locale: 'fr' })).rejects.toThrow('unsaved');
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it('leaves a manifest untouched when exclusive bundle creation fails', async () => {
        const manifest = disk.get(manifestPath);
        disk.set('/Game/locales/fr.json', 'unrelated');
        await expect(createLocalizationLocale('fr', { ...en, locale: 'fr' })).rejects.toThrow('Already exists');
        expect(disk.get(manifestPath)).toBe(manifest);
        expect(disk.get('/Game/locales/fr.json')).toBe('unrelated');
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it('reports and retains a created file after manifest conflict', async () => {
        const manifest = disk.get(manifestPath);
        mocks.write.mockImplementationOnce((path: string, text: string) => { disk.set(path, text); return Promise.resolve(); });
        mocks.write.mockRejectedValueOnce(new Error('External change'));
        await expect(createLocalizationLocale('fr', { ...en, locale: 'fr' })).rejects.toThrow('Locale file was created at /Game/locales/fr.json');
        expect(disk.get(manifestPath)).toBe(manifest);
        expect(JSON.parse(disk.get('/Game/locales/fr.json')!) as unknown).toMatchObject({ locale: 'fr' });
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it('stops before bundle creation after a stale manifest read', async () => {
        const reading = deferred<string>();
        mocks.read.mockReturnValueOnce(reading.promise);
        const creating = createLocalizationLocale('fr', { ...en, locale: 'fr' });
        project();
        reading.resolve(disk.get(manifestPath)!);
        await expect(creating).rejects.toThrow('Project changed');
        expect(mocks.mkdir).not.toHaveBeenCalled();
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it('stops before bundle creation after a project switch during mkdir', async () => {
        mocks.mkdir.mockImplementationOnce(() => { project(); return Promise.resolve(); });
        await expect(createLocalizationLocale('fr', { ...en, locale: 'fr' })).rejects.toThrow('Project changed');
        expect(mocks.write).not.toHaveBeenCalled();
    });

    it('retains the partial bundle and does not write a manifest after a project switch during creation', async () => {
        const manifest = disk.get(manifestPath);
        mocks.write.mockImplementationOnce((path: string, text: string) => { disk.set(path, text); project(); return Promise.resolve(); });
        await expect(createLocalizationLocale('fr', { ...en, locale: 'fr' })).rejects.toThrow('Locale file was created at /Game/locales/fr.json');
        expect(mocks.write).toHaveBeenCalledTimes(1);
        expect(disk.get(manifestPath)).toBe(manifest);
        expect(loadManifest).not.toHaveBeenCalled();
    });

    it('retains the partial bundle when a new manifest draft appears during creation', async () => {
        mocks.write.mockImplementationOnce((path: string, text: string) => {
            disk.set(path, text);
            useProjectStore.getState().markFileDirty(manifestPath);
            return Promise.resolve();
        });
        await expect(createLocalizationLocale('fr', { ...en, locale: 'fr' })).rejects.toThrow('unsaved or newer edits');
        expect(mocks.write).toHaveBeenCalledTimes(1);
        expect(loadManifest).not.toHaveBeenCalled();
    });
});


describe('special localization keys through file drafts', () => {
    it.each([['__proto__', true], ['constructor', true], ['__proto__', false], ['constructor', false]] as const)('edits, saves and reloads locale %s (inline=%s) without losing any own key', async (locale, inline) => {
        const beforePrototype = Object.getOwnPropertyDescriptors(Object.prototype);
        const beforeConstructor = Object.getOwnPropertyDescriptors(Object);
        const path = inline ? manifestPath : `/Game/locales/${locale}.json`;
        const bundle = special(locale);
        disk.set(manifestPath, JSON.stringify({ localization: { locales: Object.fromEntries([[locale, inline ? bundle : `/locales/${locale}.json`]]) } }));
        if (!inline) disk.set(path, JSON.stringify(bundle));
        const loaded = await reopen();
        expect(Object.hasOwn(loaded.locales, locale)).toBe(true);
        expect(Object.hasOwn(loaded.localePaths, locale)).toBe(true);
        expect(ownLocalizationValue(loaded.locales, locale)).toEqual(bundle);
        loadManifest.mockImplementation(async () => { useProjectStore.setState(await loadProjectManifest('/Game')); return true; });
        if (inline) useProjectStore.setState({ localePaths: {} });
        const tab = await prepareLocalizationDraft(locale);
        expect(tab.path).toBe(path);
        editLocalizationDraft(locale, value => updateLocaleBundleEntries(value, { [localizationEntryKey('__proto__', '__proto__')]: 'Edited', [localizationEntryKey('constructor', 'constructor')]: 'Edited too' }));
        const edited = getLocalizationDraftBundle(locale)!;
        expect(ownLocalizationText(edited, '__proto__', '__proto__')).toBe('Edited');
        expect(ownLocalizationText(edited, 'constructor', 'constructor')).toBe('Edited too');
        expect(Object.hasOwn(edited, '__proto__')).toBe(true);
        await saveLocalizationDraft(locale);
        expect(getLocalizationDraftTab(locale)?.dirty).toBe(false);
        const reloaded = await reopen();
        expect(ownLocalizationValue(reloaded.locales, locale)).toEqual(edited);
        expect(getLocalizationDraftBundle(locale)).toEqual(edited);
        expect(Object.getOwnPropertyDescriptors(Object.prototype)).toEqual(beforePrototype);
        expect(Object.getOwnPropertyDescriptors(Object)).toEqual(beforeConstructor);
    });

    it.each(['__proto__', 'constructor'])('creates and reloads a new special locale (%s)', async locale => {
        loadManifest.mockImplementation(async () => { useProjectStore.setState(await loadProjectManifest('/Game')); return true; });
        await createLocalizationLocale(locale, special(locale));
        expect(Object.hasOwn(useProjectStore.getState().locales, locale)).toBe(true);
        expect(ownLocalizationValue(useProjectStore.getState().locales, locale)).toEqual(special(locale));
        const raw = JSON.parse(disk.get(manifestPath)!) as { localization: { locales: Record<string, unknown> } };
        expect(Object.hasOwn(raw.localization.locales, locale)).toBe(true);
    });

    it('refuses inherited locale names instead of adopting a prototype value', () => {
        expect(() => getLocalizationDraftBundle('constructor')).toThrow('unavailable');
        expect(() => getLocalizationSavedBundle('__proto__')).toThrow('unavailable');
    });
});


it('restores independent colon-containing entries from unchanged raw recovery snapshots', async () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? '', setItem: (key: string, value: string) => { data.set(key, value); } };
    useSettingsStore.getState().setRecoveryEnabled(true);
    stopRecovery = startRecoverySession(storage);
    await prepareLocalizationDraft('en');
    editLocalizationDraft('en', bundle => updateLocaleBundleEntries(bundle, { [localizationEntryKey('a:b', 'c')]: 'One', [localizationEntryKey('a', 'b:c')]: 'Two' }));
    const raw = getLocalizationDraftTab('en')!.textContent;
    const recovered = readDrafts(storage)[0];
    expect(recovered.files[0].text).toBe(raw);
    useProjectStore.getState().setProject(undefined, []);
    useWorkbenchStore.getState().clearTabs();
    project();
    const offer = { draftId: recovered.id, files: recovered.files, generation: useProjectStore.getState().projectGeneration, projectPath: '/Game' };
    useRecoveryStore.setState({ offer });
    expect(restoreRecoveryDraft(offer)).toBe(true);
    expect(getLocalizationDraftTab('en')!.textContent).toBe(raw);
    expect(ownLocalizationText(getLocalizationDraftBundle('en'), 'a:b', 'c')).toBe('One');
    expect(ownLocalizationText(getLocalizationDraftBundle('en'), 'a', 'b:c')).toBe('Two');
    expect(mocks.write).not.toHaveBeenCalled();
});

async function reopen() {
    const data = await loadProjectManifest('/Game');
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject('/Game', [], data);
    return data;
}

function special(locale: string): LocaleBundle {
    return { ...JSON.parse('{"__proto__":{"source":"Keep"},"sourceMetadata":{"constructor":{"__proto__":"Metadata"}},"namespaces":{"__proto__":{"__proto__":"Proto","constructor":"Constructor"},"constructor":{"__proto__":"Other","constructor":"Also"}}}') as LocaleBundle, locale };
}


describe('localization review metadata draft ownership', () => {
    it('rejects a transform that replaces the project lifetime or closes and reopens the backing editor', async () => {
        await prepareLocalizationDraft('en');
        const before = getLocalizationDraftTab('en')!;
        expect(() => editLocalizationDraft('en', bundle => {
            useWorkbenchStore.setState({ tabs: [{ ...before }] });
            return { ...bundle, sourceHashes: { intro: { greeting: 'future:new' } } };
        })).toThrow(/editor changed/);
        expect(getLocalizationDraftTab('en')?.textContent).toBe(before.textContent);
        expect(() => editLocalizationDraft('en', bundle => {
            useProjectStore.setState(state => ({ projectGeneration: state.projectGeneration + 1 }));
            return { ...bundle, sourceHashes: { intro: { greeting: 'future:new' } } };
        })).toThrow(/Project changed/);
        expect(getLocalizationDraftTab('en')?.textContent).toBe(before.textContent);
    });
    it('saves and reloads additive marker metadata while preserving targets and unknown raw metadata', async () => {
        const data = { ...en, notes: { author: 'Keep' }, sourceHashes: Object.fromEntries([['__proto__', { constructor: 'future:keep' }]]) };
        disk.set(enPath, JSON.stringify(data));
        await prepareLocalizationDraft('en');
        editLocalizationDraft('en', bundle => ({ ...bundle, sourceHashes: { ...bundle.sourceHashes, intro: { greeting: 'sha256-v1:' + 'a'.repeat(64) } } }));
        await saveLocalizationDraft('en');
        useWorkbenchStore.getState().clearTabs();
        await prepareLocalizationDraft('en');
        expect(getLocalizationDraftBundle('en')).toMatchObject(data);
        expect(getLocalizationDraftBundle('en')?.sourceHashes?.intro.greeting).toBe('sha256-v1:' + 'a'.repeat(64));
    });
});


it('refuses prune saving when the guarded source is replaced during preparation', async () => {
    await prepareLocalizationDraft('en');
    greeting('en', 'Changed');
    const before = disk.get(enPath);
    await expect(saveLocalizationDraft('en', () => false)).rejects.toThrow(/source changed/);
    expect(disk.get(enPath)).toBe(before);
    expect(getLocalizationDraftTab('en')?.dirty).toBe(true);
});


describe('testing locale create-only policy', () => {
    it.each([undefined, 'en'])('preserves configured default %s when creating a new pseudo catalog', async defaultLocale => {
        const original = { localization: { ...(defaultLocale ? { defaultLocale } : {}), locales: { en: '/locales/en.json' } }, title: 'Game' };
        disk.set(manifestPath, JSON.stringify(original));
        await createLocalizationLocale('qps-ploc', { locale: 'qps-ploc', namespaces: { intro: { greeting: 'Ĥéļļö~' } } }, { preserveDefault: true });
        const written = JSON.parse(disk.get(manifestPath)!) as { localization: { defaultLocale?: string } };
        expect(written.localization.defaultLocale).toBe(defaultLocale);
        expect(Object.hasOwn(written.localization, 'defaultLocale')).toBe(defaultLocale !== undefined);
        expect(JSON.parse(disk.get('/Game/locales/qps-ploc.json')!)).toEqual({ locale: 'qps-ploc', namespaces: { intro: { greeting: 'Ĥéļļö~' } } });
        expect(disk.get(enPath)).toBe(`${JSON.stringify(en, undefined, 2)}\n`);
    });

    it('refuses source replacement before creation and preserves a newly written orphan when source changes before manifest commit', async () => {
        const candidate = { locale: 'qps-ploc', namespaces: { intro: { greeting: 'Testing' } } };
        await expect(createLocalizationLocale('qps-ploc', candidate, { isCurrent: () => false, preserveDefault: true })).rejects.toThrow(/source changed/);
        expect(disk.has('/Game/locales/qps-ploc.json')).toBe(false);
        let current = true;
        const baseline = disk.get(manifestPath);
        const nativeWrite = mocks.write.getMockImplementation()!;
        mocks.write.mockImplementation(async (...arguments_) => {
            await nativeWrite(...arguments_);
            if (arguments_[0] === '/Game/locales/qps-ploc.json') current = false;
        });
        await expect(createLocalizationLocale('qps-ploc', candidate, { isCurrent: () => current, preserveDefault: true })).rejects.toThrow(/Locale file was created/);
        expect(disk.get(manifestPath)).toBe(baseline);
        expect(disk.has('/Game/locales/qps-ploc.json')).toBe(true);
        await expect(createLocalizationLocale('qps-ploc', candidate, { preserveDefault: true })).rejects.toThrow();
        expect(JSON.parse(disk.get('/Game/locales/qps-ploc.json')!)).toEqual(candidate);
    });

    it('fences reentrant project replacement inside the source ownership callback before file creation', async () => {
        await expect(createLocalizationLocale('qps-ploc', { locale: 'qps-ploc', namespaces: {} }, { isCurrent: () => {
            useProjectStore.setState(state => ({ projectGeneration: state.projectGeneration + 1 })); return true;
        }, preserveDefault: true })).rejects.toThrow(/Project changed/);
        expect(disk.has('/Game/locales/qps-ploc.json')).toBe(false);
    });
});
