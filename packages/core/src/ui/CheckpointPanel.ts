import { Container, Graphics, Text } from 'pixi.js';

import type { Engine } from '../Engine';
import type { INotificationManager, IOverlayManager } from '../interfaces/managers';
import type { RuntimeCheckpointHandle, RuntimeCheckpointMetadata } from '../runtime/runtimeCheckpointHistory';
import type { MenuPanel, PanelBuildDeps } from '../types';

import { cleanHistoryPanelText } from './HistoryPanel';
import { createButton, createPanelTitle, registerFocusableButton } from './UIComponents';

export class CheckpointPanel implements MenuPanel {
    id = 'checkpoints';
    label = 'Earlier moments';
    private readonly engine: Engine;
    private readonly notifications: INotificationManager;
    private readonly overlay: IOverlayManager;

    constructor(engine: Engine, overlay: IOverlayManager, notifications: INotificationManager) {
        this.engine = engine;
        this.overlay = overlay;
        this.notifications = notifications;
    }

    build(deps: PanelBuildDeps, stepBack = false) {
        const { display, focus, onClose, overlayConfig: cfg, theme } = deps;
        const root = new Container();
        root.eventMode = 'static';
        root.on('pointerdown', event => event.stopPropagation());
        let busy = false;
        let page = 0;
        let warning = '';
        const pageSize = Math.max(1, Math.floor((display.height - 300) / (cfg.buttonHeight + 10)));
        const addButton = (label: string, y: number, action: () => void) => {
            const guarded = () => { if (!busy && !root.destroyed) action(); };
            const width = Math.min(700, display.width - 80);
            const textLimit = Math.max(12, Math.floor((width - 30) / ((cfg.fontSize - 4) * 0.65)));
            const visibleLabel = label.length > textLimit ? `${label.slice(0, textLimit - 1)}…` : label;
            const control = createButton(theme, cfg, { fontSize: cfg.fontSize - 4, label: visibleLabel, width, x: display.width / 2, y }, guarded);
            root.addChild(control);
            registerFocusableButton(theme, cfg, focus, control, guarded, { width });
        };
        const restore = async (handle: RuntimeCheckpointHandle) => {
            if (busy || root.destroyed) return;
            busy = true;
            const release = this.overlay.acquireBusy?.();
            try {
                await this.engine.restoreCheckpoint(handle);
                if (!root.destroyed) { release?.(); this.overlay.close(); }
            } catch (error) {
                if (!root.destroyed) {
                    warning = error instanceof Error ? error.message : 'Could not return to that moment.';
                    this.notifications.show(warning);
                }
            } finally {
                release?.();
                busy = false;
                if (!root.destroyed) render();
            }
        };
        const render = () => {
            if (busy || root.destroyed) return;
            for (const child of root.removeChildren()) child.destroy({ children: true });
            focus.clear();
            focus.onBack = () => { if (!busy) onClose(); };
            root.addChild(new Graphics().rect(0, 0, display.width, display.height).fill({ alpha: 0.95, color: cfg.backgroundColor }));
            root.addChild(createPanelTitle(cfg, display.width, 'EARLIER MOMENTS'));
            const entries = this.engine.checkpoints.list().toReversed();
            page = Math.min(page, Math.max(0, Math.ceil(entries.length / pageSize) - 1));
            const note = new Text({ style: { fill: cfg.textColor, fontFamily: cfg.fontFamily, fontSize: cfg.fontSize - 6, wordWrap: true, wordWrapWidth: display.width - 80 }, text: warning || (entries.length > 0 ? 'Choose a moment to return to. Later progress will be replaced.' : 'No earlier moments are available yet.') });
            note.position.set(40, 65);
            root.addChild(note);
            for (const [index, entry] of entries.slice(page * pageSize, (page + 1) * pageSize).entries()) {
                addButton(checkpointLabel(entry.metadata, entries.length - page * pageSize - index), 120 + index * (cfg.buttonHeight + 10), () => { void restore(entry.handle); });
            }
            let y = display.height - cfg.buttonHeight * 2 - 30;
            if (page > 0) { addButton('Newer moments', y, () => { page--; render(); }); y -= cfg.buttonHeight + 5; }
            if ((page + 1) * pageSize < entries.length) addButton('Older moments', y, () => { page++; render(); });
            addButton('Back', display.height - cfg.buttonHeight - 15, onClose);
            focus.focusInitial();
        };
        const changed = () => render();
        this.engine.events.on('checkpoint:changed', changed);
        root.once('destroyed', () => this.engine.events.off('checkpoint:changed', changed));
        render();
        if (stepBack) {
            const handle = this.engine.checkpoints.backTarget();
            if (handle) void restore(handle);
        }
        return { container: root };
    }
}

export function checkpointLabel(metadata: RuntimeCheckpointMetadata, position: number): string {
    const text = cleanHistoryPanelText(metadata.text ?? '') || 'Story moment';
    const speaker = cleanHistoryPanelText(metadata.speaker ?? '');
    return `${position}. ${speaker ? `${speaker}: ` : ''}${text}`.slice(0, 100);
}
