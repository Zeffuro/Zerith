import { describe, expect, it, vi } from 'vitest';

import { balanceTypewriterHtml, TypewriterController } from '../TypewriterController';

describe('balanceTypewriterHtml', () => {
    it('closes open nested formatting tags for intermediate typewriter frames', () => {
        expect(balanceTypewriterHtml('<b><span style="color: red;">AN')).toBe(
            '<b><span style="color: red;">AN</span></b>',
        );
    });

    it('leaves completed markup unchanged', () => {
        expect(balanceTypewriterHtml('<b><span style="color: red;">AN</span></b>')).toBe(
            '<b><span style="color: red;">AN</span></b>',
        );
    });
});

describe('TypewriterController', () => {
    it('renders balanced intermediate markup without changing the completed text', async () => {
        const frames: string[] = [];
        let messageText = '';

        await new TypewriterController().run({
            consumeSkip: () => false,
            createPromptBlinker: () => ({ destroy: vi.fn() }),
            getMessageText: () => messageText,
            initialSpeed: 1,
            playVoice: vi.fn(),
            setMessageText: (text) => {
                messageText = text;
                frames.push(text);
            },
            signal: new AbortController().signal,
            tokens: [{ type: 'text', val: '<b><span style="color: red;">AN</span></b>' }],
            waitForPromptInput: vi.fn(),
        });

        expect(frames).toContain('<b><span style="color: red;">A</span></b>');
        expect(messageText).toBe('<b><span style="color: red;">AN</span></b>');
    });

    it('does not persist temporary closing tags across wait tokens', async () => {
        const frames: string[] = [];
        let messageText = '';

        await new TypewriterController().run({
            consumeSkip: () => false,
            createPromptBlinker: () => ({ destroy: vi.fn() }),
            getMessageText: () => messageText,
            initialSpeed: 0,
            playVoice: vi.fn(),
            setMessageText: (text) => {
                messageText = text;
                frames.push(text);
            },
            signal: new AbortController().signal,
            tokens: [
                { type: 'text', val: '<b>Hi' },
                { ms: 0, type: 'wait' },
                { type: 'text', val: '</b>' },
            ],
            waitForPromptInput: vi.fn(),
        });

        expect(frames).toContain('<b>Hi</b>');
        expect(messageText).toBe('<b>Hi</b>');
    });

    it('continues rendering when cosmetic blip playback fails', async () => {
        let messageText = '';

        await expect(new TypewriterController().run({
            blipUrl: '/assets/sfx/missing.wav',
            consumeSkip: () => false,
            createPromptBlinker: () => ({ destroy: vi.fn() }),
            getMessageText: () => messageText,
            initialSpeed: 1,
            playVoice: vi.fn(() => Promise.reject(new Error('Unable to decode audio data'))),
            setMessageText: (text) => {
                messageText = text;
            },
            signal: new AbortController().signal,
            tokens: [{ type: 'text', val: 'Hi' }],
            waitForPromptInput: vi.fn(),
        })).resolves.toBeUndefined();

        expect(messageText).toBe('Hi');
    });

    it('skips typewriter and wait delays when reduced motion is enabled', async () => {
        let messageText = '';

        await new TypewriterController().run({
            consumeSkip: () => false,
            createPromptBlinker: () => ({ destroy: vi.fn() }),
            getMessageText: () => messageText,
            initialSpeed: 1000,
            playVoice: vi.fn(),
            reducedMotion: true,
            setMessageText: (text) => {
                messageText = text;
            },
            signal: new AbortController().signal,
            tokens: [
                { ms: 1000, type: 'wait' },
                { type: 'text', val: 'Hi' },
            ],
            waitForPromptInput: vi.fn(),
        });

        expect(messageText).toBe('Hi');
    });

    it('reveals emoji sequences and combining marks as complete graphemes', async () => {
        const frames: string[] = [];
        await renderText('👩‍🚀e\u0301🇯🇵', frames);
        expect(frames).toEqual(['👩‍🚀', '👩‍🚀e\u0301', '👩‍🚀e\u0301🇯🇵']);
    });

    it('reveals HTML entities atomically and does not delay or blip for formatting tags', async () => {
        const frames: string[] = [];
        const playVoice = vi.fn(async () => {});
        await renderText('<b title="1 > 0">A&amp;&#x1F600;</b>', frames, { blipUrl: 'blip.wav', playVoice });
        expect(frames).toEqual([
            '<b title="1 > 0">A</b>',
            '<b title="1 > 0">A&amp;</b>',
            '<b title="1 > 0">A&amp;&#x1F600;</b>',
        ]);
        expect(playVoice).toHaveBeenCalledTimes(3);
    });

    it.each([false, true])('batches instant text without audio work (reduced motion: %s)', async reducedMotion => {
        const frames: string[] = [];
        const playVoice = vi.fn(async () => {});
        const prompt = vi.fn(async () => {});
        await new TypewriterController().run({
            blipUrl: 'blip.wav',
            consumeSkip: () => false,
            createPromptBlinker: () => ({ destroy: vi.fn() }),
            getMessageText: () => '',
            initialSpeed: reducedMotion ? 30 : 0,
            playVoice,
            reducedMotion,
            setMessageText: text => frames.push(text),
            signal: new AbortController().signal,
            tokens: [{ type: 'text', val: '<b>Hello 👋</b>' }, { type: 'prompt' }, { type: 'text', val: 'Again' }],
            waitForPromptInput: prompt,
        });
        expect(frames).toEqual(['<b>Hello 👋</b>', '<b>Hello 👋</b>Again']);
        expect(playVoice).not.toHaveBeenCalled();
        expect(prompt).toHaveBeenCalledOnce();
    });

    it('does not publish another frame after cancellation during blip playback', async () => {
        const frames: string[] = [];
        const controller = new AbortController();
        await renderText('Hello', frames, {
            blipUrl: 'blip.wav',
            playVoice: () => { controller.abort(); return Promise.resolve(); },
            signal: controller.signal,
        });
        expect(frames).toEqual([]);
    });

    it('reveals the rest of a Unicode text token when skip is requested', async () => {
        const frames: string[] = [];
        await renderText('👩‍🚀Hello', frames, { consumeSkip: () => frames.length === 1 });
        expect(frames).toEqual(['👩‍🚀', '👩‍🚀Hello']);
    });
});

async function renderText(text: string, frames: string[], options: Partial<Parameters<TypewriterController['run']>[0]> = {}) {
    await new TypewriterController().run({
        consumeSkip: () => false,
        createPromptBlinker: () => ({ destroy: vi.fn() }),
        getMessageText: () => '',
        initialSpeed: 1,
        playVoice: vi.fn(async () => {}),
        setMessageText: frame => frames.push(frame),
        signal: new AbortController().signal,
        tokens: [{ type: 'text', val: text }],
        waitForPromptInput: vi.fn(),
        ...options,
    });
}
