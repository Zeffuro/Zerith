import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Script } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { SchemaRegistry } from '../../schemas';
import { injectChildren } from '../commandProvenance';
import { commitJointModelRestore, prepareJointCheckpointRestore } from '../jointModelRestore';
import { OwnedContinuationCheckpoints } from '../ownedCheckpointPool';
import { OwnedContentCatalog } from '../ownedContent';
import { admitOwnedContinuation } from '../ownedContinuation';

async function fixture(script: Script, templates: Record<string, Script> = {}) {
    const events = new EventBus(); const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadOwnedContent({ large: script }, templates); await scenes.jumpToScene('large');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const execute = vi.fn(); flow.registerHandler({ autoNext: false, execute, type: 'dialogue' });
    flow.start(); for (let index = 0; index < 25; index++) await Promise.resolve();
    return { execute, flow, scenes };
}
const leaves = (count: number): Script => Array.from({ length: count }, () => ({ key: 'x', type: 'set', value: 1 }));
const chapter = (): Script => Array.from({ length: 250 }, () => ({ speaker: '', text: 'x'.repeat(9000), type: 'dialogue' }));
afterEach(() => vi.restoreAllMocks());

describe('native checkpoint geometry', () => {
    it('preserves a full pool if native seed construction throws before admission', () => {
        const command = { speaker: '', text: 'Owned', type: 'dialogue' }, catalog = new OwnedContentCatalog({ A: [command] });
        const admission = admitOwnedContinuation(catalog, 'A', { injectedCommands: [], nextIndex: 1, replay: { command, kind: 'dialogue' }, runtimeScript: [{ command, kind: 'original', originalIndex: 0 }], sourceFingerprint: catalog.fingerprint('A') });
        const pool = new OwnedContinuationCheckpoints(catalog, { maxCount: 1 });
        const old = pool.capture(admission);
        const before = pool.stats;
        const capture = OwnedContentCatalog.prototype.captureScope.bind(catalog); let calls = 0;
        const hook = vi.spyOn(OwnedContentCatalog.prototype, 'captureScope').mockImplementation((...arguments_) => {
            if (++calls === 2) throw new Error('Native seed construction failed.');
            return capture(...arguments_);
        });
        try {
            expect(() => pool.capture(admission)).toThrow('Native seed construction failed');
            expect(pool.current(old)).toBe(true); expect(pool.stats).toEqual(before);
        } finally { hook.mockRestore(); pool.clear(); }
    });

    it('restores a 2.25 MiB chapter without wire fingerprints or chapter serialization', async () => {
        const h = await fixture(chapter());
        const stringify = vi.spyOn(JSON, 'stringify');
        const handle = h.flow.captureContinuationCheckpoint();
        expect(stringify).not.toHaveBeenCalled();
        const fingerprint = vi.spyOn(OwnedContentCatalog.prototype, 'fingerprint').mockImplementation(() => { throw new Error('wire fingerprint'); });
        const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, handle);
        commitJointModelRestore(h.scenes, h.flow, plan);
        expect(stringify).not.toHaveBeenCalled(); expect(fingerprint).not.toHaveBeenCalled();
        await h.flow.playNext();
        expect((h.execute.mock.calls.at(-1)?.[0] as import('../../types').BaseCommand).text).toBe('x'.repeat(9000));
        expect(h.flow.isContinuationCheckpointCurrent(handle)).toBe(true);
        fingerprint.mockRestore(); stringify.mockRestore();
        expect(() => h.flow.materializeContinuationCheckpoint(handle)).toThrow('primary');
    });

    it('retains normal source replacement invalidation and fresh closed-over schema rejection', async () => {
        const h = await fixture(chapter()); const handle = h.flow.captureContinuationCheckpoint();
        const original = SchemaRegistry.get('dialogue')!; let valid = true;
        SchemaRegistry.register('dialogue', original.refine(() => valid));
        try {
            const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, handle);
            valid = false;
            expect(() => commitJointModelRestore(h.scenes, h.flow, plan)).toThrow('admission');
            expect(h.flow.currentPresentationContext).toBeDefined();
            valid = true; h.scenes.addScene('large', chapter());
            expect(h.flow.isContinuationCheckpointCurrent(handle)).toBe(false);
            await expect(prepareJointCheckpointRestore(h.scenes, h.flow, handle)).rejects.toThrow('expired');
        } finally { SchemaRegistry.register('dialogue', original); }
    });
    it('restores chapters with large unused templates without encoding a source identity', async () => {
        const h = await fixture([{ speaker: '', text: 'Small root', type: 'dialogue' }], { one: chapter(), two: chapter() });
        const handle = h.flow.captureContinuationCheckpoint();
        expect(() => h.flow.materializeContinuationCheckpoint(handle)).toThrow('primary');
        const json = vi.spyOn(JSON, 'stringify');
        const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, handle); commitJointModelRestore(h.scenes, h.flow, plan);
        expect(json).not.toHaveBeenCalled(); json.mockRestore();
        await h.flow.playNext();
        expect(h.flow.currentPresentationContext?.provenance.origin).toMatchObject({ address: { unit: { kind: 'scene', name: 'large' } }, kind: 'authored' });
        h.scenes.registerTemplate('one', chapter());
        expect(h.flow.isContinuationCheckpointCurrent(handle)).toBe(false);
    });

    it('keeps the accepted 8k portable primary and restores its native checkpoint', async () => {
        const script: Script = Array.from({ length: 8000 }, (_value, index) => ({ lineId: `line-${index}`, speaker: 'Guide', text: `${index}: Chapter prose café. ${'A quiet sentence. '.repeat(4)}`, type: 'dialogue' }));
        const h = await fixture(script); const handle = h.flow.captureContinuationCheckpoint();
        const primary = h.flow.captureSaveContinuation();
        expect(new TextEncoder().encode(JSON.stringify(primary)).length).toBeLessThan(4 * 1024 * 1024);
        const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, handle); commitJointModelRestore(h.scenes, h.flow, plan);
        await h.flow.playNext(); expect(h.flow.currentPresentationContext?.provenance.origin.kind).toBe('authored');
        expect(h.flow.captureSaveContinuation().replay?.command.lineId).toBe('line-0');
    }, 30_000);

    it('retains nested macro choice addresses and IDs while future invocation IDs remain fresh', async () => {
        const events = new EventBus(); const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
        scenes.loadOwnedContent({ A: [{ name: 'outer', type: 'call' }, ...chapter()] }, {
            inner: [{ options: [{ commands: [{ speaker: '', text: 'Picked', type: 'dialogue' }], label: 'Pick' }], type: 'choice' }],
            outer: [{ name: 'inner', type: 'call' }, { speaker: '', text: 'Outer tail', type: 'dialogue' }],
        }); await scenes.jumpToScene('A');
        const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
        flow.registerHandlers([new CallHandler(logger as never, scenes, flow), { autoNext: false, execute: () => {}, type: 'dialogue' }, { autoNext: false, execute: () => { events.emit('choice:shown', 1); }, type: 'choice' }]);
        flow.start(); for (let index = 0; index < 30; index++) await Promise.resolve();
        const before = flow.currentPresentationContext!; const handle = flow.captureContinuationCheckpoint();
        const plan = await prepareJointCheckpointRestore(scenes, flow, handle); commitJointModelRestore(scenes, flow, plan);
        await flow.playNext(); const restored = flow.currentPresentationContext!;
        expect(restored.provenance).toEqual(before.provenance); expect(restored.occurrence).toBeGreaterThan(before.occurrence);
        const selected = (scenes.readAuthoredUnit({ kind: 'macro', name: 'inner' })![0].options as { commands: Script }[])[0].commands;
        injectChildren(flow, selected, restored, ['options', 0, 'commands']);
        flow.completePresentation('choice'); await flow.playNext();
        expect(flow.currentPresentationContext?.provenance.origin).toMatchObject({ address: { path: [0, 'options', 0, 'commands', 0], unit: { kind: 'macro', name: 'inner' } }, kind: 'authored' });
        expect(flow.currentPresentationContext?.provenance.frames.map(frame => frame.id)).toEqual(before.provenance.frames.map(frame => frame.id));
    });

    it('keeps unknown plugin-injected origins unknown across native restore', async () => {
        const h = await fixture([{ speaker: '', text: 'Root', type: 'dialogue' }]);
        h.flow.injectCommands([{ speaker: '', text: 'Plugin', type: 'dialogue' }]); await h.flow.playNext();
        const handle = h.flow.captureContinuationCheckpoint(); const origin = h.flow.currentPresentationContext?.provenance.origin;
        expect(origin?.kind).toBe('unknown');
        const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, handle); commitJointModelRestore(h.scenes, h.flow, plan);
        await h.flow.playNext(); expect(h.flow.currentPresentationContext?.provenance.origin).toEqual(origin);
    });

    it('charges template names and own special keys to the retained source resource', () => {
        const templates = Object.fromEntries(['__proto__', 'constructor', 'a:b', '🙂'].map(name => [name, []]));
        const catalog = new OwnedContentCatalog({ A: [] }, templates);
        const scope = catalog.captureScope('A', []);
        const bytes = new TextEncoder().encode(JSON.stringify(catalog.entries('macro'))).length;
        expect(catalog.resources(scope)[1].bytes).toBe(bytes);
        expect(catalog.entries('macro').map(([name]) => name)).toEqual(Object.keys(templates));
    });

    it('rejects excessive native command geometry at capture using cached profiles without evicting an old handle', async () => {
        const h = await fixture([{ speaker: '', text: 'Root', type: 'dialogue' }, { commands: leaves(9999), type: 'block' }]);
        const old = h.flow.captureContinuationCheckpoint();
        for (let index = 0; index < 6; index++) h.scenes.injectCommands([{ commands: leaves(25_000), type: 'block' }]);
        const json = vi.spyOn(JSON, 'stringify'); const schema = vi.spyOn(SchemaRegistry, 'getCommandSchema');
        expect(() => h.flow.captureContinuationCheckpoint()).toThrow('Native checkpoint validation budget');
        expect(json).not.toHaveBeenCalled(); expect(schema).not.toHaveBeenCalled();
        json.mockRestore(); schema.mockRestore();
        expect(h.flow.isContinuationCheckpointCurrent(old)).toBe(true);
        const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, old); commitJointModelRestore(h.scenes, h.flow, plan);
        expect(h.scenes.scriptLength).toBe(2);
    }, 30_000);

    it('restores a near-4-MiB admitted unit while leaving portable wire admission unchanged', async () => {
        const text = 'x'.repeat(4 * 1024 * 1024 - 256);
        const h = await fixture([{ speaker: '', text, type: 'dialogue' }]);
        const handle = h.flow.captureContinuationCheckpoint();
        const json = vi.spyOn(JSON, 'stringify');
        const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, handle); commitJointModelRestore(h.scenes, h.flow, plan);
        expect(json).not.toHaveBeenCalled(); json.mockRestore();
        await h.flow.playNext();
        expect((h.execute.mock.calls.at(-1)?.[0] as import('../../types').BaseCommand).text).toHaveLength(text.length);
        expect(() => h.flow.materializeContinuationCheckpoint(handle)).toThrow('primary');
    });

    it('handles escaped authored text without treating fingerprint expansion as native data', async () => {
        const text = '"'.repeat(1_100_000);
        const h = await fixture([{ speaker: '', text, type: 'dialogue' }]); const handle = h.flow.captureContinuationCheckpoint();
        const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, handle); commitJointModelRestore(h.scenes, h.flow, plan);
        await h.flow.playNext();
        expect((h.execute.mock.calls.at(-1)?.[0] as import('../../types').BaseCommand).text).toHaveLength(text.length);
    });

    it('preserves admitted opaque metadata depth through native model guards', async () => {
        let metadata: unknown = 0; for (let index = 0; index < 62; index++) metadata = { next: metadata };
        const h = await fixture([{ metadata, speaker: '', text: 'Deep', type: 'dialogue' }]); const handle = h.flow.captureContinuationCheckpoint();
        const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, handle); commitJointModelRestore(h.scenes, h.flow, plan);
        await h.flow.playNext(); expect(h.flow.currentPresentationContext?.provenance.origin.kind).toBe('authored');
    });

});
