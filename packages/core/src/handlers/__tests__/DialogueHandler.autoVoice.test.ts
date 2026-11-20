import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PresentationResources, RuntimeLocalizationCatalog } from '../../runtime/presentationLocalization';
import type { Script } from '../../types';
import type { DialogueCommand } from '../DialogueHandler';

import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { HistoryManager } from '../../managers/HistoryManager';
import { SceneManager } from '../../managers/SceneManager';
import { createRuntimeLocalization } from '../../runtime/presentationLocalization';
import { buildVoiceConventionIndex, voiceConventionSourceUnits } from '../../source';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { CallHandler } from '../CallHandler';
import { DialogueRenderer } from '../dialogue/DialogueRenderer';
import { DialogueHandler } from '../DialogueHandler';
import { JumpHandler } from '../JumpHandler';

const config = { directory: 'voice', extension: 'wav' };
const clip = (namespace: string, lineId: string) => `voice/${namespace}/${lineId}.wav`;
const line = (lineId: string, voice?: string): DialogueCommand => ({ instant: true, lineId, speaker: '', text: lineId, type: 'dialogue', ...(voice === undefined ? {} : { voice }) });

async function fixture(catalog: RuntimeLocalizationCatalog, start = Object.keys(catalog.scenes ?? {})[0]) {
    const assets = createAssetManagerMock(), events = new EventBus(), logger = createLoggerMock();
    const scenes = new SceneManager({ assets, events, logger });
    scenes.loadOwnedContent(catalog.scenes ?? {}, catalog.macros);
    await scenes.jumpToScene(start);
    const flow = new FlowManager({ events, handlers: new Map(), logger, scenes });
    const audio = createAudioManagerMock();
    const playVoiceLine = vi.spyOn(audio, 'playVoiceLine');
    const localization = createRuntimeLocalization(catalog);
    const voice = vi.fn<PresentationResources['voice']>((...arguments_) => localization.resources.voice(...arguments_));
    const state = createStateManagerMock();
    const handler = new DialogueHandler(assets, {} as never, audio, createDisplayManagerMock(), events,
        flow, new HistoryManager(), logger, state, { authoredRead: false, authoredReadTracking: false,
            presentationResources: { ...localization.resources, voice }, typewriterSpeed: 0 });
    flow.registerHandlers([handler, new CallHandler(logger, scenes, flow), new JumpHandler(scenes)]);
    return { assets, flow, handler, localization, playVoiceLine, scenes, state, voice };
}

async function settle() { for (let step = 0; step < 100; step++) await Promise.resolve(); }

beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.spyOn(DialogueRenderer.prototype, 'createPromptBlinker').mockReturnValue({ destroy: vi.fn() });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('native automatic dialogue voice', () => {
    it('orders locale and raw attachments above automatic voice and follows an authored macro through a jump', async () => {
        const scenes: Record<string, Script> = { intro: [line('locale', 'unused.wav'), line('command', 'command.wav'), line('same'), { name: 'intro', type: 'call' }], other: [] };
        const macros = { intro: [{ to: 'other', type: 'jump' }, line('same')] };
        const index = buildVoiceConventionIndex(config, voiceConventionSourceUnits({ macros, scenes }),
            [clip('scene.intro', 'locale'), clip('scene.intro', 'command'), clip('scene.intro', 'same'), clip('macro.intro', 'same')]);
        const h = await fixture({ autoVoice: { index }, defaultLocale: 'en', locales: { en: { locale: 'en', namespaces: {} } }, macros,
            profiles: { en: { voices: { 'scene.intro': { locale: 'locale.wav' } } } }, scenes });
        try {
            h.flow.start(); await settle();
            for (let count = 0; count < 3; count++) { await h.flow.playNext(); await settle(); }
            expect(h.scenes.currentSceneName).toBe('other');
            expect(h.playVoiceLine.mock.calls.map(([url]) => url)).toEqual([
                'locale.wav', 'command.wav', clip('scene.intro', 'same'), clip('macro.intro', 'same'),
            ]);
        } finally { h.flow.destroy(); }
    });

    it('maps only native Preview capability and rejects an injected line, copied context and forged owner', async () => {
        const script = [line('one')];
        const path = clip('scene.intro', 'one');
        const index = buildVoiceConventionIndex(config, voiceConventionSourceUnits({ scenes: { intro: script } }), [path]);
        const h = await fixture({ autoVoice: { index, previewScene: 'intro' }, scenes: { intro: script, preview: script } }, 'preview');
        try {
            h.flow.injectCommands([line('one')]); h.flow.start(); await settle();
            expect(h.playVoiceLine).not.toHaveBeenCalled();
            await h.flow.playNext(); await settle();
            expect(h.playVoiceLine).toHaveBeenCalledTimes(1);
            expect(h.playVoiceLine).toHaveBeenCalledWith(path, expect.any(Object));
            const [text, execution, owner] = h.voice.mock.calls.at(-1)!;
            if (!execution || !owner) throw new Error('Native presentation owner unavailable.');
            expect(h.localization.resources.voice(text, execution)).toBeUndefined();
            expect(h.localization.resources.voice(text, execution, { current: () => true })).toBeUndefined();
            expect(h.localization.resources.voice(text, { ...execution }, owner)).toBeUndefined();
            await h.handler.execute(line('one'), execution); await settle();
            expect(h.playVoiceLine).toHaveBeenCalledTimes(1);
        } finally { h.flow.destroy(); }
    });

    it('discards a pending automatic recording after authored content is replaced during resolution', async () => {
        const scenes = { intro: [line('one')] };
        const path = clip('scene.intro', 'one');
        const h = await fixture({ autoVoice: { index: buildVoiceConventionIndex(config, voiceConventionSourceUnits({ scenes }), [path]) }, scenes });
        let resolve!: (value: string) => void;
        const resolveAsset = vi.fn(() => new Promise<string>(done => { resolve = done; }));
        h.assets.resolve = resolveAsset;
        try {
            h.flow.start(); await settle();
            expect(resolveAsset).toHaveBeenCalledWith(path);
            expect(h.state.system.dialogue?.text).toBe('one');
            h.scenes.loadOwnedContent(scenes);
            resolve(path); await settle();
            expect(h.playVoiceLine).not.toHaveBeenCalled();
        } finally { h.flow.destroy(); }
    });
});
