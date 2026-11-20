import type { SetCommand } from '@zeffuro/zerith-core';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { makeTabId, useWorkbenchStore } from '../../store/useWorkbenchStore';
import { executeAssignmentMutation } from '../sceneDocuments/assignmentMutations';
import { activeSceneDocument, publishSceneDocument } from '../sceneDocuments/authority';
import { compileSceneDocument } from '../sceneDocuments/reader';

const path = '/Game/scenes/intro.zerith';

function node() { return useScriptStore.getState().rootScript[0] as SetCommand; }

function source(text: string) {
    useWorkbenchStore.getState().openOrFocusTab({ id: makeTabId('script', path), kind: 'script', path, textContent: text, title: 'intro.zerith' });
    publishSceneDocument(compileSceneDocument(path, text), true);
    useScriptStore.getState().setSelectedNodePath([0]);
}

beforeEach(() => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject('/Game', []);
    useScriptStore.getState().loadProjection([]);
    useEditorStore.setState({ lastOperationStatus: undefined });
});

describe('assignment inspector mutation transport', () => {
    it('commits each shape change atomically and preserves exact undo/redo source', () => {
        const original = '# Keep 🐈\r\nset score   +=  7 # direction\r\n';
        source(original);
        expect(executeAssignmentMutation({ op: 'toggle' }, node())).toBe(true);
        const toggled = original.replace('+=  7', 'toggle');
        expect(activeSceneDocument()?.text).toBe(toggled);
        expect(Object.hasOwn(node(), 'value')).toBe(false);
        expect(executeAssignmentMutation({ op: 'sub', value: false }, node())).toBe(true);
        const assigned = toggled.replace('toggle', '-= false');
        expect(activeSceneDocument()?.text).toBe(assigned);
        useScriptStore.getState().undo();
        expect(activeSceneDocument()?.text).toBe(toggled);
        useScriptStore.getState().undo();
        expect(activeSceneDocument()?.text).toBe(original);
        useScriptStore.getState().redo();
        expect(activeSceneDocument()?.text).toBe(toggled);
    });

    it('refuses missing values and stale inspector nodes without source or history changes', () => {
        source('set score toggle # keep\n');
        const original = activeSceneDocument();
        const selected = node();
        expect(executeAssignmentMutation({ op: 'set', value: undefined }, selected)).toBe(false);
        expect(activeSceneDocument()).toBe(original);
        expect(useScriptStore.getState().canUndo()).toBe(false);
        expect(executeAssignmentMutation({ op: 'set', value: 2 }, selected)).toBe(true);
        const updated = activeSceneDocument();
        expect(executeAssignmentMutation({ op: 'toggle' }, selected)).toBe(false);
        expect(activeSceneDocument()).toBe(updated);
        expect(useEditorStore.getState().lastOperationStatus?.message).toMatch(/changed/u);
    });

    it('refuses an unrepresentable writer value without falling back to the JSON projection', () => {
        source('set payload = { "keep": [1,  2] } # keep\n');
        const original = activeSceneDocument();
        const selected = node();
        expect(executeAssignmentMutation({ op: 'set', value: { keep: [1, 3] } }, selected)).toBe(false);
        expect(activeSceneDocument()).toBe(original);
        expect(node()).toBe(selected);
        expect(useScriptStore.getState().canUndo()).toBe(false);
        expect(useEditorStore.getState().lastOperationStatus?.message).toMatch(/individual fields/u);
    });

    it('keeps ordinary JSON assignment changes and undo supported', () => {
        useProjectStore.setState({ activeFile: '/Game/scenes/intro.json' });
        useScriptStore.getState().loadProjection([{ key: 'score', op: 'set', type: 'set', value: 9 }]);
        useScriptStore.getState().setSelectedNodePath([0]);
        expect(executeAssignmentMutation({ op: 'toggle' }, node())).toBe(true);
        expect(node().op).toBe('toggle');
        expect(node().value).toBeUndefined();
        expect(executeAssignmentMutation({ op: 'set', value: false }, node())).toBe(true);
        expect(node()).toMatchObject({ op: 'set', value: false });
        useScriptStore.getState().undo();
        expect(node().op).toBe('toggle');
        expect(node().value).toBeUndefined();
    });

    it('retains full-macro JSON assignments through synthetic body paths and ignores the inspector index', () => {
        const command: SetCommand = { key: 'score', op: 'set', type: 'set', value: 9 };
        useProjectStore.setState({ activeFile: '/Game/macros.json', editingAllMacrosFile: true, macroEntries: [{ commands: [command], name: 'score' }] });
        useScriptStore.getState().setSelectedNodePath([0, 'body', 0]);
        expect(executeAssignmentMutation({ op: 'toggle' }, command, 7)).toBe(true);
        const toggled = useProjectStore.getState().macroEntries[0].commands[0] as SetCommand;
        expect(toggled.op).toBe('toggle');
        expect(toggled.value).toBeUndefined();
        expect(executeAssignmentMutation({ op: 'sub', value: 3 }, toggled, 7)).toBe(true);
        expect(useProjectStore.getState().macroEntries[0].commands[0]).toMatchObject({ op: 'sub', value: 3 });
    });

    it('retains ordinary scoped JSON assignment paths without affecting sibling commands', () => {
        useProjectStore.setState({ activeFile: '/Game/macros.json', activeMacroName: 'score', editingAllMacrosFile: false });
        useScriptStore.getState().loadProjection([{ commands: [{ key: 'score', type: 'set', value: 9 }, { key: 'other', type: 'set', value: 4 }], type: 'block' }]);
        useScriptStore.setState({ scopePath: [0, 'commands'] });
        useScriptStore.getState().setSelectedNodePath([0, 'commands', 0]);
        const selected = useScriptStore.getState().getNodeAtPath([0, 'commands', 0]) as SetCommand;
        expect(executeAssignmentMutation({ op: 'toggle' }, selected, 0)).toBe(true);
        expect(useScriptStore.getState().getNodeAtPath([0, 'commands', 0])).toMatchObject({ op: 'toggle' });
        expect(useScriptStore.getState().getNodeAtPath([0, 'commands', 1])).toMatchObject({ key: 'other', value: 4 });
        useScriptStore.getState().undo();
        expect(useScriptStore.getState().getNodeAtPath([0, 'commands', 0])).toMatchObject({ value: 9 });
    });
});
