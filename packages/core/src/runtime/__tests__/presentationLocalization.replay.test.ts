import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlowContinuation } from '../../managers/flowContinuation';
import type { BaseCommand } from '../../types';

const rendering = vi.hoisted(() => ({ choices: vi.fn(), font: vi.fn() }));
vi.mock('../../handlers/choice/ChoiceRenderer', () => ({ captureChoiceRendering() {}, ChoiceRenderer: class { create = rendering.choices; setFontFamily = rendering.font; destroy() {} setSelected() {} } }));

import { CallHandler } from '../../handlers/CallHandler';
import { ChoiceHandler } from '../../handlers/ChoiceHandler';
import { DialogueHandler } from '../../handlers/DialogueHandler';
import { EventBus } from '../../managers/EventBus';
import { sourceFingerprint } from '../../managers/flowContinuation';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { ReadProgressManager } from '../../managers/ReadProgressManager';
import { SceneManager } from '../../managers/SceneManager';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { createRuntimeLocalization } from '../presentationLocalization';

const line = (lineId: string, text: string): BaseCommand => ({ instant: true, lineId, speaker: '', text, type: 'dialogue', voice: 'authored.ogg' });
async function fixture() {
    const scripts = { A: [{ name: 'outer', type: 'call' }, line('shared', 'Scene source')] };
    const macros = { inner: [line('shared', 'Inner source'), line('tail', 'Inner tail source')], outer: [{ options: [{ commands: [{ name: 'inner', type: 'call' }], label: 'Choice source', labelId: 'shared' }], type: 'choice' }, line('tail', 'Outer tail source')] };
    const before = JSON.stringify({ macros, scripts });
    const fingerprint = sourceFingerprint(scripts.A, Object.entries(macros));
    const localization = createRuntimeLocalization({ defaultLocale: 'fr', fontFamilies: { en: 'owned-en', fr: 'owned-fr' }, locales: Object.fromEntries(['en', 'fr'].map(locale => [locale, { locale, namespaces: { alternate: { shared: `Inner ${locale}`, tail: `Inner tail ${locale}` }, 'macro.outer': { shared: `Choice ${locale}`, tail: `Outer tail ${locale}` }, 'scene.A': { shared: `Scene ${locale}` } } }])), macroNamespaces: { inner: 'alternate' }, macros, profiles: Object.fromEntries(['en', 'fr'].map(locale => [locale, { font: { assetUrl: `${locale}.woff2`, family: 'Requested family' }, voices: { alternate: { shared: `inner-${locale}.ogg` } } }])), scenes: scripts });
    const events = new EventBus();
    const assets = createAssetManagerMock();
    const logger = createLoggerMock();
    const scenes = new SceneManager({ assets, events, logger });
    scenes.loadOwnedContent(scripts, macros);
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const history = new HistoryManager();
    const state = createStateManagerMock();
    const storage = new Map<string, string>();
    const provider = { getItem: (key: string) => storage.get(key), removeItem: (key: string) => { storage.delete(key); }, setItem: (key: string, value: string) => { storage.set(key, value); } };
    const progress = new ReadProgressManager(provider);
    const audio = createAudioManagerMock();
    const played = vi.spyOn(audio, 'playVoiceLine');
    const dialogue = new DialogueHandler(assets, {} as never, audio, createDisplayManagerMock(), events, flow, history, logger, state, { localizeText: localization.resolve, presentationResources: localization.resources, readNamespace: () => scenes.currentSceneName, readProgress: progress, typewriterSpeed: 0 });
    flow.registerHandlers([new CallHandler(logger, scenes, flow), new ChoiceHandler({} as never, events, flow, {}, { localizeText: localization.resolve, resources: localization.resources }), dialogue]);
    const restore = async (saved: FlowContinuation) => {
        flow.stop(); flow.resetHandlers();
        const prepared = await scenes.prepareSaveRestore('A', 0, saved);
        scenes.commitSaveRestore(prepared); flow.restoreSaveContinuation(saved); flow.start(); await settle();
    };
    return { audio, before, dialogue, events, fingerprint, flow, history, localization, macros, played, progress, provider, restore, scenes, scripts, state };
}
async function settle() { for (let index = 0; index < 60; index++) await Promise.resolve(); }

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('cross-locale verified continuation replay', () => {
    it('replays pending nested macro choices and dialogues in the selected locale once, preserving history/read IDs and source fingerprints', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const h = await fixture();
        h.flow.start(); await settle();
        expect(rendering.choices.mock.calls.at(-1)![0]).toEqual([{ label: 'Choice fr' }]);
        const choice = h.flow.captureSaveContinuation();
        expect(choice.provenance?.replay).toBeDefined();
        h.localization.setSelection({ kind: 'locale', locale: 'en' });
        await h.restore(choice);
        expect(rendering.choices.mock.calls.at(-1)![0]).toEqual([{ label: 'Choice en' }]);
        h.events.emit('input:choose', 0); await settle();
        expect(h.state.system.dialogue?.text).toBe('Inner en');
        expect(h.played).toHaveBeenCalledWith('inner-en.ogg', expect.any(Object));
        expect(rendering.font).toHaveBeenLastCalledWith('owned-en');
        const saved = h.flow.captureSaveContinuation();
        expect(h.flow.currentPresentationContext?.provenance.frames.map(frame => frame.macro)).toEqual(['outer', 'inner']);
        h.localization.setSelection({ kind: 'locale', locale: 'fr' });
        const voiceCount = h.played.mock.calls.length;
        await h.restore(saved);
        expect(h.state.system.dialogue?.text).toBe('Inner fr');
        expect(h.played).toHaveBeenCalledTimes(voiceCount);
        const renderer = Object.getOwnPropertyDescriptor(h.dialogue, 'renderer')!.value as { messageText: { style: { fontFamily: string } } };
        expect(renderer.messageText.style.fontFamily).toBe('owned-fr');
        expect(h.history.getAll().map(entry => entry.text)).toEqual(['Inner en']);
        expect(h.progress.getAllAuthored()).toEqual([{ lineId: 'shared', unit: { kind: 'macro', name: 'inner' } }]);
        expect(new ReadProgressManager(h.provider).getAllAuthored()).toEqual(h.progress.getAllAuthored());
        await h.flow.playNext();
        expect(h.state.system.dialogue?.text).toBe('Inner tail fr');
        expect(h.history.getAll().map(entry => entry.text)).toEqual(['Inner en', 'Inner tail fr']);
        expect(sourceFingerprint(h.scripts.A, Object.entries(h.macros))).toBe(h.fingerprint);
        expect(JSON.stringify({ macros: h.macros, scripts: h.scripts })).toBe(h.before);
        h.flow.stop(); h.flow.resetHandlers();
    });

    it('uses source fallback for a playable legacy macro replay with no verified ancestry', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        const h = await fixture();
        h.flow.start(); await settle(); h.events.emit('input:choose', 0); await settle();
        const saved = h.flow.captureSaveContinuation();
        const legacy = { ...saved };
        delete legacy.provenance;
        await h.restore(legacy);
        expect(h.state.system.dialogue?.text).toBe('Inner source');
        expect(h.flow.currentPresentationContext?.provenance.origin.kind).toBe('unknown');
        h.flow.stop(); h.flow.resetHandlers();
    });
});
