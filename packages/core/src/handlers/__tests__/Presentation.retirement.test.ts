import { Sprite, Texture } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import type { IAnimationManager } from '../../interfaces/managers';

import { HistoryManager } from '../../managers/HistoryManager';
import { ReadProgressManager } from '../../managers/ReadProgressManager';
import { capturePresentationRestoreOwners, retirePresentationRestoreOwners } from '../../runtime/presentationRestoreOwnership';
import { createAssetManagerMock, createAudioManagerMock, createDisplayManagerMock, createEventBusMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { createFlowManagerHarness } from '../../test-utils/flowManagerHarness';
import { normalizeDialogueVoiceAttachment } from '../../utils/DialogueVoice';
import { BackgroundHandler } from '../BackgroundHandler';
import { DialogueVoiceController } from '../dialogue/DialogueVoiceController';
import { TypewriterController } from '../dialogue/TypewriterController';
import { DialogueHandler } from '../DialogueHandler';
import { TransitionHandler } from '../TransitionHandler';

describe('native presentation retirement at model adoption', () => {
    it('prevents an old background load from writing or drawing without invoking reset', async () => {
        let finish!: (texture: Texture) => void;
        const assets = createAssetManagerMock({ load: <T>() => new Promise<T>(resolve => { finish = resolve as (texture: Texture) => void; }) });
        const display = createDisplayManagerMock(), state = createStateManagerMock();
        const handler = new BackgroundHandler(assets, display, state, createEventBusMock());
        const pending = handler.execute({ assetUrl: 'old.png', type: 'background' });
        const reset = vi.spyOn(handler, 'reset');
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([handler]));
        expect(reset).not.toHaveBeenCalled();
        state.system.background = 'restored.png'; finish(Texture.WHITE); await pending;
        expect(state.system.background).toBe('restored.png');
        expect(display.layers.background.children).toHaveLength(0);
        handler.destroy();
    });

    it('prevents an old fade completion from publishing into the adopted system', async () => {
        let finish!: () => void;
        const to = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
        const kill = vi.fn(); const display = createDisplayManagerMock(), state = createStateManagerMock();
        const handler = new TransitionHandler({ killTweensOf: kill, to } as unknown as IAnimationManager, display, state);
        const pending = handler.execute({ action: 'fade_out', type: 'transition' });
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([handler]));
        expect(kill).not.toHaveBeenCalled(); expect(display.layers.overlay.children).toHaveLength(1);
        state.system.fadeAlpha = 0.2; finish(); await pending;
        expect(state.system.fadeAlpha).toBe(0.2); handler.destroy();
    });

    it('retires pending portraits and dialogue before they can overwrite adopted state or read progress', async () => {
        let finish!: (texture: Texture) => void;
        const assets = createAssetManagerMock({ load: <T>() => new Promise<T>(resolve => { finish = resolve as (texture: Texture) => void; }) });
        const display = createDisplayManagerMock(), history = new HistoryManager(), progress = new ReadProgressManager(), state = createStateManagerMock();
        const { flow } = createFlowManagerHarness([]);
        const handler = new DialogueHandler(assets, {} as never, createAudioManagerMock(), display, createEventBusMock(), flow, history,
            createLoggerMock(), state, { characters: { aria: { displayName: 'Aria', name: 'aria', portraitUrl: 'old.png' } }, readNamespace: () => 'intro', readProgress: progress });
        const pending = handler.execute({ instant: true, lineId: 'old', speaker: 'aria', text: 'Old', type: 'dialogue' });
        retirePresentationRestoreOwners(capturePresentationRestoreOwners([handler]));
        history.clear(); state.system.dialogue = { speaker: '', text: 'Restored' };
        finish(Texture.WHITE); await pending;
        expect(state.system.dialogue.text).toBe('Restored'); expect(history.length).toBe(0);
        expect(progress.hasRead('old', 'intro')).toBe(false);
        expect((display.layers.sprites.children[0] as Sprite).texture).not.toBe(Texture.WHITE);
        handler.destroy(); flow.destroy();
    });

    it('resolves only native prompt waiters inline and performs abort cleanup after retirement returns', async () => {
        const writer = new TypewriterController(); const external = new AbortController();
        const aborted = vi.fn(), destroy = vi.fn(); let promptSignal: AbortSignal | undefined;
        const pending = writer.run({ consumeSkip: () => false, createPromptBlinker: () => ({ destroy }), getMessageText: () => '', initialSpeed: 1,
            playVoice: () => Promise.resolve(), setMessageText: vi.fn(), signal: external.signal, tokens: [{ type: 'prompt' }],
            waitForPromptInput: signal => { promptSignal = signal; return new Promise(resolve => { signal.addEventListener('abort', () => { aborted(); resolve(); }, { once: true }); }); } });
        writer.retire(); expect(aborted).not.toHaveBeenCalled();
        await pending;
        expect(promptSignal?.aborted).toBe(true); expect(external.signal.aborted).toBe(false);
        expect(aborted).toHaveBeenCalledOnce(); expect(destroy).toHaveBeenCalledOnce();
    });

    it('prevents an old voice resolution from admitting a new recording after retirement', async () => {
        let finish!: (url: string) => void;
        const assets = createAssetManagerMock({ resolve: () => new Promise(resolve => { finish = resolve; }) });
        const audio = createAudioManagerMock(); const playVoiceLine = vi.spyOn(audio, 'playVoiceLine');
        const controller = new DialogueVoiceController(assets, audio, createLoggerMock());
        const playback = controller.start(normalizeDialogueVoiceAttachment('old.wav'), new AbortController().signal)!;
        controller.retire(); expect(playVoiceLine).not.toHaveBeenCalled();
        finish('resolved-old.wav');
        expect(await playback.finished).toEqual({ reason: 'stopped' });
        expect(playVoiceLine).not.toHaveBeenCalled();
        controller.reset();
    });
});
