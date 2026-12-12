import type { Engine } from './Engine';
import type { FlowContinuation } from './managers/flowContinuation';
import type { SaveState } from './managers/SaveManager';
import type { PortableRollbackSuffix } from './runtime/portableRollbackSuffix';
import type { RenderedChoice, ReproducerRender } from './runtime/reproducerRender';
import type { BaseCommand, SystemState } from './types';

import { getBuiltinStoryAudioCheckpoint, type StoryAudioPrepared } from './managers/audio/StoryAudioCheckpoint';
import { isCursor } from './managers/flowContinuation';
import { withoutMalformedHistoryVoices } from './managers/historyVoice';
import { builtinCheckpointSupport } from './runtime/builtinCheckpointSupport';
import { hasDiscardedRollbackHistory, markDiscardedRollbackHistory } from './runtime/discardedRollbackHistory';
import { captureEngineRestoreOwner, isEngineRestoreRootCurrent } from './runtime/engineRestoreOwnership';
import { stageHistoricalCheckpointSources } from './runtime/historicalCheckpointSources';
import { attachJointHistoricalCheckpointSources, commitJointModelRestore, prepareJointModelRestore } from './runtime/jointModelRestore';
import { captureJointFlowHandlers, jointRestoreParticipants } from './runtime/jointRestoreRegistry';
import { prepareEngineRollbackSuffix, releaseRollbackSources } from './runtime/NarrativeCheckpointController';
import { prepareNarrativeSaveRestore } from './runtime/narrativeModelRestore';
import { capturedNarrativeParticipantsCurrent, captureNarrativeParticipants, captureNarrativePlaythrough } from './runtime/narrativeRestoreRegistry';
import { parsePortableRollbackSuffix } from './runtime/portableRollbackSuffix';
import { prepareBackgroundSaveMigration } from './runtime/prepareBackgroundSaveMigration';
import { capturePresentationRestorers } from './runtime/presentationRestore';
import { captureReproducerImageAssets } from './runtime/reproducerAssets';
import { startReproducerReplay } from './runtime/reproducerReplay';
import { assertReproducerAssetPath } from './runtime/reproducerValidation';
import { rollbackMatchesPrimary } from './runtime/rollbackPrimaryBinding';
import { parseNarrativeSaveState } from './runtime/saveNarrativeState';
import { cloneBoundedJsonData } from './utils/boundedJsonData';

const primaryLimits = { bytes: 32 * 1024 * 1024, nodes: 500_000, omitUndefined: true };

type PreviewReplay = { ownsReplay: () => boolean; renderedChoice?: RenderedChoice; requiredHistory?: ReturnType<typeof parsePortableRollbackSuffix> };

export async function restoreEngineSave(engine: Engine, input: SaveState, isCurrent: () => boolean, cleanupPresentation: (owns: () => boolean, except: readonly string[]) => void, signal: AbortSignal = new AbortController().signal, reproducer?: PreviewReplay): Promise<void> {
    const operation = captureEngineRestoreOwner(engine);
    const owner = () => !signal.aborted && isCurrent() && isEngineRestoreRootCurrent(operation);
    if (!owner()) throw new Error('This save load was cancelled by a newer operation.');
    let { continuation, hasRollback, rollback, save } = snapshotPrimarySave(input);
    if (save.saveSchemaVersion !== undefined && ![0, 1, 2, 3].includes(save.saveSchemaVersion)) throw new Error('The save version is unsupported.');
    if (!isCursor(save.index) || typeof save.sceneName !== 'string' || !engine.scenes.hasScene(save.sceneName)) throw new Error('The save scene or cursor is invalid.');
    if (!save.system || typeof save.system !== 'object' || Array.isArray(save.system)) throw new Error('The saved system state is invalid.');
    if (continuation !== undefined && save.saveSchemaVersion !== 2 && save.saveSchemaVersion !== 3) throw new Error('The save continuation is invalid.');
    const release = engine.flow.acquireSuspension?.();
    let released = false;
    const releaseOnce = () => { if (!released) { released = true; release?.(); } };
    signal.addEventListener('abort', releaseOnce, { once: true });
    if (signal.aborted) releaseOnce();
    let capsule: StoryAudioPrepared | undefined;
    try {
        const history = reproducer?.requiredHistory;
        const restoreKind = history ? 'preview handoff' : 'migrated save';
        let requiredHistoryFrames = history?.suffix.frames.length;
        if (!reproducer && Object.hasOwn(engine.manifest, 'backgroundAssetMove')) {
            const candidate = { ...save, continuation, ...(rollback !== undefined && { rollback: rollback as PortableRollbackSuffix }) };
            if (hasRollback && rollback === undefined) markDiscardedRollbackHistory(candidate);
            const pending = prepareBackgroundSaveMigration(engine, candidate, owner, signal);
            if (pending) {
                save = await pending;
                continuation = save.continuation;
                rollback = save.rollback;
                hasRollback = rollback !== undefined;
                requiredHistoryFrames = save.rollback?.frames.length ?? 0;
            }
        }
        const narrative = save.saveSchemaVersion === 3 && save.narrative !== undefined ? parseNarrativeSaveState(save.narrative) : undefined;
        const managers = { flow: engine.flow, history: engine.history, items: engine.items, scene: engine.scenes, state: engine.stateManager };
        const handlers = captureJointFlowHandlers(managers.flow);
        const presentation = capturePresentationRestorers(handlers.map(([, handler]) => handler));
        if (narrative) { const unsupported = builtinCheckpointSupport(managers.flow); if (unsupported) throw new Error(unsupported); }
        const assets = engine.assets;
        const participants = jointRestoreParticipants(managers.scene, managers.flow);
        const baseline = reproducer ? { flow: participants.flow.capture(), narrative: captureNarrativeParticipants(managers), scene: participants.scene.capture() } : undefined;
        const images = reproducer ? captureReproducerImageAssets(engine, save.system, narrative?.items ?? []) : undefined;
        const imagesCurrent = () => images?.current() !== false;
        const precommit = () => owner() && imagesCurrent() && (!baseline || (baseline.flow.current() && baseline.scene.current() && capturedNarrativeParticipantsCurrent(baseline.narrative)));
        let adopted = false;
        const audioOwner = () => adopted ? owner() : precommit();
        const requirePrecommit = () => { if (!precommit()) throw new Error('This save load was cancelled by a newer operation.'); };
        const render: ReproducerRender | undefined = reproducer && (reproducer.renderedChoice
            ? { kind: 'choice', ...reproducer.renderedChoice } : { kind: 'dialogue' });
        const primary = render ? await prepareJointModelRestore(managers.scene, managers.flow, save.sceneName, save.index, continuation, { current: precommit, render }) : undefined;
        if (reproducer) requirePrecommit();
        const payload = { history: save.system.history ?? [], ...(narrative ? { items: narrative.items } : {}), state: save.state, system: save.system, version: 1 };
        if (narrative) {
            const bgm = handlers.find(([type]) => type === 'bgm')?.[1], sfx = handlers.find(([type]) => type === 'sfx')?.[1];
            const adapter = bgm && sfx && getBuiltinStoryAudioCheckpoint(engine.audio, { bgm, sfx });
            if (!adapter) throw new Error('Saved story audio requires native audio handlers.');
            capsule = await adapter.prepare(narrative.audio, { assets, owns: audioOwner, signal });
            if (reproducer) requirePrecommit();
            if (narrative.audio.bgm) payload.system.bgm = narrative.audio.bgm.source.kind === 'url' ? narrative.audio.bgm.source.url : narrative.audio.bgm.source.source;
            else delete payload.system.bgm;
        }
        const prepared = await prepareNarrativeSaveRestore(managers, save.sceneName, save.index, continuation, payload, engine, capsule, primary);
        const presentationAssets = savedPresentationAssets(payload.system);
        const validatePath = reproducer ? (path: string) => { requirePrecommit(); assertReproducerAssetPath(path); } : undefined;
        if (images) {
            for (const assetUrl of images.paths) presentationAssets.push({ assetUrl, type: 'background' });
            requirePrecommit();
        }
        if (presentationAssets.length > 0) await assets.preloadSceneAssets(presentationAssets, { strict: true, ...(validatePath && { validatePath }) });
        requirePrecommit();
        let importHistory: ReturnType<typeof prepareEngineRollbackSuffix> | undefined;
        let suffixWarning = hasRollback ? 'Optional checkpoint history was discarded because it is invalid or unavailable.' : undefined;
        const suffix = history ?? (narrative ? parsePortableRollbackSuffix(rollback) : undefined);
        if (suffix && narrative && rollbackMatchesPrimary(suffix.suffix, save.sceneName, continuation, payload, narrative.audio)) {
            try {
                importHistory = prepareEngineRollbackSuffix(engine, suffix.suffix);
                attachJointHistoricalCheckpointSources(prepared, stageHistoricalCheckpointSources(managers.scene, managers.flow, suffix.historical, !!history));
            } catch { importHistory = undefined; }
        }
        if (requiredHistoryFrames && !importHistory) throw new Error(`The ${restoreKind} rollback history could not be restored exactly.`);
        const requiredHistory = requiredHistoryFrames === undefined ? undefined : { frames: requiredHistoryFrames, historyCurrent: importHistory?.current, restoreKind };
        const receipt = commitJointModelRestore(managers.scene, managers.flow, prepared, requiredHistory);
        adopted = true;
        if (importHistory && receipt.historicalSources.length === suffix?.suffix.frames.length) {
            try { importHistory.install(receipt.historicalSources); suffixWarning = undefined; }
            catch (error) {
                releaseRollbackSources(managers.flow, receipt.historicalSources);
                if (requiredHistoryFrames) throw new Error(`The ${restoreKind} rollback history could not be installed.`, { cause: error });
            }
        } else if (receipt.historicalSources.length > 0) releaseRollbackSources(managers.flow, receipt.historicalSources);
        const currentFlow = participants.flow.capture(), currentScene = participants.scene.capture();
        const playthroughCurrent = reproducer ? captureNarrativePlaythrough(managers) : () => true;
        const current = () => owner() && imagesCurrent() && currentFlow.current() && currentScene.current() && currentFlow.identity() && currentScene.identity() && playthroughCurrent();
        const system = cloneBoundedJsonData(engine.stateManager.system, primaryLimits) as unknown as SystemState;
        if (!current()) throw new Error('The restored presentation was cancelled by a newer operation.');
        cleanupPresentation(reproducer ? current : owner, capsule ? ['bgm', 'sfx'] : []);
        if (!current()) throw new Error('The restored presentation was cancelled by a newer operation.');
        try {
            if (capsule && await capsule.apply(current) !== 'applied') throw new Error('Saved audio could not be restored.');
            await presentation.restore(system, current);
        }
        catch (error) {
            if (!current()) throw new Error('The restored presentation was cancelled by a newer operation.', { cause: error });
            throw new Error('Saved presentation could not be restored. Narrative state was restored.', { cause: error });
        }
        for (const diagnostic of receipt.diagnostics) engine.logger.warn(diagnostic);
        if (suffixWarning) engine.logger.warn(suffixWarning);
        if (!current()) throw new Error('The restored presentation was cancelled by a newer operation.');
        const notification: SaveState = { ...save, state: cloneBoundedJsonData(engine.state, primaryLimits) as unknown as SaveState['state'],
            system: cloneBoundedJsonData(engine.stateManager.system, primaryLimits) as unknown as SystemState };
        const notify = () => presentation.notify(notification, () => engine.events.emit('state:loaded', notification));
        if (capsule) { if (!capsule.notify(notification, notify)) throw new Error('Saved presentation notification ownership expired.'); }
        else notify();
        if (reproducer && !current()) throw new Error('Narrative state was restored. Preview changed before replay could start.');
        engine.events.emit('checkpoint:changed');
        const restart = engine.isStarted && current();
        if (reproducer && render) {
            if (!restart) {
                throw new Error('Narrative state was restored. Preview changed before replay could start.');
            }
            const ownsReplay = () => !signal.aborted && reproducer.ownsReplay() && isEngineRestoreRootCurrent(operation) && imagesCurrent() && playthroughCurrent();
            await startReproducerReplay(engine, continuation, render, ownsReplay, releaseOnce);
        } else {
            releaseOnce();
            if (restart && currentScene.current() && owner()) engine.start();
        }
    } finally { signal.removeEventListener('abort', releaseOnce); releaseOnce(); capsule?.dispose(); }
}

export function savedPresentationAssets(system: SystemState): BaseCommand[] {
    const commands: BaseCommand[] = [];
    if (system.background) commands.push({ assetUrl: system.background, type: 'background' });
    if (system.bgm) commands.push({ action: 'play', assetUrl: system.bgm, type: 'bgm' });
    for (const [id, sprite] of Object.entries(system.sprites ?? {})) {
        if (sprite.assetUrl || sprite.pose) commands.push({ action: 'show', ...(sprite.assetUrl ? { assetUrl: sprite.assetUrl } : {}), id,
            ...(sprite.pose ? { pose: sprite.pose } : {}), type: 'sprite' });
        if (sprite.animation) commands.push({ action: 'animate', animation: sprite.animation, id, type: 'sprite' });
    }
    return commands;
}

function snapshotPrimarySave(input: SaveState): { continuation: FlowContinuation | undefined; hasRollback: boolean; rollback: unknown; save: SaveState } {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('The save must be an object.');
    const primary = {};
    let continuation: FlowContinuation | undefined;
    let rollback: unknown;
    let hasRollback = hasDiscardedRollbackHistory(input);
    for (const key of Reflect.ownKeys(input)) {
        const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
        if (key === 'rollback') {
            hasRollback = true;
            if (Object.hasOwn(descriptor, 'value') && descriptor.enumerable) rollback = descriptor.value;
        } else if (key === 'continuation') {
            if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) throw new TypeError('The save continuation must be an own data property.');
            continuation = descriptor.value as FlowContinuation | undefined;
        } else {
            if (key === 'system' && Object.hasOwn(descriptor, 'value')) descriptor.value = withoutMalformedHistoryVoices(descriptor.value);
            Object.defineProperty(primary, key, descriptor);
        }
    }
    return { continuation, hasRollback, rollback, save: cloneBoundedJsonData(primary, primaryLimits) as unknown as SaveState };
}
