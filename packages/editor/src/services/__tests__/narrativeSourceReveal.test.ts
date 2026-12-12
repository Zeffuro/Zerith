import type { Engine, ExecutionContext, Script } from '@zeffuro/zerith-core';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const files = vi.hoisted(() => ({ read: vi.fn<(path: string) => Promise<string>>() }));
vi.mock('../fs', async importOriginal => ({ ...await importOriginal<typeof import('../fs')>(), fsReadTextFile: files.read }));
vi.mock('../previewContinuity', () => ({ capturePreviewContinuation: vi.fn() }));
vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import { executeGlobalShortcutAction } from '../../store/actions/globalShortcutActions';
import { useProjectStore } from '../../store/storeBootstrap';
import { useEngineBridgeStore } from '../../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { readNarrativeCommand } from '../narrativeDebugModel';
import { createNarrativeDebugSession } from '../narrativeDebugSession';
import { captureNarrativeSourceBinding, openNarrativeSourceSnapshot, revealNarrativeSource } from '../narrativeSourceReveal';
import { publishSceneDocument } from '../sceneDocuments/authority';
import { invalidateSceneDocumentLifetime } from '../sceneDocuments/compilation';
import { queueSceneDocumentText } from '../sceneDocuments/drafts';
import { compileSceneDocument } from '../sceneDocuments/reader';

const script: Script = [{ lineId: 'first', speaker: '', text: 'First', type: 'dialogue' }, { lineId: 'second', speaker: '', text: 'Second 🐈', type: 'dialogue' }];
const file = '/Game/scene.json';
const text = JSON.stringify(Object.fromEntries([['metadata', { commands: script }], ['commands', script]]), undefined, 2);
const execution: ExecutionContext = { commandType: 'dialogue', executionScene: 'B', generation: 3, occurrence: 2,
    provenance: { frames: [], iterations: [], origin: { address: { path: [1], unit: { kind: 'scene', name: 'A' } }, kind: 'authored' } } };
const disposals: (() => void)[] = [];
const plugin = 'debug.side-effect';
let owner = true;
let engine: Engine;

function select(context = execution, unit = script) {
    const capturedEngine = engine;
    const owns = () => owner && useEngineBridgeStore.getState().engine === capturedEngine;
    const binding = captureNarrativeSourceBinding(context, owns)!;
    expect(binding).toBeDefined();
    disposals.push(binding.dispose);
    return { binding, command: readNarrativeCommand(context, () => unit, binding), owns };
}

beforeEach(() => {
    owner = true;
    useWorkbenchStore.setState({ activeTabId: undefined, tabs: [] });
    useProjectStore.getState().setProject('/Game', []);
    useProjectStore.setState({ manifest: { scenes: { A: 'scene.json' } }, scenePaths: { A: file } });
    engine = {} as Engine;
    useEngineBridgeStore.getState().setEngine(engine);
    files.read.mockReset().mockResolvedValue(text);
});
afterEach(() => { for (const dispose of disposals.splice(0)) dispose(); delete SchemaRegistry.schemas[plugin]; vi.restoreAllMocks(); });

describe('owned explicit source reveal', () => {
    it('keeps disposal latched when the owner callback disposes this binding', () => {
        let armed = false;
        const binding: ReturnType<typeof captureNarrativeSourceBinding> = captureNarrativeSourceBinding(execution, () => { if (armed) binding!.dispose(); return true; });
        expect(binding).toBeDefined(); disposals.push(binding!.dispose);
        expect(binding!.current()).toBe(true); armed = true;
        expect(binding!.current()).toBe(false); expect(binding!.current()).toBe(false);
    });

    it('opens exact original JSON as read-only without changing the active script, saves or playback', async () => {
        const before = useProjectStore.getState().activeFile;
        const save = vi.spyOn(useProjectStore.getState(), 'saveActiveFileFromCurrentScript');
        const h = select();
        const location = await revealNarrativeSource(h.command, h.owns);
        const tab = useWorkbenchStore.getState().activeTab()!;
        expect(tab.kind).toBe('narrativeSource');
        expect(tab.narrativeSource?.location.text).toBe(text);
        expect(JSON.parse(text.slice(location.span.start.offset, location.span.end.offset))).toEqual(script[1]);
        expect(location.span.start.offset).toBeGreaterThan(text.indexOf('"metadata"'));
        expect(tab.narrativeSource?.current()).toBe(true);
        expect(useProjectStore.getState().activeFile).toBe(before);
        expect(await executeGlobalShortcutAction('save')).toBe(true);
        expect(save).not.toHaveBeenCalled();
        expect(files.read).toHaveBeenCalledTimes(2);
    });

    it.each(['project', 'engine', 'source-tab', 'selection'] as const)('refuses %s retirement while the real read is pending', async retirement => {
        let complete!: (text: string) => void;
        files.read.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
        if (retirement === 'source-tab') useWorkbenchStore.getState().openOrFocusTab({ id: 'source', kind: 'script', path: file, textContent: text, title: 'Scene' });
        const h = select();
        const promise = revealNarrativeSource(h.command, h.owns);
        if (retirement === 'project') { useProjectStore.getState().setProject('/Other', []); useProjectStore.getState().setProject('/Game', []); }
        if (retirement === 'engine') { useEngineBridgeStore.getState().setEngine({} as Engine); useEngineBridgeStore.getState().setEngine(engine); }
        if (retirement === 'selection') h.binding.dispose();
        if (retirement === 'source-tab') {
            const tab = useWorkbenchStore.getState().activeTab()!;
            useWorkbenchStore.getState().closeTab(tab.id);
            useWorkbenchStore.getState().openOrFocusTab(tab);
        }
        complete(text);
        await expect(promise).rejects.toThrow('ownership changed');
        expect(useWorkbenchStore.getState().tabs.some(tab => tab.kind === 'narrativeSource')).toBe(false);
    });

    it('rejects changed file bytes during the confirmation read', async () => {
        const h = select();
        files.read.mockResolvedValueOnce(text).mockResolvedValueOnce(text.replace('Second', 'Other'));
        await expect(revealNarrativeSource(h.command, h.owns)).rejects.toThrow('changed while');
        expect(useWorkbenchStore.getState().tabs).toHaveLength(0);
    });

    it.each(['schemas', 'source ABA'] as const)('rejects %s changes during the confirmation read', async change => {
        useWorkbenchStore.getState().openOrFocusTab({ id: 'source', kind: 'json', path: file, textContent: text, title: 'Source' });
        const h = select();
        files.read.mockResolvedValueOnce(text).mockImplementationOnce(() => {
            if (change === 'schemas') SchemaRegistry.register(plugin, z.looseObject({ type: z.literal(plugin) }));
            else { useWorkbenchStore.getState().updateTabContent('source', '{invalid'); useWorkbenchStore.getState().updateTabContent('source', text); }
            return Promise.resolve(text);
        });
        await expect(revealNarrativeSource(h.command, h.owns)).rejects.toThrow('changed while');
        expect(useWorkbenchStore.getState().tabs.some(tab => tab.kind === 'narrativeSource')).toBe(false);
    });

    it('refuses ambiguous alias tabs instead of borrowing one buffer', () => {
        useWorkbenchStore.setState({ tabs: [{ id: 'A', kind: 'json', path: file, textContent: text, title: 'A' }, { id: 'B', kind: 'json', path: '/Game/./scene.json', textContent: text, title: 'B' }] });
        expect(captureNarrativeSourceBinding(execution, () => true)).toBeUndefined();
        expect(files.read).not.toHaveBeenCalled();
    });

    it('uses an unapplied complete-file JSON buffer and rejects invalid/projected buffers without stale-disk fallback', async () => {
        const source = { id: 'source', kind: 'json' as const, path: file, textContent: text, title: 'Scene' };
        useWorkbenchStore.getState().openOrFocusTab(source);
        for (const draft of [{ basis: 'file' as const, text: '{invalid' }, { basis: 'projection' as const, text: JSON.stringify(script) }]) {
            useWorkbenchStore.setState({ tabs: [{ ...source, jsonEditorDraft: { ...draft, session: {} } }] });
            const h = select();
            await expect(revealNarrativeSource(h.command, h.owns)).rejects.toThrow();
        }
        expect(files.read).not.toHaveBeenCalled();
        useWorkbenchStore.setState({ tabs: [{ ...source, jsonEditorDraft: { basis: 'file', session: {}, text: `\r\n${text}` } }] });
        const h = select();
        const location = await revealNarrativeSource(h.command, h.owns);
        expect(location.text).toBe(`\r\n${text}`);
        expect(files.read).not.toHaveBeenCalled();
    });

    it('does not revive a verified view after a source edit and equal-text ABA', async () => {
        const source = { id: 'source', kind: 'json' as const, path: file, textContent: text, title: 'Scene' };
        useWorkbenchStore.getState().openOrFocusTab(source);
        const h = select();
        await revealNarrativeSource(h.command, h.owns);
        const snapshot = useWorkbenchStore.getState().activeTab()!.narrativeSource!;
        useWorkbenchStore.getState().updateTabContent(source.id, '{invalid');
        useWorkbenchStore.getState().updateTabContent(source.id, text);
        expect(snapshot.current()).toBe(false);
    });

    it('rejects same-text path retarget and manifest replacement at selection time', async () => {
        const preview: ExecutionContext = { ...execution, provenance: { ...execution.provenance, origin: { address: { path: [1], unit: { kind: 'scene', name: 'preview' } }, kind: 'authored' } } };
        useEngineBridgeStore.getState().setPreviewSourceFile(engine, file);
        const h = select(preview);
        useEngineBridgeStore.getState().setPreviewSourceFile(engine, '/Game/B.json');
        useEngineBridgeStore.getState().setPreviewSourceFile(engine, file);
        await expect(revealNarrativeSource(h.command, h.owns)).rejects.toThrow('ownership changed');
        const next = select();
        useProjectStore.setState({ manifest: { scenes: { A: 'scene.json' } } });
        await expect(revealNarrativeSource(next.command, next.owns)).rejects.toThrow('ownership changed');
    });

    it('refuses schema-side-effect retirement after parsing and cleans only its own failed publication', async () => {
        const commands = [{ type: plugin }];
        files.read.mockResolvedValue(JSON.stringify(commands));
        const h = select({ ...execution, provenance: { ...execution.provenance, origin: { address: { path: [0], unit: { kind: 'scene', name: 'A' } }, kind: 'authored' } } }, commands);
        SchemaRegistry.register(plugin, z.looseObject({ type: z.literal(plugin) }).superRefine(() => { owner = false; }));
        await expect(revealNarrativeSource(h.command, h.owns)).rejects.toThrow('ownership changed');
        expect(useWorkbenchStore.getState().tabs).toHaveLength(0);
        owner = true;
        const stop = useWorkbenchStore.subscribe(state => { if (state.activeTab()?.kind === 'narrativeSource') owner = false; });
        try { expect(() => openNarrativeSourceSnapshot({ file, format: 'json', path: [1], span: { end: { column: 2, line: 2, offset: 2 }, start: { column: 1, line: 2, offset: 1 }}, text }, () => owner)).toThrow('changed while opening'); }
        finally { stop(); }
        expect(useWorkbenchStore.getState().tabs).toHaveLength(0);
    });

    it('does not open or adopt source when a registered refinement throws', async () => {
        const commands = [{ type: plugin }];
        files.read.mockResolvedValue(JSON.stringify(commands));
        const h = select({ ...execution, provenance: { ...execution.provenance, origin: { address: { path: [0], unit: { kind: 'scene', name: 'A' } }, kind: 'authored' } } }, commands);
        SchemaRegistry.register(plugin, z.looseObject({ type: z.literal(plugin) }).superRefine(() => { throw new Error('Refinement failed'); }));
        await expect(revealNarrativeSource(h.command, h.owns)).rejects.toThrow('Refinement failed');
        expect(useWorkbenchStore.getState().tabs).toHaveLength(0);
        expect(useProjectStore.getState().activeFile).toBeUndefined();
    });

    it('preserves writer nonzero selection and refuses pending raw source', async () => {
        const path = '/Game/A.zerith';
        const source = 'scene A\n: "First" [lineId="first"]\n: "Second 🐈" [lineId="second"]\n';
        useProjectStore.setState({ manifest: { scenes: { A: 'A.zerith' } }, scenePaths: { A: path } });
        const record = compileSceneDocument(path, source);
        publishSceneDocument(record);
        files.read.mockResolvedValue(source);
        const commands = record.result?.success ? record.result.scene.commands : [];
        const h = select(execution, commands);
        await revealNarrativeSource(h.command, h.owns);
        expect(useWorkbenchStore.getState().activeTab()?.jsonSelectionPath).toEqual([1]);
        expect(useWorkbenchStore.getState().activeTab()?.kind).toBe('script');
        const next = select(execution, commands);
        queueSceneDocumentText(path, `${source}: "Pending`, 'typing');
        await expect(revealNarrativeSource(next.command, next.owns)).rejects.toThrow('pending or invalid');
    });

    it('does not parse, read files or validate schemas during selection and retires old source views on a new selection', async () => {
        let validations = 0;
        SchemaRegistry.register(plugin, z.looseObject({ type: z.literal(plugin) }).superRefine(() => { validations++; }));
        const commands = [{ type: plugin }];
        const selected = { ...execution, provenance: { ...execution.provenance, origin: { address: { path: [0], unit: { kind: 'scene' as const, name: 'A' } }, kind: 'authored' as const } } };
        const listeners = new Map<string, (context: ExecutionContext) => void>();
        engine = { events: { off: (name: string) => listeners.delete(name), on: (name: string, callback: (context: ExecutionContext) => void) => listeners.set(name, callback) }, flow: {}, scenes: { readAuthoredUnit: () => commands }, stateManager: { state: {} } } as unknown as Engine;
        useEngineBridgeStore.getState().setEngine(engine);
        const session = createNarrativeDebugSession(engine, () => true, context => captureNarrativeSourceBinding(context, () => true));
        try {
            listeners.get('flow:execution')!(selected);
            const command = session.pull()!.command!;
            expect(validations).toBe(0);
            expect(files.read).not.toHaveBeenCalled();
            files.read.mockResolvedValue(JSON.stringify(commands));
            await revealNarrativeSource(command, () => true);
            const snapshot = useWorkbenchStore.getState().activeTab()!.narrativeSource!;
            expect(validations).toBeGreaterThan(0);
            listeners.get('flow:execution')!({ ...selected, occurrence: 3 });
            expect(snapshot.current()).toBe(false);
        } finally { session.dispose(); }
    });

    it('rejects writer lifetime replacement during its opener read instead of accepting a silent refusal', async () => {
        const path = '/Game/A.zerith';
        const source = 'scene A\n: "First" [lineId="first"]\n: "Second 🐈" [lineId="second"]\n';
        useProjectStore.setState({ manifest: { scenes: { A: 'A.zerith' } }, scenePaths: { A: path } });
        const record = compileSceneDocument(path, source);
        publishSceneDocument(record);
        const h = select(execution, record.result?.success ? record.result.scene.commands : []);
        files.read.mockImplementation(() => { invalidateSceneDocumentLifetime(path); return Promise.resolve(source); });
        await expect(revealNarrativeSource(h.command, h.owns)).rejects.toThrow('ownership changed');
        expect(useWorkbenchStore.getState().activeTab()).toBeUndefined();
        expect(h.binding.current()).toBe(false);
    });
});
