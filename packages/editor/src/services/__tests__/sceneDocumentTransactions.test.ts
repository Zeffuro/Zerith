import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { activeSceneDocument, currentSceneDocument, publishSceneDocument, replaceSceneDocumentText, transactSceneDocument } from '../sceneDocuments/authority';
import { materializeSceneIds } from '../sceneDocuments/mutations';
import { compileSceneDocument, sceneDocumentKey } from '../sceneDocuments/reader';

const path = '/Game/scenes/intro.zerith';
const type = 'plugin.transaction-work';
const source = '# Keep direction 🐈\r\naria:   "Voiced" [lineId="voice.line", voice={"assetUrl":"voice.ogg","cue":"hello"}] # Keep note\r\nchoice [id="route"]:\r\n  - "Yes" [id="yes", labelId="yes.label"]:\r\n    set enabled toggle\r\n  - "No" [id="no", labelId="no.label"]:\r\ncommand { "type":"plugin.transaction-work", "body":[{"type":"dialogue","lineId":"opaque"}] }\r\n';

function open(text = source, file = path) {
    const record = compileSceneDocument(file, text);
    useWorkbenchStore.getState().openOrFocusTab({ id: file, kind: 'script', path: file, textContent: text, title: 'intro' });
    publishSceneDocument(record, true);
    return record;
}

function text() {
    return useWorkbenchStore.getState().tabs.find(tab => tab.path === path)?.textContent;
}

beforeEach(() => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject('/Game', []);
    useProjectStore.setState({ scenePaths: { intro: path } });
});

afterEach(() => { delete SchemaRegistry.schemas[type]; });

describe('writer transaction result transport', () => {
    it('compiles patch, insert and duplicate twice; complete-ID materialization once', () => {
        const schema = z.looseObject({ type: z.literal(type) });
        SchemaRegistry.register(type, schema);
        const work = vi.spyOn(schema, 'safeParse');
        open();
        work.mockClear();
        useScriptStore.getState().updateNodeAtPath([0], { text: 'Changed' });
        expect(text()).toBe(source.replace('"Voiced"', '"Changed"'));
        expect(work).toHaveBeenCalledTimes(2);
        work.mockClear();
        useScriptStore.getState().addNode({ speaker: '', text: 'Inserted', type: 'dialogue' });
        expect(useScriptStore.getState().rootScript).toHaveLength(4);
        expect(work).toHaveBeenCalledTimes(2);
        work.mockClear();
        useScriptStore.getState().duplicateNodeByPath([1]);
        expect(useScriptStore.getState().rootScript).toHaveLength(5);
        expect(work).toHaveBeenCalledTimes(2);
        const commands = useProjectStore.getState().scenes.intro;
        expect(commands[2]).toMatchObject({ options: [{ commands: [{ key: 'enabled', op: 'toggle', type: 'set' }], label: 'Yes' }, { label: 'No' }], type: 'choice' });
        expect(commands[2].id).not.toBe(commands[1].id);
        expect((commands[2].options as { id: string }[])[0].id).not.toBe('yes');
        work.mockClear();
        const before = text();
        materializeSceneIds(path);
        expect(text()).toBe(before);
        expect(work).toHaveBeenCalledTimes(1);
        expect(text()).toContain('command { "type":"plugin.transaction-work", "body":[{"type":"dialogue","lineId":"opaque"}] }\r\n');
    });

    it('keeps caller insertion payloads intact and materializes existing missing IDs', () => {
        open(source.replace('[lineId="voice.line", ', '['));
        const node = { speaker: '', text: 'New', type: 'dialogue' };
        useScriptStore.getState().addNode(node);
        expect(node).not.toHaveProperty('lineId');
        expect(useProjectStore.getState().scenes.intro[0].lineId).toEqual(expect.any(String));
        expect(useProjectStore.getState().scenes.intro[3].lineId).toEqual(expect.any(String));
    });

    it('keeps source and exact undo authoritative through voiced choice/toggle edits', () => {
        open();
        useScriptStore.getState().updateNodeAtPath([0], { text: 'Changed 🐈' });
        expect(text()).toBe(source.replace('"Voiced"', '"Changed 🐈"'));
        useScriptStore.getState().undo();
        expect(text()).toBe(source);
        useScriptStore.getState().redo();
        expect(text()).toBe(source.replace('"Voiced"', '"Changed 🐈"'));
        replaceSceneDocumentText(path, 'aria: "Unclosed');
        expect(useProjectStore.getState().scenes).not.toHaveProperty('intro');
        useScriptStore.getState().addNode({ speaker: '', text: 'Refused', type: 'dialogue' });
        expect(text()).toBe('aria: "Unclosed');
        replaceSceneDocumentText(path, source);
        expect(activeSceneDocument()?.result?.success).toBe(true);
    });

    it.each(['text', 'revision ABA', 'tab lifetime', 'project ABA', 'active tab', 'schema ABA'])('rejects a candidate after %s changes during compilation', change => {
        const previous = open();
        const result = compileSceneDocument(path, source.replace('"Voiced"', '"Stale candidate"')).result;
        expect(() => transactSceneDocument(previous, () => {
            if (change === 'text') replaceSceneDocumentText(path, source.replace('"Voiced"', '"Newer"'));
            if (change === 'revision ABA') { replaceSceneDocumentText(path, source + '\r\n'); replaceSceneDocumentText(path, source); }
            if (change === 'tab lifetime') { useWorkbenchStore.getState().closeTab(path); open(); }
            if (change === 'project ABA') { useProjectStore.getState().setProject('/Other', []); useProjectStore.getState().setProject('/Game', []); open(); }
            if (change === 'active tab') useWorkbenchStore.getState().openOrFocusTab({ id: 'note', kind: 'text', path: '/Game/note.txt', textContent: 'note', title: 'Note' });
            if (change === 'schema ABA') { SchemaRegistry.register(type, z.object({ type: z.literal(type) })); delete SchemaRegistry.schemas[type]; }
            return result;
        })).toThrow('changed during the edit');
        expect(text()).not.toContain('Stale candidate');
        expect(useProjectStore.getState().sceneDocuments[sceneDocumentKey(path)]?.text).not.toContain('Stale candidate');
    });

    it('updates an inactive document without replacing the active projection', () => {
        const previous = open();
        open(': "Other" [lineId="other"]\n', '/Game/scenes/other.zerith');
        const projection = useScriptStore.getState().rootScript;
        transactSceneDocument(previous, () => compileSceneDocument(path, source.replace('"Voiced"', '"Inactive"')).result);
        expect(text()).toBe(source.replace('"Voiced"', '"Inactive"'));
        expect(currentSceneDocument(path)?.revision).toBe(previous.revision + 1);
        expect(useScriptStore.getState().rootScript).toBe(projection);
    });

    it('rejects an old document record after closing and reopening identical source', () => {
        const previous = open();
        useWorkbenchStore.getState().closeTab(path);
        open();
        const transform = vi.fn(() => compileSceneDocument(path, source.replace('"Voiced"', '"Stale"')).result);
        expect(() => transactSceneDocument(previous, transform)).toThrow('changed before the edit');
        expect(transform).not.toHaveBeenCalled();
        expect(text()).toBe(source);
    });

    it('validates source again when a schema is replaced after the previous compilation', () => {
        open();
        SchemaRegistry.register(type, z.object({ required: z.string(), type: z.literal(type) }));
        useScriptStore.getState().updateNodeAtPath([0], { text: 'Refused' });
        expect(text()).toBe(source);
        expect(activeSceneDocument()?.text).toBe(source);
    });

    it('does not publish stale scene results after a reentrant tab listener switches projects', () => {
        open();
        const unsubscribe = useWorkbenchStore.subscribe(state => {
            if (state.tabs.find(tab => tab.path === path)?.textContent?.includes('Changed')) useProjectStore.getState().setProject('/Other', []);
        });
        try {
            useScriptStore.getState().updateNodeAtPath([0], { text: 'Changed' });
            expect(useProjectStore.getState().projectPath).toBe('/Other');
            expect(useProjectStore.getState().sceneDocuments[sceneDocumentKey(path)]).toBeUndefined();
            expect(useProjectStore.getState().scenes).not.toHaveProperty('intro');
        } finally { unsubscribe(); }
    });
});
