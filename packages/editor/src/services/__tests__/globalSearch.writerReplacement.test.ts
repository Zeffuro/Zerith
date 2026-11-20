import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const io = vi.hoisted(() => ({ read: vi.fn<(path: string) => Promise<string>>(), write: vi.fn<(path: string, text: string, options?: { expectedContent?: string }, current?: () => boolean) => Promise<void>>() }));
vi.mock('../fs', async original => ({ ...await original<typeof import('../fs')>(), fsReadDirectory: () => Promise.resolve([]), fsReadTextFile: io.read, fsWriteTextFile: io.write }));
vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));
vi.mock('../../plugins/commandPlugins', () => ({ getPlugin: () => ({}) }));

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import { loadProjectManifest } from '../../store/project/projectPreparation';
import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { applySearchReplacement, prepareSearchReplacement } from '../globalSearch/applyReplacement';
import { collectSearchMatches } from '../globalSearch/orchestration';
import { collectReplacementFiles } from '../globalSearch/replacementOrchestration';
import { replacementSourceContent } from '../globalSearch/replacementSource';
import { resolveGlobalSearchTextOptions } from '../globalSearch/textSearch';
import { currentSceneDocument, travelSceneDocumentHistory } from '../sceneDocuments/authority';
import { queueSceneDocumentText } from '../sceneDocuments/drafts';
import { sceneDocumentHistoryFor } from '../sceneDocuments/history';
import { openWriterSceneDocument } from '../sceneDocuments/open';

const path = '/Game/a.zerith';
const other = '/Game/z.zerith';
const type = 'plugin.replacement';
const source = '# hero direction 🐈\r\nscene intro\r\nnamespace story.intro\r\naria:   "hero hero" [lineId="hero.identity", voice={"assetUrl":"v.ogg","cue":"hero cue"}] # hero note\r\nchoice [id="hero.choice"]:\r\n  - "hero option" [id="hero.option",labelId="hero.label"]:\r\n    set enabled toggle\r\ncommand { "type":"plugin.replacement", "opaque":{"keep": [1,  2], "text":"untouched"} }\r\n';
const disk = new Map<string, string>();
const options = resolveGlobalSearchTextOptions({});

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}

function files(replacement = 'champion') {
    const data = useProjectStore.getState();
    const matches = collectSearchMatches('hero', data, options).filter(match => match.filePath === path);
    return { data, files: collectReplacementFiles('hero', replacement, [...matches, ...matches], data, options), matches };
}

function tab() { return useWorkbenchStore.getState().tabs.find(entry => entry.path === path)!; }

beforeEach(async () => {
    useWorkbenchStore.getState().clearTabs();
    useProjectStore.getState().setProject(undefined, []);
    SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }));
    disk.clear();
    disk.set('/Game/game.json', JSON.stringify({ scenes: { ending: 'z.zerith', intro: 'a.zerith' }, startScene: 'intro' }));
    disk.set(path, source); disk.set(other, source.replace('scene intro', 'scene ending').replaceAll('hero.', 'ending.'));
    io.read.mockReset().mockImplementation(file => Promise.resolve(disk.get(file)!));
    io.write.mockReset().mockImplementation((file, text, expected, current) => {
        if (current && !current()) throw new Error('Request expired');
        if (disk.get(file) !== expected?.expectedContent) throw new Error('Disk conflict');
        disk.set(file, text);
        return Promise.resolve();
    });
    useProjectStore.getState().setProject('/Game', [], await loadProjectManifest('/Game'));
    await openWriterSceneDocument(path, 'json');
});

afterEach(() => { useWorkbenchStore.getState().clearTabs(); delete SchemaRegistry.schemas[type]; vi.restoreAllMocks(); });

describe('lossless writer search replacement', () => {
    it('deduplicates exact string intents, saves raw comments/opaque/CRLF and keeps one undo frame', async () => {
        const run = files('hero+');
        const intents = run.files[0].stringEdits!;
        expect(new Set(intents.map(intent => JSON.stringify(intent.path))).size).toBe(intents.length);
        expect(intents.every(intent => !['id', 'labelId', 'lineId', 'type'].includes(String(intent.path.at(-1))))).toBe(true);
        const plan = await prepareSearchReplacement(run.files, run.data);
        expect(plan.files[0].content).toContain('aria:   "hero+ hero+"');
        const result = await applySearchReplacement(plan);
        expect(result).toEqual({ failed: [], saved: [path], skipped: [] });
        const expected = source.replace('"hero hero"', '"hero+ hero+"').replace('"hero cue"', '"hero+ cue"').replace('"hero option"', '"hero+ option"');
        expect(disk.get(path)).toBe(expected);
        expect(tab()).toMatchObject({ dirty: false, savedTextContent: expected, textContent: expected });
        expect(currentSceneDocument(path)?.text).toBe(expected);
        expect(useProjectStore.getState().scenes.intro[0].text).toBe('hero+ hero+');
        expect(sceneDocumentHistoryFor(path).past).toEqual([source]);
        travelSceneDocumentHistory('undo');
        expect(tab().textContent).toBe(source);
        expect(tab().dirty).toBe(true);
        travelSceneDocumentHistory('redo');
        expect(tab().textContent).toBe(expected);
        expect(tab().dirty).toBe(false);
        expect(disk.get(path)).toBe(expected);
    });

    it('keeps stable IDs/types visible but nonreplaceable and refuses forged identity edits', () => {
        const run = files();
        expect(run.matches.find(match => match.valuePath?.at(-1) === 'lineId')?.replaceable).toBe(false);
        const forged = { ...run.matches.find(match => match.valuePath?.at(-1) === 'lineId')!, replaceable: true };
        expect(() => collectReplacementFiles('hero', 'changed', [forged], run.data, options)).toThrow('identities');
        expect(() => replacementSourceContent({ ...run.files[0], stringEdits: [{ expectedValue: 'hero.identity', path: [0, 'lineId'], value: 'changed' }] }, source, JSON.stringify(run.data.scenes.intro))).toThrow('identities');
    });

    it('refuses stale matched values before preparing a field intent', () => {
        const run = files();
        run.data.scenes.intro[0].text = 'changed';
        expect(() => collectReplacementFiles('hero', 'next', run.matches, run.data, options)).toThrow('changed since search');
        expect(io.write).not.toHaveBeenCalled();
    });

    it('refuses forged inherited writer intents without changing Object.prototype', () => {
        const run = files();
        Object.defineProperty(Object.prototype, 'replacementProbe', { configurable: true, value: 'hero', writable: true });
        try {
            const forged = { ...run.files[0], stringEdits: [{ expectedValue: 'hero', path: [0, '__proto__', 'replacementProbe'], value: 'changed' }] };
            expect(() => replacementSourceContent(forged, source, JSON.stringify(run.data.scenes.intro))).toThrow('changed since search');
            expect(Object.getOwnPropertyDescriptor(Object.prototype, 'replacementProbe')?.value).toBe('hero');
            expect(io.write).not.toHaveBeenCalled();
        } finally { Reflect.deleteProperty(Object.prototype, 'replacementProbe'); }
    });

    it('replaces valid own __proto__/constructor JSON fields without prototype mutation', async () => {
        const raw = 'command {"type":"plugin.replacement","__proto__":{"text":"hero"},"constructor":{"prototype":{"text":"hero"}}}\r\n';
        disk.set(path, source + raw);
        await openWriterSceneDocument(path, 'json');
        const before = Object.getOwnPropertyDescriptor(Object.prototype, 'text');
        const run = files();
        const result = await applySearchReplacement(await prepareSearchReplacement(run.files, run.data));
        expect(result.saved).toEqual([path]);
        expect(disk.get(path)).toContain(raw.replaceAll('"text":"hero"', '"text":"champion"'));
        expect(Object.getOwnPropertyDescriptor(Object.prototype, 'text')).toEqual(before);
    });

    it.each(['invalid', 'stale', 'unsupported'] as const)('blocks %s source without a write', async kind => {
        const run = files();
        if (kind === 'invalid') disk.set(path, 'aria: "unfinished');
        if (kind === 'stale') disk.set(path, source.replace('hero hero', 'new source'));
        if (kind === 'unsupported') delete run.files[0].stringEdits;
        await expect(prepareSearchReplacement(run.files, run.data)).rejects.toThrow();
        expect(io.write).not.toHaveBeenCalled();
    });

    it('revalidates mutable refinement state at confirmation and at queued write dispatch', async () => {
        let valid = true;
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).refine(() => valid));
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        valid = false;
        const result = await applySearchReplacement(plan);
        expect(result.saved).toEqual([]);
        expect(io.write).not.toHaveBeenCalled();
        valid = true;
        const second = await prepareSearchReplacement(run.files, run.data);
        io.write.mockImplementation((_file, _text, _options, current) => {
            valid = false;
            current?.();
            return Promise.resolve();
        });
        const secondResult = await applySearchReplacement(second);
        expect(secondResult.saved).toEqual([]);
        expect(disk.get(path)).toBe(source);
    });

    it.each(['throw', 'project ABA', 'tab lifetime'] as const)('fences a %s refinement during validation', async mutation => {
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        let invoked = false;
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).superRefine(() => {
            if (invoked) return;
            invoked = true;
            if (mutation === 'throw') throw new Error('Refinement failed');
            if (mutation === 'project ABA') { useProjectStore.getState().setProject('/Other', []); useProjectStore.getState().setProject('/Game', []); }
            else {
                const old = tab();
                useWorkbenchStore.getState().closeTab(old.id);
                useWorkbenchStore.getState().openOrFocusTab({ ...old, textContent: source });
            }
        }));
        const result = await applySearchReplacement(plan);
        expect(result.saved).toEqual([]);
        expect(io.write).not.toHaveBeenCalled();
        expect(disk.get(path)).toBe(source);
    });

    it('uses file CAS after confirmation and retains externally changed bytes', async () => {
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        disk.set(path, source + '# external\r\n');
        const result = await applySearchReplacement(plan);
        expect(result.saved).toEqual([]);
        expect(result.failed[0].message).toContain('Disk conflict');
        expect(tab().textContent).toBe(source);
        expect(disk.get(path)).toBe(source + '# external\r\n');
    });

    it('advances the written baseline while preserving a newer pending raw draft and its history', async () => {
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        const gate = deferred();
        io.write.mockImplementationOnce(async (file, text, expected, current) => {
            current?.(); await gate.promise;
            if (disk.get(file) !== expected?.expectedContent) throw new Error('Disk conflict');
            disk.set(file, text);
        });
        const running = applySearchReplacement(plan);
        const newer = source.replace('hero hero', 'Newer raw draft');
        queueSceneDocumentText(path, newer);
        gate.resolve();
        const result = await running;
        expect(result.saved).toEqual([path]);
        expect(tab()).toMatchObject({ dirty: true, savedTextContent: plan.files[0].content, textContent: newer });
        expect(currentSceneDocument(path)?.text).toBe(newer);
        expect(sceneDocumentHistoryFor(path).past).toEqual([source]);
        expect(disk.get(path)).toBe(plan.files[0].content);
    });

    it('does not reconcile a closed/reopened same-ID source after an in-flight write', async () => {
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        const gate = deferred();
        io.write.mockImplementationOnce(async (file, text, _expected, current) => { current?.(); await gate.promise; disk.set(file, text); });
        const running = applySearchReplacement(plan);
        useWorkbenchStore.getState().closeTab(tab().id);
        await openWriterSceneDocument(path, 'json');
        const reopened = tab();
        gate.resolve();
        const result = await running;
        expect(result.saved).toEqual([path]);
        expect(tab()).toBe(reopened);
        expect(tab().savedTextContent).toBe(source);
        expect(currentSceneDocument(path)?.text).toBe(source);
    });

    it('rejects a confirmation after a same-ID close/reopen before write', async () => {
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        useWorkbenchStore.getState().closeTab(tab().id);
        await openWriterSceneDocument(path, 'json');
        const result = await applySearchReplacement(plan);
        expect(result.saved).toEqual([]);
        expect(io.write).not.toHaveBeenCalled();
    });

    it('rejects a retargeted source path before writing the old file', async () => {
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        useProjectStore.setState({ scenePaths: { ...useProjectStore.getState().scenePaths, intro: other } });
        const result = await applySearchReplacement(plan);
        expect(result.saved).toEqual([]);
        expect(io.write).not.toHaveBeenCalled();
    });

    it('reconciles the actual active document path when search uses its canonical alias', async () => {
        const alias = '/Game/./a.zerith';
        disk.set(alias, source);
        useWorkbenchStore.getState().closeTab(tab().id);
        await openWriterSceneDocument(alias, 'json');
        const run = files();
        const result = await applySearchReplacement(await prepareSearchReplacement(run.files, run.data));
        expect(result.saved).toEqual([path]);
        expect(useProjectStore.getState().activeFile).toBe(alias);
        expect(useScriptStore.getState().rootScript[0]).toMatchObject({ text: 'champion champion' });
        expect(currentSceneDocument(alias)?.path).toBe(alias);
    });

    it.each(['project ABA', 'rename ABA'] as const)('does not adopt into %s during in-flight I/O', async change => {
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        const gate = deferred();
        io.write.mockImplementationOnce(async (file, text, _expected, current) => { current?.(); await gate.promise; disk.set(file, text); });
        const running = applySearchReplacement(plan);
        if (change === 'project ABA') {
            useProjectStore.getState().setProject('/Other', []);
            useProjectStore.getState().setProject('/Game', []);
        } else {
            useWorkbenchStore.getState().renameTabPath('/Game/renamed.zerith', path);
            useWorkbenchStore.getState().renameTabPath(path, '/Game/renamed.zerith');
        }
        const record = currentSceneDocument(path);
        gate.resolve();
        const result = await running;
        expect(result.saved).toEqual([path]);
        expect(currentSceneDocument(path)).toBe(record);
        expect(tab().savedTextContent).toBe(source);
    });

    it('keeps the written raw source clean but unavailable if refinement state changes during I/O', async () => {
        let valid = true;
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).refine(() => valid));
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        const write = io.write.getMockImplementation()!;
        io.write.mockImplementation(async (file, text, expected, current) => { await write(file, text, expected, current); valid = false; });
        const result = await applySearchReplacement(plan);
        expect(result.saved).toEqual([path]);
        expect(tab()).toMatchObject({ dirty: false, savedTextContent: plan.files[0].content, textContent: plan.files[0].content });
        expect(currentSceneDocument(path)?.result?.success).toBe(false);
        expect(useProjectStore.getState().scenes).not.toHaveProperty('intro');
    });

    it('updates an inactive source without replacing the current projection or activating its tab', async () => {
        const run = files();
        const plan = await prepareSearchReplacement(run.files, run.data);
        await openWriterSceneDocument(other, 'json');
        const root = useScriptStore.getState().rootScript;
        const result = await applySearchReplacement(plan);
        expect(result.saved).toEqual([path]);
        expect(useProjectStore.getState().activeFile).toBe(other);
        expect(useWorkbenchStore.getState().activeTab()?.path).toBe(other);
        expect(useScriptStore.getState().rootScript).toBe(root);
        expect(useProjectStore.getState().scenes.intro[0].text).toBe('champion champion');
    });

    it('keeps a successful earlier writer replacement when a later write fails', async () => {
        const data = useProjectStore.getState();
        const matches = collectSearchMatches('hero', data, options);
        const targets = collectReplacementFiles('hero', 'champion', matches, data, options);
        const plan = await prepareSearchReplacement(targets, data);
        const write = io.write.getMockImplementation()!;
        io.write.mockImplementation((file, text, expected, current) => file === other ? Promise.reject(new Error('Permission denied')) : write(file, text, expected, current));
        const result = await applySearchReplacement(plan);
        expect(result.saved).toEqual([path]);
        expect(result.failed).toEqual([{ filePath: other, message: 'Permission denied' }]);
        expect(useProjectStore.getState().scenes.intro[0].text).toBe('champion champion');
        expect(useProjectStore.getState().scenes.ending[0].text).toBe('hero hero');
    });
});
