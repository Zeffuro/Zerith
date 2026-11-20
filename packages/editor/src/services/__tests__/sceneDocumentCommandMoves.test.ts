import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { useProjectStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { currentSceneDocument, publishSceneDocument, travelSceneDocumentHistory } from '../sceneDocuments/authority';
import { sceneDocumentEpoch } from '../sceneDocuments/compilation';
import { sceneDocumentHistoryFor } from '../sceneDocuments/history';
import { commitSceneMutation } from '../sceneDocuments/mutations';
import { compileSceneDocument } from '../sceneDocuments/reader';

const path = '/Game/command-moves.zerith';
const object = String.raw`{ "type":"dialogue", "speaker":"aria", "text":"Voiced 🐈", "lineId":"stable", "voice":{"assetUrl":"voice.ogg"}, "opaque":{"body":[1,  2],"escaped":"\u0041"} }`;

function open(source: string) {
    useWorkbenchStore.getState().openOrFocusTab({ id: path, kind: 'script', path, textContent: source, title: 'command-moves' });
    useWorkbenchStore.getState().updateTabContent(path, source, { markDirty: false });
    publishSceneDocument(compileSceneDocument(path, source, 0, sceneDocumentEpoch(path)), true);
}

beforeEach(() => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject('/Game', []);
    useProjectStore.setState({ scenePaths: { intro: path } });
});

afterEach(() => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject(undefined, []);
});

describe('cross-notation command move source authority transport', () => {
    it('keeps exact raw text, IDs and opaque payload through visual moves and source undo/redo', () => {
        const source = `# Original file\r\ncommand {"type":"block","commands":[${object}]} # Owner\r\n`;
        const wrapped = `# Original file\r\ncommand {"type":"block","commands":[]} # Owner\r\ncommand ${object}\r\n`;
        open(source);
        expect(commitSceneMutation({ index: 1, kind: 'move', parentPath: [], paths: [[0, 'commands', 0]] })).toBe(true);
        expect(currentSceneDocument(path)?.text).toBe(wrapped);
        expect(useWorkbenchStore.getState().activeTab()).toMatchObject({ dirty: true, savedTextContent: source, textContent: wrapped });
        expect(sceneDocumentHistoryFor(path).past).toEqual([source]);
        expect(travelSceneDocumentHistory('undo')).toBe(true);
        expect(currentSceneDocument(path)?.text).toBe(source);
        expect(useWorkbenchStore.getState().activeTab()?.dirty).toBe(false);
        expect(travelSceneDocumentHistory('redo')).toBe(true);
        expect(currentSceneDocument(path)?.text).toBe(wrapped);
        expect(commitSceneMutation({ index: 0, kind: 'move', parentPath: [0, 'commands'], paths: [[1]] })).toBe(true);
        expect(currentSceneDocument(path)?.text).toBe(source);
        const record = currentSceneDocument(path);
        expect(record?.status).toBe('settled');
        expect(record?.result?.success && record.result.scene.commands[0].commands).toEqual([JSON.parse(object)]);
        expect(travelSceneDocumentHistory('undo')).toBe(true);
        expect(currentSceneDocument(path)?.text).toBe(wrapped);
        expect(travelSceneDocumentHistory('redo')).toBe(true);
        expect(currentSceneDocument(path)?.text).toBe(source);
    });

    it('refuses comment-bearing unwrap without changing raw text, dirty state or history', () => {
        const source = `command {"type":"block","commands":[]}\r\n# Attached direction\r\ncommand ${object} # Keep trailing\r\n`;
        open(source);
        const record = currentSceneDocument(path);
        expect(commitSceneMutation({ index: 0, kind: 'move', parentPath: [0, 'commands'], paths: [[1]] })).toBe(true);
        expect(currentSceneDocument(path)).toBe(record);
        expect(useWorkbenchStore.getState().activeTab()).toMatchObject({ dirty: false, savedTextContent: source, textContent: source });
        expect(sceneDocumentHistoryFor(path).past).toEqual([]);
    });
});
