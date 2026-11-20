import type { Command } from '@zeffuro/zerith-core';

import { parseSceneFile } from '@zeffuro/zerith-core/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectState } from '../../store/project/types';
import type { ScriptState } from '../../store/script/types';

const mocks = vi.hoisted(() => ({ disk: '', setTabSavedContent: vi.fn(), tabs: [] as { dirty: boolean; id: string; path: string; savedTextContent: string; textContent: string }[], updateTabContent: vi.fn(), write: vi.fn() }));
vi.mock('../fs', () => ({ fsReadTextFile: () => Promise.resolve(mocks.disk), fsWriteTextFile: mocks.write }));
vi.mock('../../store/useWorkbenchStore', () => ({ useWorkbenchStore: { getState: () => mocks, subscribe: () => vi.fn() } }));
vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { createProjectIoSlice } from '../../store/project/slices/ioSlice';
import { normalizeScript } from '../../store/script/helpers';
import { createPathOpsSlice } from '../../store/script/slices/pathOpsSlice';
import { createSliceHarness } from '../../test-utils/createSliceHarness';
import { serializeSceneCommands } from '../visualWorkbenchContent';

beforeEach(() => {
    vi.resetAllMocks();
    mocks.setTabSavedContent.mockImplementation((id: string, text: string) => { mocks.tabs = mocks.tabs.map(tab => tab.id === id ? { ...tab, savedTextContent: text } : tab); });
    mocks.updateTabContent.mockImplementation((id: string, text: string, options: { markDirty: boolean }) => { mocks.tabs = mocks.tabs.map(tab => tab.id === id ? { ...tab, dirty: options.markDirty, textContent: text } : tab); });
    mocks.write.mockImplementation((_path: string, text: string, options?: { expectedContent?: string }, current?: () => boolean) => {
        if (current && !current()) throw new Error('Retired');
        if (options?.expectedContent !== mocks.disk) throw new Error('External change');
        mocks.disk = text; return Promise.resolve();
    });
});

function setup(envelope: boolean) {
    const command = JSON.parse('{"type":"dialogue","speaker":"Ari","text":"Original","lineId":"line","__proto__":{"data":true},"opaque":{"type":"for","step":0}}') as Command;
    const source = envelope ? Object.fromEntries([['commands', [command]], ['__proto__', { envelope: true }], ['graph', JSON.parse('{"__proto__":{"node":true}}')]]) : [command];
    const baseline = JSON.stringify(source, undefined, 2) + '\r\n';
    mocks.disk = baseline;
    mocks.tabs = [{ dirty: false, id: 'scene', path: '/scene.json', savedTextContent: baseline, textContent: baseline }];
    const state = { activeFile: '/scene.json', clearFileDirty: vi.fn((path: string) => { state.dirtyFiles.delete(path); }), dirtyFiles: new Set<string>(), editingAllMacrosFile: false, macroEntries: [], projectGeneration: 1, projectPath: '/Game' } as unknown as ProjectState;
    const harness = createSliceHarness({ future: [], past: [], rootScript: normalizeScript(parseSceneFile(source).commands), scopePath: [] } as unknown as ScriptState);
    harness.setState(createPathOpsSlice(harness.set, harness.get, () => {}));
    const slice = createProjectIoSlice(() => state, { getRootScript: () => harness.get().rootScript, setScript: vi.fn() });
    harness.get().updateNodeAtPath([0], { text: 'Edited' });
    const text = serializeSceneCommands(harness.get().rootScript, baseline);
    mocks.tabs[0] = { ...mocks.tabs[0], dirty: true, textContent: text }; state.dirtyFiles.add('/scene.json');
    return { baseline, command, harness, slice, source, state };
}

describe('actual JSON visual projection/edit/CAS save/reopen/export data', () => {
    it.each([false, true])('keeps original metadata and saved baseline through envelope=%s edit and successful save', async envelope => {
        const h = setup(envelope);
        expect(mocks.tabs[0].savedTextContent).toBe(h.baseline);
        expect(mocks.tabs[0].dirty).toBe(true);
        await h.slice.saveActiveFileFromCurrentScript();
        expect(mocks.write).toHaveBeenCalledWith('/scene.json', expect.any(String), { expectedContent: h.baseline }, expect.any(Function));
        expect(mocks.tabs[0].savedTextContent).toBe(mocks.disk); expect(mocks.tabs[0].dirty).toBe(false);
        expect(h.state.dirtyFiles.has('/scene.json')).toBe(false);
        const reopened = parseSceneFile(JSON.parse(mocks.disk));
        expect(reopened.commands[0]).toEqual({ ...h.command, text: 'Edited' });
        expect(Object.hasOwn(reopened.commands[0], '__proto__')).toBe(true);
        expect(JSON.parse(serializeSceneCommands(reopened.commands, mocks.disk))).toEqual(JSON.parse(mocks.disk));
        if (envelope) { expect(Object.hasOwn(reopened.metadata, '__proto__')).toBe(true); expect(Object.hasOwn(reopened.metadata.graph!, '__proto__')).toBe(true); }
    });
    it('leaves newer/external bytes and the exact dirty baseline intact on CAS failure', async () => {
        const h = setup(true); mocks.disk = 'external newer bytes';
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        await h.slice.saveActiveFileFromCurrentScript();
        expect(mocks.disk).toBe('external newer bytes'); expect(mocks.tabs[0].savedTextContent).toBe(h.baseline); expect(mocks.tabs[0].dirty).toBe(true);
        expect(h.state.dirtyFiles.has('/scene.json')).toBe(true); log.mockRestore();
    });
});
