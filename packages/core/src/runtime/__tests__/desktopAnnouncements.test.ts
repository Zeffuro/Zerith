import { expect, it, vi } from 'vitest';

import { createDesktopAnnouncementQueue } from '../desktopAnnouncements';

function fixture() {
    let next = 0;
    const frames = new Map<number, FrameRequestCallback>();
    const invoke = vi.fn<(_: string, arguments_: { text?: string }) => Promise<unknown>>().mockResolvedValue(true);
    const hasFocus = vi.fn(() => true);
    const events = new EventTarget();
    const window = {
        __TAURI_INTERNALS__: { invoke },
        addEventListener: events.addEventListener.bind(events),
        cancelAnimationFrame: (frame: number) => { frames.delete(frame); },
        document: { hasFocus },
        removeEventListener: events.removeEventListener.bind(events),
        requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++next, callback); return next; },
    } as unknown as Window;
    const flush = () => {
        const ready = [...frames.values()];
        frames.clear();
        for (const callback of ready) callback(0);
    };
    return { events, flush, hasFocus, invoke, window };
}

it('detects a supported native command and delivers adjacent descriptions and dialogue in order', async () => {
    const { flush, invoke, window } = fixture();
    const queue = await createDesktopAnnouncementQueue(window);
    queue?.announce('A lamp\0 lights the station.');
    queue?.announce('Mira: The clock stopped.');
    expect(invoke).toHaveBeenCalledExactlyOnceWith('accessibility_announce', {});
    flush();
    expect(invoke).toHaveBeenNthCalledWith(2, 'accessibility_announce', { text: 'A lamp lights the station.\nMira: The clock stopped.' });
});

it('drops queued messages after clear, blur, or disposal', async () => {
    const { events, flush, hasFocus, invoke, window } = fixture();
    const queue = await createDesktopAnnouncementQueue(window);
    queue?.announce('Before restoring');
    queue?.clear();
    queue?.announce('Before losing focus');
    hasFocus.mockReturnValue(false);
    events.dispatchEvent(new Event('blur'));
    queue?.announce('While inactive');
    hasFocus.mockReturnValue(true);
    flush();
    queue?.announce('Before disposal');
    queue?.dispose();
    flush();
    expect(invoke).toHaveBeenCalledOnce();
});

it('switches future announcements to the fallback after a transport failure', async () => {
    const { flush, invoke, window } = fixture();
    const queue = await createDesktopAnnouncementQueue(window);
    const fallback = vi.fn();
    queue?.onUnavailable(fallback);
    invoke.mockRejectedValueOnce(new Error('Connection closed'));
    queue?.announce('Before transport failure');
    flush();
    await vi.waitFor(() => expect(fallback).toHaveBeenCalledOnce());
    queue?.announce('After transport failure');
    flush();
    expect(invoke).toHaveBeenCalledTimes(2);
});

it('leaves DOM announcements available when the platform lacks the command', async () => {
    const { invoke, window } = fixture();
    invoke.mockRejectedValueOnce(new Error('Unknown command'));
    await expect(createDesktopAnnouncementQueue(window)).resolves.toBeUndefined();
    invoke.mockResolvedValueOnce(false);
    await expect(createDesktopAnnouncementQueue(window)).resolves.toBeUndefined();
});
