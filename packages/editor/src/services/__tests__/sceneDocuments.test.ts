import { beforeEach, describe, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({
    read: vi.fn<(path: string) => Promise<string>>(),
    write: vi.fn<(path: string, text: string, options?: { expectedContent?: string }, current?: () => boolean, onWriteStart?: () => void) => Promise<void>>(),
}));
vi.mock('../fs', async importOriginal => ({ ...await importOriginal<typeof import('../fs')>(), fsReadDirectory: () => Promise.resolve([]), fsReadTextFile: fs.read, fsWriteTextFile: fs.write }));
vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { executeInspectorFieldPatchAction } from '../../store/actions/inspectorFieldActions';
import { loadProjectManifest } from '../../store/project/projectPreparation';
import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { activateWorkbenchTab } from '../activateWorkbenchTab';
import { saveProjectBeforeExport } from '../exportPreflight';
import { buildReferenceScannerState } from '../referenceScanner/refresh';
import { activeSceneDocument, currentSceneDocumentErrors, replaceSceneDocumentText } from '../sceneDocuments/authority';
import { openWriterSceneDocument } from '../sceneDocuments/open';
import { matchingWriterSave } from '../sceneDocuments/pendingSaves';
import { sceneDocumentKey, sceneDocumentModelPath } from '../sceneDocuments/reader';
import { saveWriterSceneDocument } from '../sceneDocuments/save';
import { prepareStoryMap } from '../storyMap/storyMapProject';

const path = '/Game/scenes/intro.zerith';
const source = '# Keep direction 🐈\r\nscene intro\r\nnamespace story.intro\r\naria:   "Old"   [lineId="stable"] # keep trailing note\r\naria: "Second" [lineId="second"]\r\n';
const disk = new Map<string, string>();

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}

async function project(broken = false) {
    disk.set('/Game/game.json', JSON.stringify({ scenes: { intro: '/scenes/intro.zerith', legacy: '/scenes/legacy.json', ...(broken ? { broken: '/scenes/broken.zerith' } : {}) }, startScene: 'intro' }));
    disk.set(path, source);
    disk.set('/Game/scenes/legacy.json', '[{"type":"dialogue","speaker":"","text":"Legacy","lineId":"legacy"}]');
    disk.set('/Game/scenes/broken.zerith', 'aria: "Unclosed');
    useProjectStore.getState().setProject('/Game', [], await loadProjectManifest('/Game'));
}

function tab() {
    return useWorkbenchStore.getState().tabs.find(entry => entry.path === path)!;
}

beforeEach(() => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject(undefined, []);
    disk.clear();
    fs.read.mockReset().mockImplementation(file => {
        if (!disk.has(file)) throw new Error(`Missing ${file}`);
        return Promise.resolve(disk.get(file)!);
    });
    fs.write.mockReset().mockImplementation((file, text, options, current) => {
        if (current && !current()) throw new Error('Project changed');
        if (options?.expectedContent !== undefined && options.expectedContent !== disk.get(file)) throw new Error('File changed on disk. Reopen it before saving.');
        disk.set(file, text);
        return Promise.resolve();
    });
});

describe('writer scene source authority', () => {
    it.each([String.raw`F:\Games\My VN\scenes\intro.zerith`, '/browser-game/scenes/intro.zerith'])('creates a stable source model URI for %s', file => {
        const uri = new URL(sceneDocumentModelPath(file));
        expect(uri.protocol).toBe('zerith-source:');
        expect(uri.hostname).toBe('document');
        expect(decodeURIComponent(uri.pathname.slice(1))).toBe(file);
        expect(sceneDocumentModelPath(file)).toBe(sceneDocumentModelPath(file));
    });
    it('opens a mixed project while keeping invalid DSL editable and unavailable as a compiled scene', async () => {
        await project(true);
        const state = useProjectStore.getState();
        expect(state.scenes.intro[0].text).toBe('Old');
        expect(state.scenes.legacy[0].text).toBe('Legacy');
        expect(state.scenes).not.toHaveProperty('broken');
        expect(state.scenePaths.broken).toBe('/Game/scenes/broken.zerith');
        expect(state.sceneDocuments[sceneDocumentKey('/Game/scenes/broken.zerith')].result?.success).toBe(false);
        await openWriterSceneDocument('/Game/scenes/broken.zerith');
        expect(useWorkbenchStore.getState().activeTab()?.textContent).toBe('aria: "Unclosed');
        expect(useScriptStore.getState().rootScript).toEqual([]);
        expect(currentSceneDocumentErrors().join('\n')).toContain('broken.zerith:1:');
        expect(fs.write).not.toHaveBeenCalled();
    });

    it('loads without rewriting source, and scalar edits plus undo/redo preserve exact comments and CRLF', async () => {
        await project();
        await openWriterSceneDocument(path);
        expect(tab().textContent).toBe(source);
        expect(tab().dirty).not.toBe(true);
        expect(useProjectStore.getState().dirtyFiles.size).toBe(0);
        useScriptStore.getState().updateNodeAtPath([0], { text: 'New 🐈' });
        const edited = source.replace('"Old"', '"New 🐈"');
        expect(tab().textContent).toBe(edited);
        expect(useProjectStore.getState().scenes.intro[0].text).toBe('New 🐈');
        expect(useScriptStore.getState().canUndo()).toBe(true);
        useScriptStore.getState().undo();
        expect(tab().textContent).toBe(source);
        expect(tab().dirty).toBe(false);
        useScriptStore.getState().redo();
        expect(tab().textContent).toBe(edited);
        expect(disk.get(path)).toBe(source);
    });

    it.each([
        '{ "type":"background", "assetUrl": "hall.png" }',
        '{ "type":"scene_change", "assetUrl": "plaza.png", "duration": 600 }',
        '{ "type":"sprite", "id":"evidence", "action":"show", "assetUrl": "letter.png" }',
    ])('sets and clears an alternative description without rewriting the raw command %s', async command => {
        await project();
        const original = `# Keep the scene note\r\ncommand ${command} # Keep the command note\r\n`;
        disk.set(path, original);
        await openWriterSceneDocument(path);

        const altText = 'A torn "Exhibit #2" envelope. 🐈\nA silver seal hangs loose.';
        executeInspectorFieldPatchAction({ index: 0, patch: { altText } });
        const inserted = original.replace(' } #', `, "altText": ${JSON.stringify(altText)} } #`);
        expect(tab().textContent).toBe(inserted);
        expect(useProjectStore.getState().scenes.intro[0].altText).toBe(altText);

        const maxLengthText = '🐈'.repeat(250);
        executeInspectorFieldPatchAction({ index: 0, patch: { altText: maxLengthText } });
        const replaced = inserted.replace(JSON.stringify(altText), JSON.stringify(maxLengthText));
        expect(tab().textContent).toBe(replaced);

        executeInspectorFieldPatchAction({ index: 0, patch: { altText: `${maxLengthText}!` } });
        expect(tab().textContent).toBe(replaced);
        expect(useProjectStore.getState().scenes.intro[0].altText).toBe(maxLengthText);
        expect(useEditorStore.getState().lastOperationStatus?.message).toContain('500');

        executeInspectorFieldPatchAction({ index: 0, patch: { altText: undefined } });
        expect(tab().textContent).toBe(original);
        expect(useProjectStore.getState().scenes.intro[0]).not.toHaveProperty('altText');
    });

    it('shares invalid raw drafts immediately and never permits visual edits against the last valid projection', async () => {
        await project();
        await openWriterSceneDocument(path);
        const invalid = source.replace('"Old"', '"Unclosed');
        replaceSceneDocumentText(path, invalid);
        expect(tab().textContent).toBe(invalid);
        expect(useScriptStore.getState().rootScript).toEqual([]);
        expect(useProjectStore.getState().scenes).not.toHaveProperty('intro');
        useScriptStore.getState().addNode({ speaker: '', text: 'Must not appear', type: 'dialogue' });
        useScriptStore.getState().updateNodeAtPath([0], { text: 'Must not replace' });
        expect(tab().textContent).toBe(invalid);
        expect(useScriptStore.getState().rootScript).toEqual([]);
        useScriptStore.getState().undo();
        expect(tab().textContent).toBe(source);
        expect(useScriptStore.getState().rootScript[0]).toMatchObject({ text: 'Old' });
    });

    it('persists exact invalid source but keeps compilation and export blocked after it becomes clean', async () => {
        await project();
        await openWriterSceneDocument(path);
        const invalid = '# Keep this invalid draft\r\naria: "Unclosed';
        replaceSceneDocumentText(path, invalid);
        await saveWriterSceneDocument(path);
        expect(disk.get(path)).toBe(invalid);
        expect(tab().dirty).toBe(false);
        expect(currentSceneDocumentErrors()).not.toEqual([]);
        await expect(saveProjectBeforeExport('/Game', useProjectStore.getState)).rejects.toThrow('intro.zerith');
        await expect(buildReferenceScannerState(useProjectStore.getState())).rejects.toThrow('incomplete');
    });

    it('applies explicit structural insert/delete/move intents without regenerating surrounding source', async () => {
        await project();
        await openWriterSceneDocument(path);
        useScriptStore.getState().addNodeAtPath([], { lineId: 'inserted', speaker: '', text: 'Inserted', type: 'dialogue' }, 1);
        expect(useProjectStore.getState().scenes.intro.map(command => command.text)).toEqual(['Old', 'Inserted', 'Second']);
        expect(tab().textContent).toContain('# Keep direction 🐈\r\n');
        expect(tab().textContent).toContain('aria:   "Old"   [lineId="stable"] # keep trailing note\r\n');
        useScriptStore.getState().moveNodeByPath([1], [], 3);
        expect(useProjectStore.getState().scenes.intro.map(command => command.text)).toEqual(['Old', 'Second', 'Inserted']);
        useScriptStore.getState().deleteNodeByPath([2]);
        expect(useProjectStore.getState().scenes.intro.map(command => command.text)).toEqual(['Old', 'Second']);
        expect(disk.get(path)).toBe(source);
    });

    it('duplicates with fresh stable IDs and fails closed for generic AST replacement', async () => {
        await project();
        await openWriterSceneDocument(path);
        useScriptStore.getState().duplicateNodeByPath([0]);
        expect(useScriptStore.getState().rootScript).toHaveLength(3);
        const ids = useProjectStore.getState().scenes.intro.map(command => command.lineId);
        expect(new Set(ids).size).toBe(3);
        expect(ids[0]).toBe('stable');
        const before = tab().textContent;
        useScriptStore.getState().setScript([]);
        useScriptStore.getState().updateActiveScript([]);
        expect(tab().textContent).toBe(before);
        expect(useScriptStore.getState().rootScript).toHaveLength(3);
    });

    it('duplicates opaque plugin collection payloads without stripping apparent narrative IDs', async () => {
        await project();
        await openWriterSceneDocument(path);
        const payload = { body: [{ lineId: 'metadata.line', speaker: '', text: 'Metadata', type: 'dialogue' }], commands: [{ id: 'metadata.choice', options: [{ id: 'metadata.option', labelId: 'metadata.label' }], type: 'choice' }], onTrue: [{ lineId: 'more.metadata', type: 'dialogue' }], type: 'plugin.metadata' };
        const text = `# Keep opaque source\r\ncommand ${JSON.stringify(payload)}\r\n`;
        replaceSceneDocumentText(path, text);
        useScriptStore.getState().duplicateNodeByPath([0]);
        expect(useProjectStore.getState().scenes.intro).toEqual([payload, payload]);
        expect(tab().textContent).toContain(text);
    });

    it('requires explicit nested unsets instead of silently retaining omitted inspector properties', async () => {
        await project();
        await openWriterSceneDocument(path);
        const text = source.replace('[lineId="stable"]', '[lineId="stable", voice={"assetUrl":"voice.ogg","cue":"old"}]');
        replaceSceneDocumentText(path, text);
        useScriptStore.getState().updateNodeAtPath([0], { voice: { assetUrl: 'new.ogg' } });
        expect(tab().textContent).toBe(text);
        expect(useEditorStore.getState().lastOperationStatus?.message).toContain('requires an explicit unset');
        const previousStatus = useEditorStore.getState().lastOperationStatus;
        useScriptStore.getState().updateNodeAtPath([0], { voice: { assetUrl: 'new.ogg', cue: undefined } });
        expect(tab().textContent).toBe(text.replace('"voice.ogg","cue":"old"', '"new.ogg"'));
        expect(useEditorStore.getState().lastOperationStatus).toBe(previousStatus);
        expect(useProjectStore.getState().scenes.intro[0].voice).toEqual({ assetUrl: 'new.ogg' });
        useScriptStore.getState().undo();
        expect(tab().textContent).toBe(text);
    });

    it('keeps inactive source drafts through tab activation and saves them using their current raw text', async () => {
        await project();
        await openWriterSceneDocument(path);
        replaceSceneDocumentText(path, source.replace('"Old"', '"Draft"'));
        const sourceTab = tab().id;
        useWorkbenchStore.getState().openOrFocusTab({ id: 'other', kind: 'text', path: '/Game/note.txt', textContent: 'Note', title: 'Note' });
        await activateWorkbenchTab(sourceTab);
        expect(tab().textContent).toContain('"Draft"');
        expect(useScriptStore.getState().rootScript[0]).toMatchObject({ text: 'Draft' });
        expect(await useProjectStore.getState().saveAllDirtyFiles()).toMatchObject({ failed: [], saved: [path], skipped: [] });
        expect(disk.get(path)).toBe(source.replace('"Old"', '"Draft"'));
    });

    it('retains newer typing during a save and rejects external conflicts without overwriting bytes', async () => {
        await project();
        await openWriterSceneDocument(path);
        const first = source.replace('"Old"', '"First"');
        const newer = source.replace('"Old"', '"Newer"');
        replaceSceneDocumentText(path, first);
        const gate = deferred<void>();
        fs.write.mockImplementationOnce(async (file, text, _options, _current, onWriteStart) => {
            onWriteStart?.();
            disk.set(file, text);
            await gate.promise;
        });
        const saving = saveWriterSceneDocument(path);
        const acknowledged = matchingWriterSave(path, first);
        expect(acknowledged).toBeDefined();
        expect(disk.get(path)).toBe(first);
        expect(tab().savedTextContent).toBe(source);
        replaceSceneDocumentText(path, newer);
        expect(matchingWriterSave(path, newer)).toBeUndefined();
        gate.resolve();
        await expect(acknowledged).resolves.toBe(true);
        await expect(saving).rejects.toThrow('Newer edits remain unsaved');
        expect(matchingWriterSave(path, first)).toBeUndefined();
        expect(disk.get(path)).toBe(first);
        expect(tab().textContent).toBe(newer);
        expect(tab().savedTextContent).toBe(first);
        disk.set(path, 'External sentinel');
        await expect(saveWriterSceneDocument(path)).rejects.toThrow('File changed on disk');
        expect(disk.get(path)).toBe('External sentinel');
        expect(tab().textContent).toBe(newer);
    });

    it('ignores a late source read after the project generation changes', async () => {
        await project();
        const pending = deferred<string>();
        fs.read.mockReturnValueOnce(pending.promise);
        const opening = openWriterSceneDocument(path);
        useProjectStore.getState().setProject('/Other', []);
        pending.resolve(source);
        await opening;
        expect(useWorkbenchStore.getState().tabs).toEqual([]);
        expect(useProjectStore.getState().activeFile).toBeUndefined();
    });

    it('accepts fresh disk bytes as the clean-tab baseline before editing and saving', async () => {
        await project();
        await openWriterSceneDocument(path);
        const external = source.replace('"Old"', '"External"');
        disk.set(path, external);
        await activateWorkbenchTab(tab().id);
        expect(tab().textContent).toBe(external);
        expect(tab().savedTextContent).toBe(external);
        useScriptStore.getState().updateNodeAtPath([0], { text: 'After refresh' });
        await saveWriterSceneDocument(path);
        expect(disk.get(path)).toBe(external.replace('"External"', '"After refresh"'));
    });

    it('refuses JSON mutation and undo fallback when the active writer document is missing', async () => {
        await project();
        useProjectStore.setState({ activeFile: '/Game/scenes/not-loaded.zerith' });
        useScriptStore.getState().loadProjection([{ speaker: '', text: 'Current', type: 'dialogue' }]);
        const current = useScriptStore.getState().rootScript;
        useScriptStore.setState({ past: [[{ speaker: '', text: 'Old JSON', type: 'dialogue' }]] });
        useScriptStore.getState().addNode({ speaker: '', text: 'Wrong fallback', type: 'dialogue' });
        useScriptStore.getState().updateNodeAtPath([0], { text: 'Wrong fallback' });
        useScriptStore.getState().undo();
        expect(useScriptStore.getState().rootScript).toBe(current);
        expect(useScriptStore.getState().canUndo()).toBe(false);
    });

    it('maps valid DSL and reports an invalid draft without falling back to a loaded route', async () => {
        await project();
        await openWriterSceneDocument(path);
        const valid = prepareStoryMap(useProjectStore.getState(), useWorkbenchStore.getState().tabs);
        expect(valid.map.nodes.find(node => node.id === 'scene:intro')?.missing).not.toBe(true);
        replaceSceneDocumentText(path, 'aria: "Unclosed');
        const invalid = prepareStoryMap(useProjectStore.getState(), useWorkbenchStore.getState().tabs);
        expect(invalid.map.nodes.find(node => node.id === 'scene:intro')?.missing).toBe(true);
        expect(invalid.map.issues.join('\n')).not.toContain('Showing its loaded version');
        expect(activeSceneDocument()?.result?.success).toBe(false);
    });

    it('evicts large source history by retained UTF-16 bytes as well as entry count', async () => {
        await project();
        await openWriterSceneDocument(path);
        const chapterComment = `# ${'x'.repeat(1024 * 1024)}\n`;
        for (let index = 0; index < 12; index++) replaceSceneDocumentText(path, `${chapterComment}: "Revision ${index}" [lineId="large"]`);
        let undos = 0;
        while (useScriptStore.getState().canUndo() && undos < 100) {
            useScriptStore.getState().undo();
            undos++;
        }
        expect(undos).toBeGreaterThan(0);
        expect(undos).toBeLessThanOrEqual(8);
        expect(tab().textContent).not.toBe(source);
        expect(activeSceneDocument()?.result?.success).toBe(true);
    });
});
