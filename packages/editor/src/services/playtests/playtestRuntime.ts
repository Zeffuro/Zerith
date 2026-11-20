import type { Engine, SceneMap } from '@zeffuro/zerith-core';

import { captureNativeExecutionRunIdentity, SceneManager } from '@zeffuro/zerith-core';

import type { PlaytestScenario } from './playtestModel';

import { debugExecutionEpoch } from '../debugExecutionScope';
import { refreshStoppedPreviewLocalization } from '../previewLocalization';

export async function startPlaytest(engine: Engine, scenario: PlaytestScenario, scenes: SceneMap, isCurrent: () => boolean): Promise<void> {
    const epoch = debugExecutionEpoch(engine), identity = captureNativeExecutionRunIdentity(engine.flow);
    const stable = () => debugExecutionEpoch(engine) === epoch && identity?.() !== false;
    const owns = () => stable() && isCurrent() && stable();
    if (!owns()) return;
    engine.flow.stop(); if (!owns()) return;
    engine.clear(owns); if (!owns()) return;
    if (!refreshStoppedPreviewLocalization(engine) || !owns()) return;
    const manager = engine.scenes;
    const catalog = engine.manifest?.voiceMatching && manager instanceof SceneManager ? manager.getOwnedContent() : undefined;
    if (catalog && manager instanceof SceneManager) manager.loadOwnedContent(scenes, Object.fromEntries(catalog.entries('macro')), owns);
    else manager.loadScenes(scenes, owns);
    if (!owns()) return;
    engine.stateManager.replaceState(scenario.state);
    for (const id of scenario.inventory) {
        if (!owns()) return;
        if (!engine.items.add(id)) throw new Error(`Could not add inventory item ${id}.`);
    }
    if (!owns()) return;
    await engine.scenes.jumpToScene(scenario.scene, scenario.index, owns);
    if (!owns()) return;
    engine.setInputEnabled(true);
    if (owns()) engine.start();
}

