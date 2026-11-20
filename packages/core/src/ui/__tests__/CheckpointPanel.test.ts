import { Container } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';

import type { Engine } from '../../Engine';

import { EventBus } from '../../managers/EventBus';
import { OverlayManager, preserveOverlayPresentation } from '../../managers/OverlayManager';
import { DefaultTheme } from '../../utils/Theme';
import { CheckpointPanel } from '../CheckpointPanel';

const config = { backgroundAlpha: 0.9, backgroundColor: 0, buttonAlpha: 1, buttonColor: 0, buttonHeight: 40, buttonHoverColor: 1, buttonSpacing: 10, buttonWidth: 300, fontFamily: 'Arial', fontSize: 20, textColor: 1, uiScale: 1 };
function fixture() {
    const events = new EventBus();
    const layer = new Container();
    const overlay = new OverlayManager({ display: { height: 720, width: 1280 }, events, overlayConfigProvider: { getConfig: () => config }, overlayLayer: layer, themeProvider: { getTheme: () => DefaultTheme } });
    const releaseFlow = vi.fn();
    overlay.configurePlaybackPause(() => releaseFlow);
    const first = {}, second = {};
    const metadata = { speaker: 'A', text: 'Again' };
    const checkpoints = { backTarget: () => first, list: vi.fn(() => [{ handle: first, metadata }, { handle: second, metadata }]) };
    const restoreCheckpoint = vi.fn<(handle: object) => Promise<void>>(() => Promise.resolve());
    const panel = new CheckpointPanel({ checkpoints, events, restoreCheckpoint } as unknown as Engine, overlay, { show: vi.fn() });
    overlay.registerPanel(panel); overlay.open(); overlay.showPanel(panel);
    return { checkpoints, events, first, layer, overlay, panel, releaseFlow, restoreCheckpoint };
}

it('keeps native menus and flow pause through await and adopted-state failure; selects the exact repeated handle', async () => {
    const h = fixture();
    let fail!: (error: Error) => void;
    h.restoreCheckpoint.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
    h.overlay.focus.navigate('down'); h.overlay.focus.confirm();
    expect(h.restoreCheckpoint).toHaveBeenCalledExactlyOnceWith(h.first);
    h.overlay.close(); h.overlay.focus.back(); h.overlay.focus.confirm();
    expect(h.overlay.isOpen).toBe(true); expect(h.releaseFlow).not.toHaveBeenCalled();
    h.checkpoints.list.mockReturnValue([{ handle: h.first, metadata: { speaker: 'A', text: 'Again' } }]);
    fail(new Error('Presentation failed after restoring story.'));
    await vi.waitFor(() => expect(h.overlay.focus.count).toBe(2));
    expect(h.overlay.isOpen).toBe(true); expect(h.releaseFlow).not.toHaveBeenCalled();
    h.overlay.focus.confirm(); await vi.waitFor(() => expect(h.overlay.isOpen).toBe(false));
    expect(h.releaseFlow).toHaveBeenCalledTimes(1); h.overlay.destroy();
});

describe('native overlay preservation', () => {
    it('detaches menu roots during clear, then reattaches them even when restore ownership is lost during clear', () => {
        const h = fixture(); const roots = [...h.layer.children]; let owns = true;
        preserveOverlayPresentation(h.overlay, () => { expect(h.layer.children).toHaveLength(0); owns = false; }, () => owns);
        expect(h.layer.children).toEqual(roots); expect(roots.every(root => !root.destroyed)).toBe(true);
        h.overlay.destroy();
    });

    it('does not clear after detachment changes ownership, or resurrect roots closed during clear', () => {
        const h = fixture(); const clear = vi.fn();
        let owns = true;
        h.layer.children[0].once('removed', () => { owns = false; });
        preserveOverlayPresentation(h.overlay, clear, () => owns);
        expect(clear).not.toHaveBeenCalled(); expect(h.layer.children).toHaveLength(2);
        preserveOverlayPresentation(h.overlay, () => h.overlay.close(), () => true);
        expect(h.layer.children).toHaveLength(0); expect(h.overlay.isOpen).toBe(false);
        h.overlay.destroy();
    });

    it('reattaches surviving current roots on clear failure and handles unknown overlays only while owned', () => {
        const h = fixture();
        expect(() => preserveOverlayPresentation(h.overlay, () => { throw new Error('clear failed'); }, () => true)).toThrow('clear failed');
        expect(h.layer.children).toHaveLength(2);
        const clear = vi.fn(); preserveOverlayPresentation({}, clear, () => false); expect(clear).not.toHaveBeenCalled();
        preserveOverlayPresentation({}, clear, () => true); expect(clear).toHaveBeenCalledTimes(1); h.overlay.destroy();
    });

    it('removes checkpoint listeners when a native menu is destroyed while restoration is pending', async () => {
        const h = fixture(); let finish!: () => void;
        h.restoreCheckpoint.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
        h.overlay.focus.confirm(); h.overlay.destroy(); finish(); await Promise.resolve(); await Promise.resolve();
        expect(() => h.events.emit('checkpoint:changed')).not.toThrow(); expect(h.layer.children).toHaveLength(0);
    });
});
