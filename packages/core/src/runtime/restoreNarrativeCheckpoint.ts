import type { Engine } from '../Engine';
import type { SaveState } from '../managers/SaveManager';
import type { NarrativeCheckpointPayload } from './narrativeCheckpointPayload';

import { getBuiltinStoryAudioCheckpoint } from '../managers/audio/StoryAudioCheckpoint';
import { savedPresentationAssets } from '../restoreEngineSave';
import { builtinCheckpointSupport } from './builtinCheckpointSupport';
import { captureEngineRestoreOwner, isEngineRestoreRootCurrent } from './engineRestoreOwnership';
import { commitJointModelRestore } from './jointModelRestore';
import { captureJointFlowHandlers, jointRestoreParticipants } from './jointRestoreRegistry';
import { prepareNarrativeCheckpointRestore } from './narrativeModelRestore';
import { capturedNarrativeParticipantsCurrent, captureNarrativeParticipants, captureNarrativePlaythrough } from './narrativeRestoreRegistry';
import { capturePresentationRestorers } from './presentationRestore';
import { parseNarrativeSaveState } from './saveNarrativeState';

export async function restoreNarrativeCheckpoint(engine: Engine, frame: { payload: NarrativeCheckpointPayload; resources?: unknown; source: object }, isCurrent: () => boolean, signal: AbortSignal, adopted: () => void, restart: boolean): Promise<(() => boolean) | undefined> {
    const operation = captureEngineRestoreOwner(engine);
    const owner = () => !signal.aborted && isCurrent() && isEngineRestoreRootCurrent(operation);
    const unsupported = builtinCheckpointSupport(engine.flow);
    if (unsupported) throw new Error(unsupported);
    const managers = { flow: engine.flow, history: engine.history, items: engine.items, scene: engine.scenes, state: engine.stateManager };
    const handlers = captureJointFlowHandlers(managers.flow);
    const presentation = capturePresentationRestorers(handlers.map(([, handler]) => handler));
    const bgm = handlers.find(([type]) => type === 'bgm')?.[1], sfx = handlers.find(([type]) => type === 'sfx')?.[1];
    const adapter = bgm && sfx && getBuiltinStoryAudioCheckpoint(engine.audio, { bgm, sfx });
    if (!adapter || !frame.resources || typeof frame.resources !== 'object') throw new Error('Checkpoint audio state is unavailable.');
    const audio = Object.getOwnPropertyDescriptor(frame.resources, 'audio')?.value as unknown;
    const narrative = parseNarrativeSaveState({ audio, items: frame.payload.items, version: 1 });
    const release = managers.flow.acquireSuspension?.();
    let released = false;
    const releaseOnce = () => { if (!released) { released = true; release?.(); } };
    signal.addEventListener('abort', releaseOnce, { once: true });
    if (signal.aborted) releaseOnce();
    let capsule: Awaited<ReturnType<typeof adapter.prepare>> | undefined;
    try {
        const models = jointRestoreParticipants(managers.scene, managers.flow);
        const before = restart ? undefined : { flow: models.flow.capture(), narrative: captureNarrativeParticipants(managers), scene: models.scene.capture() };
        capsule = await adapter.prepare(audio, { assets: engine.assets, owns: owner, signal });
        if (before && (!owner() || !before.flow.current() || !before.scene.current() || !capturedNarrativeParticipantsCurrent(before.narrative))) {
            throw new Error('The checkpoint baseline changed during audio preparation.');
        }
        const prepared = await prepareNarrativeCheckpointRestore(managers, frame.source, frame.payload, engine, capsule);
        const assets = savedPresentationAssets(frame.payload.system);
        if (assets.length > 0) await engine.assets.preloadSceneAssets(assets, { strict: true });
        if (!owner()) throw new Error('Checkpoint restoration was cancelled.');
        const receipt = commitJointModelRestore(managers.scene, managers.flow, prepared);
        adopted();
        const flow = models.flow.capture(), scene = models.scene.capture();
        const playthrough = restart ? undefined : captureNarrativePlaythrough(managers);
        const current = () => owner() && flow.current() && scene.current() && flow.identity() && scene.identity() && (!playthrough || playthrough());
        if (!current()) throw new Error('Checkpoint restoration was cancelled.');
        try {
            engine.resetPresentationForRestore(['bgm', 'sfx'], current);
            const result = await capsule.apply(current);
            if (result !== 'applied') throw new Error(`Audio restoration ${result}.`);
            await presentation.restore(frame.payload.system, current);
        } catch (error) {
            if (!current()) throw new Error('Checkpoint restoration was cancelled.', { cause: error });
            throw new Error('Checkpoint presentation could not be restored. Narrative state was restored.', { cause: error });
        }
        if (!current()) throw new Error('Checkpoint restoration was cancelled.');
        const restoredNarrative = restart ? undefined : captureNarrativeParticipants(managers);
        for (const diagnostic of receipt.diagnostics) engine.logger.warn(diagnostic);
        if (!current()) throw new Error('Checkpoint restoration was cancelled.');
        const notification: SaveState = { index: engine.currentIndex, meta: { savedAt: 0, sceneName: engine.currentSceneName, slot: 0 }, narrative, saveSchemaVersion: 3,
            sceneName: engine.currentSceneName, state: frame.payload.state, system: frame.payload.system };
        if (!capsule.notify(notification, () => presentation.notify(notification, () => engine.events.emit('state:loaded', notification)))) throw new Error('Checkpoint notification ownership expired.');
        if (restoredNarrative) {
            const restored = () => !signal.aborted && isEngineRestoreRootCurrent(operation) && scene.current() && !!playthrough?.()
                && capturedNarrativeParticipantsCurrent(restoredNarrative);
            if (!current() || !restored()) throw new Error('The restored checkpoint was superseded.');
            releaseOnce();
            // The flow guard includes the restore suspension we just released.
            const releasedFlow = models.flow.capture();
            return () => restored() && releasedFlow.current();
        }
        const shouldStart = engine.isStarted && current();
        releaseOnce();
        if (shouldStart && owner() && scene.current()) engine.start();
    } finally { signal.removeEventListener('abort', releaseOnce); releaseOnce(); capsule?.dispose(); }
}
