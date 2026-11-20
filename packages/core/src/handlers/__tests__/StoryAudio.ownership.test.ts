import { describe, expect, it, vi } from 'vitest';

import { createAssetManagerMock, createAudioManagerMock, createEventBusMock, createLoggerMock, createStateManagerMock } from '../../test-utils/audioHarness';
import { BgmHandler } from '../BgmHandler';
import { SfxHandler } from '../SfxHandler';

describe('story audio handler lifetimes', () => {
    it('does not start or publish BGM after reset while asset resolution was pending', async () => {
        let finish!: (url: string) => void;
        const assets = createAssetManagerMock({ resolve: () => new Promise<string>(resolve => { finish = resolve; }) });
        const audio = createAudioManagerMock();
        const played = vi.spyOn(audio, 'playBgm');
        const state = createStateManagerMock();
        const handler = new BgmHandler(assets, audio, createLoggerMock(), state, createEventBusMock());
        const pending = handler.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        handler.reset();
        finish('/old.ogg');
        await pending;
        expect(played).not.toHaveBeenCalled();
        expect(state.system.bgm).toBeUndefined();
    });

    it('does not overwrite a newer BGM action with a late earlier asset resolution', async () => {
        let finish!: (url: string) => void;
        const assets = createAssetManagerMock({ resolve: url => url === '/old.ogg' ? new Promise<string>(resolve => { finish = resolve; }) : Promise.resolve(url) });
        const audio = createAudioManagerMock();
        const played = vi.spyOn(audio, 'playBgm');
        const state = createStateManagerMock();
        const handler = new BgmHandler(assets, audio, createLoggerMock(), state, createEventBusMock());
        const pending = handler.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        await handler.execute({ action: 'play', assetUrl: '/new.ogg', type: 'bgm' });
        finish('/old.ogg');
        await pending;
        expect(played).toHaveBeenCalledTimes(1);
        expect(state.system.bgm).toBe('/new.ogg');
    });

    it('does not republish BGM state after the manager playback await was reset', async () => {
        let finish!: () => void;
        const audio = createAudioManagerMock({ playBgm: vi.fn(() => new Promise<void>(resolve => { finish = resolve; })) });
        const state = createStateManagerMock();
        const handler = new BgmHandler(createAssetManagerMock(), audio, createLoggerMock(), state, createEventBusMock());
        const pending = handler.execute({ action: 'play', assetUrl: '/old.ogg', type: 'bgm' });
        await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
        handler.reset();
        finish();
        await pending;
        expect(state.system.bgm).toBeUndefined();
    });

    it('does not start late SFX after reset while preserving concurrent effects in the same lifetime', async () => {
        let finish!: (url: string) => void;
        const assets = createAssetManagerMock({ resolve: url => url === '/old.wav' ? new Promise<string>(resolve => { finish = resolve; }) : Promise.resolve(url) });
        const audio = createAudioManagerMock();
        const played = vi.spyOn(audio, 'playSfx');
        const handler = new SfxHandler(assets, audio, createLoggerMock());
        const pending = handler.execute({ assetUrl: '/old.wav', type: 'sfx' });
        (handler as unknown as { reset?: () => void }).reset?.();
        await handler.execute({ assetUrl: '/new.wav', type: 'sfx' });
        finish('/old.wav');
        await pending;
        expect(played).toHaveBeenCalledTimes(1);
        expect(played).toHaveBeenCalledWith('/new.wav', 0.8, { signal: expect.any(AbortSignal) as unknown, source: { kind: 'url', url: '/new.wav' } });
    });
});
