import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { activeSceneDocument, publishSceneDocument, replaceSceneDocumentText } from '../sceneDocuments/authority';
import { commitSceneOptionMutation } from '../sceneDocuments/optionMutations';
import { compileSceneDocument } from '../sceneDocuments/reader';

const path = '/Game/scenes/intro.zerith';
const source = '# Keep source\r\nchoice [id="route"]: # Keep header\r\n  # A direction\r\n  - "A" [id="a", labelId="a.label"]:\r\n    aria: "Voiced" [lineId="voice.line", voice="a.ogg"]\r\n  # B direction\r\n  - "B" [id="b", labelId="b.label"]:\r\n    set enabled toggle\r\ncommand {"type":"plugin.option-work","body":[{"type":"dialogue","lineId":"opaque"}]}\r\n';

function commit(request: Omit<Parameters<typeof commitSceneOptionMutation>[0], 'expectedChoice'>) {
    const expectedChoice = useScriptStore.getState().rootScript[0] ?? { type: 'choice' };
    return commitSceneOptionMutation({ ...request, expectedChoice });
}

function open(text = source) {
    const record = compileSceneDocument(path, text);
    useWorkbenchStore.getState().openOrFocusTab({ id: path, kind: 'script', path, textContent: text, title: 'intro' });
    publishSceneDocument(record, true);
    useScriptStore.getState().setSelectedNodePath([0]);
}

function text() {
    return useWorkbenchStore.getState().activeTab()?.textContent;
}

beforeEach(() => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject('/Game', []);
    useProjectStore.setState({ scenePaths: { intro: path } });
});

afterEach(() => { delete SchemaRegistry.schemas['plugin.option-work']; });

describe('writer choice inspector option intents', () => {
    it('adds a stable option/subtree before printing with only input/output validation and no caller mutation', () => {
        const schema = z.looseObject({ type: z.literal('plugin.option-work') });
        SchemaRegistry.register('plugin.option-work', schema);
        const work = vi.spyOn(schema, 'safeParse');
        open();
        const opaque = { body: [{ lineId: 'metadata.line', type: 'dialogue' }], options: [{ id: 'metadata.option', labelId: 'metadata.label' }], type: 'plugin.data' };
        const option = { commands: [{ speaker: '', text: 'New line', type: 'dialogue' }, opaque], label: 'New' };
        work.mockClear();
        expect(commit({ mutation: { index: 1, kind: 'insert-option', option } })).toBe(true);
        expect(work).toHaveBeenCalledTimes(2);
        const result = activeSceneDocument()!.result;
        expect(result?.success).toBe(true);
        if (!result?.success) return;
        const options = result.scene.commands[0].options as Record<string, unknown>[];
        expect(options.map(option => option.label)).toEqual(['A', 'New', 'B']);
        expect(typeof options[1].id).toBe('string');
        expect(typeof options[1].labelId).toBe('string');
        const commands = options[1].commands as Record<string, unknown>[];
        expect(commands[0].lineId).toEqual(expect.any(String));
        expect(commands[1]).toEqual(opaque);
        expect(option).not.toHaveProperty('id');
        expect(option.commands[0]).not.toHaveProperty('lineId');
        expect(text()).toContain('# Keep header\r\n  # A direction\r\n');
        expect(text()).toContain('  # B direction\r\n  - "B" [id="b", labelId="b.label"]:\r\n    set enabled toggle\r\n');
    });

    it('moves and deletes exact source options through inspector scope and supports exact undo/redo', () => {
        open();
        const a = source.slice(source.indexOf('  # A direction'), source.indexOf('  # B direction'));
        const b = source.slice(source.indexOf('  # B direction'), source.indexOf('command '));
        expect(commit({ index: 0, mutation: { index: 2, kind: 'move-option', optionIndex: 0 } })).toBe(true);
        expect(text()).toBe(source.replace(a + b, b + a));
        useScriptStore.getState().undo();
        expect(text()).toBe(source);
        useScriptStore.getState().redo();
        expect(text()).toBe(source.replace(a + b, b + a));
        expect(useScriptStore.getState().selectedNodePath).toBeUndefined();
        useScriptStore.getState().setSelectedNodePath([0]);
        expect(commit({ mutation: { kind: 'delete-option', optionIndex: 0 } })).toBe(true);
        const result = activeSceneDocument()!.result;
        expect(result?.success && (result.scene.commands[0].options as { label: string }[]).map(option => option.label)).toEqual(['A']);
        useScriptStore.getState().undo();
        expect(text()).toBe(source.replace(a + b, b + a));
    });

    it('allocates fresh label IDs after deletion and insertion without index-derived collisions', () => {
        open();
        commit({ mutation: { kind: 'delete-option', optionIndex: 0 } });
        commit({ mutation: { index: 1, kind: 'insert-option', option: { label: 'New' } } });
        const result = activeSceneDocument()!.result;
        expect(result?.success).toBe(true);
        if (!result?.success) return;
        const options = result.scene.commands[0].options as { id: string; labelId: string }[];
        expect(options).toHaveLength(2);
        expect(options[0]).toMatchObject({ id: 'b', labelId: 'b.label' });
        expect(options[1].labelId).not.toBe('b.label');
        expect(options[1].id).not.toBe('b');
    });

    it('handles refusal for invalid drafts and missing writer state without JSON fallback', () => {
        open();
        replaceSceneDocumentText(path, 'choice:');
        const projection = useScriptStore.getState().rootScript;
        expect(commit({ mutation: { index: 0, kind: 'insert-option', option: { label: 'Refused' } } })).toBe(true);
        expect(text()).toBe('choice:');
        expect(useScriptStore.getState().rootScript).toBe(projection);
        useProjectStore.setState({ activeFile: '/Game/scenes/missing.zerith', sceneDocuments: {} });
        expect(commit({ mutation: { kind: 'delete-option', optionIndex: 0 } })).toBe(true);
        expect(text()).toBe('choice:');
    });

    it('refuses final writer option deletion atomically with an actionable message', () => {
        const only = 'choice [id="only"]:\n  - "Only" [id="option", labelId="label"]:\n';
        open(only);
        expect(commit({ mutation: { kind: 'delete-option', optionIndex: 0 } })).toBe(true);
        expect(text()).toBe(only);
        expect(useEditorStore.getState().lastOperationStatus?.message).toContain('Delete the choice command');
        expect(useEditorStore.getState().lastOperationStatus?.tone).toBe('error');
        expect(useScriptStore.getState().canUndo()).toBe(false);
    });

    it('allows raw JSON final deletion and insertion while retaining unknown source fields', () => {
        const raw = 'command { "type":"choice", "custom":{"keep": [1,  2]}, "options":[{"label":"Only","id":"option","labelId":"label"}] } # Keep\n';
        open(raw);
        expect(commit({ mutation: { kind: 'delete-option', optionIndex: 0 } })).toBe(true);
        expect(text()).toBe(raw.replace('{"label":"Only","id":"option","labelId":"label"}', ''));
        commit({ mutation: { index: 0, kind: 'insert-option', option: { label: 'New' } } });
        expect(text()).toContain('"custom":{"keep": [1,  2]}');
        expect(text()).toContain(' # Keep\n');
        useScriptStore.getState().undo();
        useScriptStore.getState().undo();
        expect(text()).toBe(raw);
    });

    it('returns unhandled for ordinary JSON inspector fallback and preserves inactive writer source', () => {
        open();
        useProjectStore.setState({ activeFile: '/Game/scenes/other.json' });
        useWorkbenchStore.getState().openOrFocusTab({ id: 'other', kind: 'script', path: '/Game/scenes/other.json', textContent: '[]', title: 'other' });
        expect(commit({ mutation: { index: 0, kind: 'insert-option', option: { label: 'JSON' } } })).toBe(false);
        expect(useWorkbenchStore.getState().tabs.find(tab => tab.path === path)?.textContent).toBe(source);
    });

    it('refuses stale inspector nodes after projection replacement or changed selection', () => {
        const second = 'choice [id="second"]:\r\n  - "Only" [id="second.option", labelId="second.label"]:\r\n';
        open(source + second);
        const expectedChoice = useScriptStore.getState().rootScript[0];
        useScriptStore.getState().setSelectedNodePath([2]);
        expect(commitSceneOptionMutation({ expectedChoice, index: 0, mutation: { kind: 'delete-option', optionIndex: 0 } })).toBe(true);
        expect(text()).toBe(source + second);
        expect(useEditorStore.getState().lastOperationStatus?.message).toContain('selected choice changed');
        useScriptStore.getState().setSelectedNodePath([0]);
        replaceSceneDocumentText(path, (source + second).replace('"A"', '"Changed"'));
        const current = text();
        expect(commitSceneOptionMutation({ expectedChoice, index: 0, mutation: { kind: 'delete-option', optionIndex: 0 } })).toBe(true);
        expect(text()).toBe(current);
        expect(useEditorStore.getState().lastOperationStatus?.message).toContain('selected choice changed');
    });
});
