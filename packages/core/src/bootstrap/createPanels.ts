import type { Engine } from '../Engine';
import type { DialogueHandler } from '../handlers/DialogueHandler';
import type { IAssetManager, IEvidenceManager, IHistoryManager, INotificationManager, IOverlayManager, ISaveManager } from '../interfaces/managers';
import type { MenuPanel } from '../types';

import { loadTextureAsset } from '../runtime/textureAssets';
import { CheckpointPanel } from '../ui/CheckpointPanel';
import { HistoryPanel } from '../ui/HistoryPanel';
import { ItemBrowserPanel } from '../ui/ItemBrowserPanel';
import { SaveLoadPanel } from '../ui/SaveLoadPanel';
import { SettingsPanel } from '../ui/SettingsPanel';
import { Logger } from '../utils/Logger';

export interface CreatePanelsOptions {
    assets: IAssetManager;
    dialogueHandler: DialogueHandler;
    engine: Engine;
    evidence: IEvidenceManager;
    history: IHistoryManager;
    notifications: INotificationManager;
    overlay: IOverlayManager;
    saveManager: ISaveManager;
}

export function createPanels(options: CreatePanelsOptions): MenuPanel[] {
    const {
        assets,
        dialogueHandler,
        engine,
        evidence,
        history,
        notifications,
        overlay,
        saveManager,
    } = options;

    overlay.configurePlaybackPause?.(() => {
        const releaseFlow = engine.flow.acquireSuspension?.();
        const releaseVoice = engine.acquireVoicePause();
        return () => { releaseFlow?.(); releaseVoice(); };
    });
    const checkpoints = new CheckpointPanel(engine, overlay, notifications);
    const stepBack: MenuPanel = {
        build: deps => checkpoints.build(deps, true), id: 'step-back',
        label: 'Step back',
    };
    return [
        stepBack,
        new HistoryPanel(history, { openCheckpoints: () => overlay.showPanel(checkpoints),
            playVoice: entry => { void engine.playHistoryVoice(entry); }, stopVoice: () => engine.stopHistoryVoice() }),
        checkpoints,
        new ItemBrowserPanel(evidence, (url) => loadTextureAsset(assets, url), new Logger('[ItemDetailView]')),
        new SettingsPanel(engine.audio, dialogueHandler, size => engine.setPresentationAccessibility({ textSize: size })),
        new SaveLoadPanel('save', saveManager, notifications, (saveState) => engine.applySaveState(saveState), () => overlay.close()),
        new SaveLoadPanel('load', saveManager, notifications, (saveState) => engine.applySaveState(saveState), () => overlay.close()),
    ];
}

