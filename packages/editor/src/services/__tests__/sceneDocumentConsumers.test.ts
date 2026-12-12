import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const files = vi.hoisted(() => ({ read: vi.fn<(path: string) => Promise<string>>(), write: vi.fn() }));
vi.mock('../fs', async importOriginal => ({ ...await importOriginal<typeof import('../fs')>(), fsReadDirectory: () => Promise.resolve([]), fsReadTextFile: files.read, fsWriteTextFile: files.write }));
vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import { loadProjectManifest } from '../../store/project/projectPreparation';
import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { saveProjectBeforeExport } from '../exportPreflight';
import { restoreRecoveryDraft } from '../recovery/recoverySession';
import { useRecoveryStore } from '../recovery/recoveryState';
import { refreshReferenceScannerState } from '../referenceScanner/refresh';
import { currentSceneDocument } from '../sceneDocuments/authority';
import { flushSceneDocument } from '../sceneDocuments/compilation';
import { queueSceneDocumentText } from '../sceneDocuments/drafts';
import { commitSceneMutation } from '../sceneDocuments/mutations';
import { openWriterSceneDocument } from '../sceneDocuments/open';
import * as reader from '../sceneDocuments/reader';
import { saveWriterSceneDocument } from '../sceneDocuments/save';
import { prepareStoryMap } from '../storyMap/storyMapProject';

const path = '/Game/intro.zerith';
const source = 'scene intro\naria: "Original" [lineId="original"]\n';
const disk = new Map<string, string>();
const adoptionType = 'plugin.adoption-test';

beforeEach(async () => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject(undefined, []);
    disk.clear();
    disk.set('/Game/game.json', JSON.stringify({ scenes: { intro: 'intro.zerith' }, startScene: 'intro' }));
    disk.set(path, source);
    files.read.mockReset().mockImplementation(file => Promise.resolve(disk.get(file) ?? ''));
    files.write.mockReset().mockImplementation((file: string, text: string) => { disk.set(file, text); return Promise.resolve(); });
    useProjectStore.getState().setProject('/Game', [], await loadProjectManifest('/Game'));
    useWorkbenchStore.getState().setLastScriptView('json');
    await openWriterSceneDocument(path, 'json');
    vi.useFakeTimers();
});

afterEach(() => {
    delete SchemaRegistry.schemas[adoptionType];
    useWorkbenchStore.getState().clearTabs();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it('preserves an explicitly requested writer selection without borrowing the caller path array', async () => {
    const selection = [0];
    await openWriterSceneDocument(path, 'json', () => true, selection);
    selection[0] = 1;
    expect(useWorkbenchStore.getState().activeTab()?.jsonSelectionPath).toEqual([0]);
    expect(useScriptStore.getState().selectedNodePath).toEqual([0]);
});

it('does not apply writer selection when its requester retires during the file read', async () => {
    let owns = true;
    files.read.mockImplementation(file => { owns = false; return Promise.resolve(disk.get(file) ?? ''); });
    await openWriterSceneDocument(path, 'json', () => owns, [0]);
    expect(useWorkbenchStore.getState().activeTab()?.jsonSelectionPath).toBeUndefined();
});

it.each(['blur', 'visual view'])('reuses the settled stock Writer record on %s without parsing or publishing', purpose => {
    const settled = currentSceneDocument(path);
    expect(settled?.result?.success).toBe(true);
    const compile = vi.spyOn(reader, 'compileSceneDocument');
    const snapshot = useProjectStore.getState();
    expect(flushSceneDocument(path, purpose)).toBe(settled);
    expect(compile).not.toHaveBeenCalled();
    expect(useProjectStore.getState()).toBe(snapshot);
});

it('settles exactly one pending draft when blur is followed by a Timeline switch', async () => {
    const compile = vi.spyOn(reader, 'compileSceneDocument');
    const pending = queueSceneDocumentText(path, source.replace('Original', 'New draft'));
    const settled = flushSceneDocument(path, 'blur');
    expect(settled).toMatchObject({ revision: pending.revision, status: 'settled', text: pending.text });
    expect(settled?.result?.success).toBe(true);
    expect(flushSceneDocument(path, 'visual view')).toBe(settled);
    await vi.advanceTimersByTimeAsync(200);
    expect(compile).toHaveBeenCalledExactlyOnceWith(path, pending.text, pending.revision, pending.epoch);
    expect(useScriptStore.getState().rootScript[0]).toMatchObject({ text: 'New draft' });
});

it('reparses on a Timeline switch when the settled schema revision is stale', () => {
    const settled = currentSceneDocument(path);
    SchemaRegistry.register('set', SchemaRegistry.schemas.set);
    const compile = vi.spyOn(reader, 'compileSceneDocument');
    const refreshed = flushSceneDocument(path, 'visual view');
    expect(refreshed).not.toBe(settled);
    expect(refreshed).toMatchObject({ schemaRevision: SchemaRegistry.revision, status: 'settled' });
    expect(compile).toHaveBeenCalledOnce();
});

it('does not apply a writer selection after a schema callback retires its requester', async () => {
    let owns = true;
    SchemaRegistry.register(adoptionType, z.looseObject({ type: z.literal(adoptionType) }).superRefine(() => { owns = false; }));
    disk.set(path, source + `command {"type":"${adoptionType}"}\n`);
    await openWriterSceneDocument(path, 'json', () => owns, [0]);
    expect(useWorkbenchStore.getState().activeTab()?.jsonSelectionPath).toBeUndefined();
});

describe.each(['open', 'recovery'] as const)('%s writer adoption ownership', adoption => {
    const candidate = source.replace('Original', 'Adoption candidate') + `command {"type":"${adoptionType}"}\n`;
    const offer = () => ({ draftId: 'adoption', files: [{ kind: 'script' as const, path, savedText: source, text: candidate, title: 'intro' }], generation: useProjectStore.getState().projectGeneration, projectPath: '/Game' });
    const adopt = async () => {
        if (adoption === 'open') { disk.set(path, candidate); await openWriterSceneDocument(path, 'timeline'); return; }
        const draft = offer();
        useRecoveryStore.setState({ offer: draft });
        expect(restoreRecoveryDraft(draft)).toBe(false);
        expect(useRecoveryStore.getState().offer).toBe(draft);
    };

    it.each(['project ABA', 'tab lifetime'] as const)('rejects %s replacement during a registered refinement', async replacement => {
        let invoked = false;
        SchemaRegistry.register(adoptionType, z.looseObject({ type: z.literal(adoptionType) }).superRefine(() => {
            if (invoked) return;
            invoked = true;
            if (replacement === 'project ABA') {
                useProjectStore.getState().setProject('/Other', []);
                useProjectStore.getState().setProject('/Game', []);
            } else {
                const tab = useWorkbenchStore.getState().activeTab()!;
                useWorkbenchStore.getState().closeTab(tab.id);
                useWorkbenchStore.getState().openOrFocusTab({ ...tab, dirty: false, savedTextContent: source, textContent: source });
            }
        }));
        await adopt();
        expect(invoked).toBe(true);
        expect(currentSceneDocument(path)?.text).not.toBe(candidate);
        expect(useProjectStore.getState().activeFile).toBeUndefined();
        expect(useScriptStore.getState().rootScript).toEqual([]);
        if (replacement === 'tab lifetime') expect(useWorkbenchStore.getState().activeTab()?.textContent).toBe(source);
    });

    it('does not reactivate a writer after a publication listener selects another tab', async () => {
        SchemaRegistry.register(adoptionType, z.looseObject({ type: z.literal(adoptionType) }));
        const unsubscribe = useProjectStore.subscribe(state => {
            if (state.sceneDocuments[reader.sceneDocumentKey(path)]?.text !== candidate) return;
            useWorkbenchStore.getState().openOrFocusTab({ id: 'note', kind: 'text', path: '/Game/note.txt', textContent: 'Note', title: 'Note' });
            if (state.activeFile) useProjectStore.getState().clearActiveFile();
        });
        try { await adopt(); }
        finally { unsubscribe(); }
        expect(useWorkbenchStore.getState().activeTabId).toBe('note');
        expect(useProjectStore.getState().activeFile).toBeUndefined();
        expect(useScriptStore.getState().rootScript).toEqual([]);
    });
});

describe('exact writer draft consumer boundaries', () => {
    it('reopens a canonical alias using the existing tab path and one coherent document lifetime', async () => {
        const tab = useWorkbenchStore.getState().activeTab()!;
        const alias = '/Game/scenes/../intro.zerith';
        disk.set(alias, source);
        await openWriterSceneDocument(alias, 'json');
        expect(useWorkbenchStore.getState().activeTab()).toMatchObject({ id: tab.id, path });
        expect(useWorkbenchStore.getState().tabs).toHaveLength(1);
        expect(useProjectStore.getState().activeFile).toBe(path);
        expect(currentSceneDocument(path)).toMatchObject({ path, status: 'settled', text: source });
        expect(useScriptStore.getState().rootScript[0]).toMatchObject({ text: 'Original' });
    });

    it('clears both selection layers and pending deletion after changed raw source settles', () => {
        useEditorStore.setState({ pendingDeleteRequest: { paths: [[0]], source: 'keyboard' }, selectedNodePaths: [[0]], selectionAnchorPath: [0] });
        useScriptStore.setState({ selectedNodePath: [0] });
        queueSceneDocumentText(path, source.replace('scene intro\n', 'scene intro\n: "Inserted" [lineId="inserted"]\n'));
        flushSceneDocument(path, 'test');
        expect(useEditorStore.getState()).toMatchObject({ pendingDeleteRequest: undefined, selectedNodePaths: [], selectionAnchorPath: undefined });
        expect(useScriptStore.getState().selectedNodePath).toBeUndefined();
    });

    it('preserves Timeline selection for equal raw source and explicit visual scalar edits', () => {
        useEditorStore.setState({ selectedNodePaths: [[0]], selectionAnchorPath: [0] });
        queueSceneDocumentText(path, source + '# comment\n');
        flushSceneDocument(path, 'test');
        expect(useEditorStore.getState().selectedNodePaths).toEqual([[0]]);
        commitSceneMutation({ kind: 'patch', patch: { text: 'Visual' }, path: [0] });
        expect(useEditorStore.getState().selectedNodePaths).toEqual([[0]]);
    });

    it('does not install old projection after a selection listener replaces the project', () => {
        useEditorStore.setState({ selectedNodePaths: [[0]] });
        const unsubscribe = useEditorStore.subscribe(state => {
            if (state.selectedNodePaths.length === 0) useProjectStore.getState().setProject('/Other', []);
        });
        try {
            queueSceneDocumentText(path, source.replace('Original', 'Changed'));
            flushSceneDocument(path, 'test');
        } finally { unsubscribe(); }
        expect(useProjectStore.getState().projectPath).toBe('/Other');
        expect(useScriptStore.getState().rootScript).toEqual([]);
    });

    it.each(['flush', 'open'] as const)('retires validation when a selection listener changes command schemas during %s', async action => {
        useEditorStore.setState({ selectedNodePaths: [[0]] });
        let changed = false;
        const unsubscribe = useEditorStore.subscribe(state => {
            if (state.selectedNodePaths.length > 0 || changed) return;
            changed = true;
            SchemaRegistry.register(adoptionType, z.looseObject({ type: z.literal(adoptionType) }));
        });
        try {
            if (action === 'open') {
                disk.set(path, source.replace('Original', 'Changed'));
                await openWriterSceneDocument(path, 'json');
            } else {
                queueSceneDocumentText(path, source.replace('Original', 'Changed'));
                flushSceneDocument(path, 'test');
            }
        } finally { unsubscribe(); }
        expect(changed).toBe(true);
        expect(currentSceneDocument(path)?.status).toBe('unavailable');
        expect(useScriptStore.getState().rootScript).toEqual([]);
    });

    it('reuses a dirty pending source on activation and maps no old routes or parsed draft', async () => {
        const compile = vi.spyOn(reader, 'compileSceneDocument');
        const text = 'scene intro\njump next\n';
        const pending = queueSceneDocumentText(path, text);
        const tabs = useWorkbenchStore.getState().tabs;
        const { map } = prepareStoryMap(useProjectStore.getState(), tabs);
        expect(map.edges).toEqual([]);
        expect(map.nodes.find(node => node.id === 'scene:intro')?.missing).toBe(true);
        expect(map.issues.join('\n')).toContain('pending validation');
        await openWriterSceneDocument(path, 'json');
        expect(currentSceneDocument(path)).toBe(pending);
        expect(compile).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);
        expect(currentSceneDocument(path)?.status).toBe('settled');
        expect(prepareStoryMap(useProjectStore.getState(), useWorkbenchStore.getState().tabs).map.edges[0]?.to).toBe('scene:next');
    });

    it('saves invalid pending bytes cleanly without borrowing IDs and blocks clean invalid export', async () => {
        const invalid = '# exact 🐈\r\naria: "unfinished';
        queueSceneDocumentText(path, invalid);
        await saveWriterSceneDocument(path);
        expect(disk.get(path)).toBe(invalid);
        expect(useWorkbenchStore.getState().activeTab()?.dirty).toBe(false);
        expect(useProjectStore.getState().dirtyFiles.size).toBe(0);
        expect(currentSceneDocument(path)?.result?.success).toBe(false);
        await expect(saveProjectBeforeExport('/Game', useProjectStore.getState)).rejects.toThrow('intro.zerith');
        expect(disk.get(path)).not.toContain('original');
    });

    it('settles exact pending input before a visual mutation and retains source comments', () => {
        queueSceneDocumentText(path, source.replace('Original', 'Pending') + '# retain\n');
        expect(commitSceneMutation({ kind: 'patch', patch: { text: 'Visual' }, path: [0] })).toBe(true);
        expect(useWorkbenchStore.getState().activeTab()?.textContent).toContain('aria: "Visual"');
        expect(useWorkbenchStore.getState().activeTab()?.textContent).toContain('# retain');
        expect(useScriptStore.getState().rootScript[0]).toMatchObject({ text: 'Visual' });
    });

    it('keeps a pending Writer timeline when the old inspector replaces the whole presentation field', () => {
        const pending = source.replace('lineId="original"', 'lineId="original", presentation={"startPose":"aria.current"}');
        queueSceneDocumentText(path, pending);
        expect(commitSceneMutation({ kind: 'patch', patch: { presentation: { endPose: 'aria.stale' } }, path: [0] })).toBe(true);
        expect(useWorkbenchStore.getState().activeTab()?.textContent).toBe(pending);
        expect(useScriptStore.getState().rootScript[0]).toMatchObject({ presentation: { startPose: 'aria.current' } });
    });

    it.each(['new.line', 'original'])('refuses an old inspector path when pending input replaces its command identity (%s)', lineId => {
        const pending = source.replace('scene intro\n', `scene intro\naria: "Inserted" [lineId="${lineId}"]\n`);
        queueSceneDocumentText(path, pending);
        expect(commitSceneMutation({ kind: 'patch', patch: { text: 'Old inspector edit' }, path: [0] })).toBe(true);
        expect(useWorkbenchStore.getState().activeTab()?.textContent).toBe(pending);
        if (lineId === 'original') expect(useScriptStore.getState().rootScript).toEqual([]);
        else expect(useScriptStore.getState().rootScript[0]).toMatchObject({ text: 'Inserted' });
    });

    it('flushes an invalid pending draft before a reference snapshot and never scans old arrays', async () => {
        queueSceneDocumentText(path, 'aria: "unfinished');
        await expect(refreshReferenceScannerState()).rejects.toThrow('Reference scan is incomplete');
        expect(currentSceneDocument(path)?.result?.success).toBe(false);
        expect(useProjectStore.getState().scenes).not.toHaveProperty('intro');
    });

    it('omits a mismatched writer draft without using loaded arrays or disk fallback', () => {
        const tab = useWorkbenchStore.getState().activeTab()!;
        useWorkbenchStore.getState().updateTabContent(tab.id, 'scene intro\njump stale\n');
        const { map, pending } = prepareStoryMap(useProjectStore.getState(), useWorkbenchStore.getState().tabs);
        expect(map.edges).toEqual([]);
        expect(pending).toEqual([]);
        expect(map.nodes.find(node => node.id === 'scene:intro')?.missing).toBe(true);
    });

    it('retains newer pending input when an earlier disk activation finishes', async () => {
        let complete!: (text: string) => void;
        files.read.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
        const opening = openWriterSceneDocument(path, 'json');
        const text = source.replace('Original', 'Newer');
        const pending = queueSceneDocumentText(path, text);
        complete(source);
        await opening;
        expect(currentSceneDocument(path)).toBe(pending);
        expect(useWorkbenchStore.getState().activeTab()?.textContent).toBe(text);
        expect(useWorkbenchStore.getState().activeTab()?.dirty).toBe(true);
    });

    it('invalidates a prior lifetime and compiles each recovered writer exactly once', async () => {
        queueSceneDocumentText(path, source.replace('Original', 'Pending'));
        const tab = useWorkbenchStore.getState().activeTab()!;
        useWorkbenchStore.getState().updateTabContent(tab.id, tab.textContent!, { markDirty: false });
        const text = source.replace('Original', 'Recovered');
        const offer = { draftId: 'draft', files: [{ kind: 'script' as const, path, savedText: source, text, title: 'intro' }], generation: useProjectStore.getState().projectGeneration, projectPath: '/Game' };
        useRecoveryStore.setState({ offer });
        const compile = vi.spyOn(reader, 'compileSceneDocument');
        expect(restoreRecoveryDraft(offer)).toBe(true);
        expect(compile).toHaveBeenCalledTimes(1);
        expect(currentSceneDocument(path)?.text).toBe(text);
        expect(useScriptStore.getState().rootScript[0]).toMatchObject({ text: 'Recovered' });
        await vi.advanceTimersByTimeAsync(1000);
        expect(compile).toHaveBeenCalledTimes(1);
    });
});
