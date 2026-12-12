import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import { notifyPluginRegistryChanged } from '../../plugins/pluginRegistryEvents';
import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { referenceScanOwnership } from '../referenceScanner/ownership';
import { refreshReferenceScannerState } from '../referenceScanner/refresh';
import { currentSceneDocument, currentSceneDocumentErrors, publishSceneDocument, transactSceneDocument, travelSceneDocumentHistory } from '../sceneDocuments/authority';
import { disposeSceneDocumentServices, flushSceneDocument, invalidateSceneDocumentLifetime } from '../sceneDocuments/compilation';
import { queueSceneDocumentText } from '../sceneDocuments/drafts';
import { closeSceneDocumentHistoryGroup, sceneDocumentHistoryFor } from '../sceneDocuments/history';
import { compileSceneDocument } from '../sceneDocuments/reader';

const path = '/Game/intro.zerith';
const type = 'plugin.draft-test';
const source = '# 🐈\r\naria: "Voiced" [lineId="voice", voice={"assetUrl":"voice.ogg"}]\r\nchoice [id="route"]:\r\n  - "Yes" [id="yes",labelId="yes.label"]:\r\n    set enabled toggle\r\n  - "No" [id="no",labelId="no.label"]:\r\ncommand {"type":"plugin.draft-test","opaque":{"body":[1,2,3]}}\r\n';

function open(text = source, file = path) {
    const id = useWorkbenchStore.getState().tabs.find(tab => tab.path === file)?.id ?? file;
    useWorkbenchStore.getState().openOrFocusTab({ id, kind: 'script', path: file, textContent: text, title: 'intro' });
    useWorkbenchStore.getState().updateTabContent(id, text, { markDirty: false });
    publishSceneDocument(compileSceneDocument(file, text), true);
}

beforeEach(() => {
    vi.useFakeTimers();
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject('/Game', []);
    useProjectStore.setState({ scenePaths: { intro: path } });
    SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }));
});

afterEach(() => {
    useWorkbenchStore.getState().clearTabs();
    delete SchemaRegistry.schemas[type];
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe('exact pending source drafts', () => {
    it('retires older reference scans and keeps automatic scans from forcing an early compile', async () => {
        open();
        const snapshot = useProjectStore.getState();
        const owns = referenceScanOwnership.begin(snapshot, useProjectStore.getState, () => true);
        const compile = vi.spyOn(SchemaRegistry.schemas[type], 'safeParse');
        queueSceneDocumentText(path, source + '# pending');
        expect(owns()).toBe(false);
        await expect(refreshReferenceScannerState(() => true, undefined, 'automatic')).rejects.toThrow('pending');
        expect(compile).not.toHaveBeenCalled();
        vi.advanceTimersByTime(200);
        expect(compile).toHaveBeenCalledTimes(1);
    });
    it('publishes every exact key immediately with zero compile/projection work and one idle settlement', () => {
        open();
        const schema = SchemaRegistry.schemas[type];
        const compile = vi.spyOn(schema, 'safeParse');
        const normalize = vi.spyOn(useScriptStore.getState(), 'loadProjection');
        const revision = currentSceneDocument(path)!.revision;
        for (let index = 1; index <= 15; index++) {
            queueSceneDocumentText(path, source + '# ' + 'x'.repeat(index));
            expect(currentSceneDocument(path)).toMatchObject({ revision: revision + index, status: 'pending', text: source + '# ' + 'x'.repeat(index) });
            expect(useWorkbenchStore.getState().activeTab()?.dirty).toBe(true);
            expect(useProjectStore.getState().dirtyFiles.has(path)).toBe(true);
            expect(currentSceneDocumentErrors().join(',')).toContain('pending');
            vi.advanceTimersByTime(10);
        }
        expect(compile).not.toHaveBeenCalled();
        expect(normalize).not.toHaveBeenCalled();
        expect(sceneDocumentHistoryFor(path).past).toEqual([source]);
        vi.advanceTimersByTime(190);
        expect(compile).toHaveBeenCalledTimes(1);
        expect(currentSceneDocument(path)?.status).toBe('settled');
        expect(normalize).not.toHaveBeenCalled();
    });

    it('continuous typing cannot extend the first outstanding maximum deadline', () => {
        open();
        const compile = vi.spyOn(SchemaRegistry.schemas[type], 'safeParse');
        for (let index = 0; index < 10; index++) {
            queueSceneDocumentText(path, source + `# ${index}`);
            vi.advanceTimersByTime(100);
        }
        expect(compile).toHaveBeenCalledTimes(1);
        expect(currentSceneDocument(path)?.status).toBe('settled');
    });

    it('flush cancels timers and preserves exact raw invalid source without a stale successful result', () => {
        open();
        queueSceneDocumentText(path, 'aria: "Unclosed 🐈\r\n');
        expect(currentSceneDocument(path)?.result).toBeUndefined();
        expect(flushSceneDocument(path)?.result?.success).toBe(false);
        expect(useProjectStore.getState().scenes).not.toHaveProperty('intro');
        expect(useScriptStore.getState().rootScript).toEqual([]);
        const settled = currentSceneDocument(path);
        vi.advanceTimersByTime(2000);
        expect(currentSceneDocument(path)).toBe(settled);
    });

    it.each(['comment', 'spacing', 'CRLF'])('settles %s with new maps while retaining all executable identities', edit => {
        open();
        const project = useProjectStore.getState();
        const root = useScriptStore.getState().rootScript;
        const text = edit === 'comment' ? '# extra\r\n' + source : (edit === 'spacing' ? source.replace('aria:', 'aria:  ') : source.replaceAll('\r\n', '\n'));
        queueSceneDocumentText(path, text);
        const settled = flushSceneDocument(path);
        expect(settled?.text).toBe(text);
        expect(settled?.result?.document.sourceText).toBe(text);
        expect(useProjectStore.getState().scenes).toBe(project.scenes);
        expect(useProjectStore.getState().sceneNamespaces).toBe(project.sceneNamespaces);
        expect(useProjectStore.getState().treeRevision).toBe(project.treeRevision);
        expect(useScriptStore.getState().rootScript).toBe(root);
    });

    it.each(['command', 'namespace', 'opaque'])('publishes changed %s semantics exactly once', edit => {
        open();
        const revision = useProjectStore.getState().treeRevision;
        const text = edit === 'command' ? source.replace('Voiced', 'Changed') : (edit === 'namespace' ? 'namespace changed\r\n' + source : source.replace('[1,2,3]', '[1,2,4]'));
        queueSceneDocumentText(path, text);
        expect(useProjectStore.getState().treeRevision).toBe(revision);
        flushSceneDocument(path);
        expect(useProjectStore.getState().treeRevision).toBe(revision + 1);
        flushSceneDocument(path);
        expect(useProjectStore.getState().treeRevision).toBe(revision + 1);
    });

    it.each(['close/reopen', 'rename ABA', 'project ABA', 'invalidate'])('cancels old pending work after %s', lifetime => {
        open();
        queueSceneDocumentText(path, source + '# stale');
        if (lifetime === 'close/reopen') { useWorkbenchStore.getState().closeTab(path); open(); }
        if (lifetime === 'rename ABA') {
            useWorkbenchStore.getState().renameTabPath('/Game/renamed.zerith', path);
            useWorkbenchStore.getState().renameTabPath(path, '/Game/renamed.zerith');
            open();
        }
        if (lifetime === 'project ABA') { useProjectStore.getState().setProject('/Else', []); useProjectStore.getState().setProject('/Game', []); open(); }
        if (lifetime === 'invalidate') { invalidateSceneDocumentLifetime(path); open(); }
        const current = currentSceneDocument(path);
        vi.advanceTimersByTime(2000);
        expect(currentSceneDocument(path)).toBe(current);
        expect(currentSceneDocument(path)?.text).toBe(source);
    });

    it('settles inactive work without replacing or activating the current projection', () => {
        open();
        queueSceneDocumentText(path, source.replace('Voiced', 'Inactive'));
        open('aria: "Other"', '/Game/other.zerith');
        const root = useScriptStore.getState().rootScript;
        vi.advanceTimersByTime(200);
        expect(currentSceneDocument(path)?.result?.success).toBe(true);
        expect(useProjectStore.getState().scenes.intro[0].text).toBe('Inactive');
        expect(useProjectStore.getState().activeFile).toBe('/Game/other.zerith');
        expect(useScriptStore.getState().rootScript).toBe(root);
    });

    it('uses the schema registered while waiting and refuses schema ABA mutations during compile after one retry', () => {
        open();
        queueSceneDocumentText(path, source + '# pending');
        SchemaRegistry.register(type, z.looseObject({ required: z.string(), type: z.literal(type) }));
        vi.advanceTimersByTime(200);
        expect(currentSceneDocument(path)?.result?.success).toBe(false);
        let calls = 0;
        const changing = z.looseObject({ type: z.literal(type) }).superRefine(() => {
            calls++;
            delete SchemaRegistry.schemas[type];
            SchemaRegistry.schemas[type] = changing;
        });
        SchemaRegistry.register(type, changing);
        queueSceneDocumentText(path, source + '# retry');
        vi.advanceTimersByTime(200);
        expect(calls).toBe(2);
        expect(currentSceneDocument(path)?.status).toBe('unavailable');
        vi.advanceTimersByTime(5000);
        expect(calls).toBe(2);
    });

    it('fences reentrant newer text and handles a throwing refinement as unavailable', () => {
        open();
        let invoked = false;
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).superRefine(() => {
            if (!invoked) { invoked = true; queueSceneDocumentText(path, source + '# newer'); }
        }));
        queueSceneDocumentText(path, source + '# old');
        vi.advanceTimersByTime(200);
        expect(currentSceneDocument(path)).toMatchObject({ status: 'pending', text: source + '# newer' });
        vi.advanceTimersByTime(200);
        expect(currentSceneDocument(path)).toMatchObject({ status: 'settled', text: source + '# newer' });
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).superRefine(() => { throw new Error('Refinement failed'); }));
        queueSceneDocumentText(path, source + '# throws');
        vi.advanceTimersByTime(200);
        expect(currentSceneDocument(path)).toMatchObject({ message: 'Refinement failed', status: 'unavailable' });
    });

    it.each(['preview', 'blur', 'visual view'])('%s flush revalidates mutable refinement state even without schema revision changes', purpose => {
        let enabled = true;
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).refine(() => enabled));
        open();
        enabled = false;
        expect(flushSceneDocument(path, purpose)?.result?.success).toBe(false);
    });

    it('refuses a captured settled transaction after rename-away/back without recompiling', () => {
        open();
        const captured = currentSceneDocument(path)!;
        useWorkbenchStore.getState().renameTabPath('/Game/renamed.zerith', path);
        useWorkbenchStore.getState().renameTabPath(path, '/Game/renamed.zerith');
        const transform = vi.fn(() => compileSceneDocument(path, source + '# stale').result);
        expect(() => transactSceneDocument(captured, transform)).toThrow('changed');
        expect(transform).not.toHaveBeenCalled();
    });

    it('normal plugin registry events schedule current-schema diagnostics without another key', () => {
        open();
        SchemaRegistry.register(type, z.looseObject({ required: z.string(), type: z.literal(type) }));
        notifyPluginRegistryChanged();
        expect(currentSceneDocument(path)?.status).toBe('pending');
        vi.advanceTimersByTime(200);
        expect(currentSceneDocument(path)?.result?.success).toBe(false);
    });

    it('disposal cancels queued work and rejects its late publication', () => {
        open();
        queueSceneDocumentText(path, source + '# pending');
        disposeSceneDocumentServices();
        const disposed = currentSceneDocument(path);
        expect(disposed?.status).toBe('unavailable');
        vi.advanceTimersByTime(2000);
        expect(currentSceneDocument(path)).toBe(disposed);
    });

    it('bounds registry notifications emitted by a mutating refinement', () => {
        open();
        let calls = 0;
        const changing = z.looseObject({ type: z.literal(type) }).superRefine(() => {
            calls++;
            delete SchemaRegistry.schemas[type];
            SchemaRegistry.schemas[type] = changing;
            notifyPluginRegistryChanged();
        });
        SchemaRegistry.register(type, changing);
        queueSceneDocumentText(path, source + '# mutating event');
        vi.advanceTimersByTime(5000);
        expect(calls).toBe(2);
        expect(currentSceneDocument(path)?.status).toBe('unavailable');
    });

    it('stops registry-refresh publication when its synchronous listener replaces the project', () => {
        open();
        open(source, '/Game/other.zerith');
        const unsubscribe = useProjectStore.subscribe(state => {
            if (Object.values(state.sceneDocuments).some(record => record.status === 'pending')) useProjectStore.getState().setProject('/Else', []);
        });
        try { notifyPluginRegistryChanged(); } finally { unsubscribe(); }
        vi.advanceTimersByTime(2000);
        expect(useProjectStore.getState().projectPath).toBe('/Else');
        expect(useProjectStore.getState().sceneDocuments).toEqual({});
    });

    it('refuses schema changes triggered by a synchronous settled-publication subscriber', () => {
        open();
        queueSceneDocumentText(path, source + '# publication');
        const unsubscribe = useProjectStore.subscribe(state => {
            if (Object.values(state.sceneDocuments).some(record => record.status === 'settled')) {
                SchemaRegistry.register(type, z.looseObject({ required: z.string(), type: z.literal(type) }));
                notifyPluginRegistryChanged();
            }
        });
        try {
            expect(flushSceneDocument(path)?.status).toBe('unavailable');
            expect(useProjectStore.getState().scenes).not.toHaveProperty('intro');
            vi.advanceTimersByTime(5000);
            expect(currentSceneDocument(path)?.status).toBe('unavailable');
        } finally { unsubscribe(); }
    });
});

describe('bounded authority-owned typing history', () => {
    it('keeps one IME anchor across candidate pauses while transient text still settles', () => {
        open();
        queueSceneDocumentText(path, source + '# に', 'composition');
        vi.advanceTimersByTime(2000);
        expect(currentSceneDocument(path)?.status).toBe('settled');
        queueSceneDocumentText(path, source + '# 日本語', 'composition');
        expect(sceneDocumentHistoryFor(path).past).toEqual([source]);
        closeSceneDocumentHistoryGroup(path);
        travelSceneDocumentHistory('undo');
        expect(currentSceneDocument(path)?.text).toBe(source);
        travelSceneDocumentHistory('redo');
        expect(currentSceneDocument(path)?.text).toBe(source + '# 日本語');
    });
    it('installs exact undo and redo targets even when a plugin refinement throws', () => {
        open();
        queueSceneDocumentText(path, source + '# edit');
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).superRefine(() => { throw new Error('Broken plugin'); }));
        travelSceneDocumentHistory('undo');
        expect(currentSceneDocument(path)).toMatchObject({ message: 'Broken plugin', status: 'unavailable', text: source });
        travelSceneDocumentHistory('redo');
        expect(currentSceneDocument(path)).toMatchObject({ message: 'Broken plugin', status: 'unavailable', text: source + '# edit' });
    });
    it('groups word/backspace across idle compile, isolates paste and explicit navigation, and restores exact CRLF/Unicode', () => {
        open();
        queueSceneDocumentText(path, source + '# a');
        vi.advanceTimersByTime(210);
        queueSceneDocumentText(path, source + '# ab');
        queueSceneDocumentText(path, source + '# a');
        expect(sceneDocumentHistoryFor(path).past).toEqual([source]);
        queueSceneDocumentText(path, source + '# pasted 🐈', 'isolated');
        closeSceneDocumentHistoryGroup(path);
        queueSceneDocumentText(path, source + '# next');
        expect(sceneDocumentHistoryFor(path).past).toHaveLength(3);
        travelSceneDocumentHistory('undo');
        expect(currentSceneDocument(path)?.text).toBe(source + '# pasted 🐈');
        travelSceneDocumentHistory('undo');
        expect(currentSceneDocument(path)?.text).toBe(source + '# a');
        travelSceneDocumentHistory('undo');
        expect(currentSceneDocument(path)?.text).toBe(source);
        travelSceneDocumentHistory('redo');
        expect(currentSceneDocument(path)?.text).toBe(source + '# a');
        expect(currentSceneDocument(path)?.status).toBe('settled');
        queueSceneDocumentText(path, source + '# branch');
        expect(sceneDocumentHistoryFor(path).future).toEqual([]);
    });

    it('closes on the typing idle deadline and obeys frame and UTF-16 byte eviction budgets', () => {
        open();
        queueSceneDocumentText(path, source + '# first');
        vi.advanceTimersByTime(751);
        queueSceneDocumentText(path, source + '# second');
        expect(sceneDocumentHistoryFor(path).past).toHaveLength(2);
        for (let index = 0; index < 120; index++) queueSceneDocumentText(path, source + `# ${index}`, 'isolated');
        expect(sceneDocumentHistoryFor(path).past).toHaveLength(100);
        const large = '# ' + '🐈'.repeat(500_000);
        for (let index = 0; index < 10; index++) queueSceneDocumentText(path, large + index, 'isolated');
        expect(sceneDocumentHistoryFor(path).past.reduce((sum, text) => sum + text.length * 2, 0)).toBeLessThanOrEqual(16 * 1024 * 1024);
    });
});
