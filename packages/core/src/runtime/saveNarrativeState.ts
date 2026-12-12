import type { Engine } from '../Engine';
import type { StoryAudioSnapshot } from '../managers/audio/StoryAudioSnapshot';
import type { EvidenceItem } from '../managers/EvidenceManager';

import { getBuiltinStoryAudioCheckpoint } from '../managers/audio/StoryAudioCheckpoint';
import { parseStoryAudioSnapshot } from '../managers/audio/StoryAudioSnapshot';
import { FlowManager } from '../managers/FlowManager';
import { cloneBoundedJsonData } from '../utils/boundedJsonData';
import { builtinCheckpointSupport } from './builtinCheckpointSupport';
import { captureJointFlowHandlers, jointRestoreParticipants } from './jointRestoreRegistry';
import { exportEngineRollbackSuffix } from './NarrativeCheckpointController';
import { snapshotNarrativePayload } from './narrativeCheckpointPayload';
import { narrativeDataCurrent, PRIMARY_NARRATIVE_LIMITS } from './narrativeRestoreData';
import { captureNarrativeSnapshot } from './narrativeRestoreRegistry';
import { nativeCheckpointBindings } from './nativeCheckpointBindings';

export type NarrativeSaveState = { audio: StoryAudioSnapshot; items: EvidenceItem[]; version: 1 };
const consumers = new WeakSet<object>();
const sources = new WeakMap<object, Engine>();
const captureContinuation = Object.getOwnPropertyDescriptor(FlowManager.prototype, 'captureSaveContinuation')!.value as FlowManager['captureSaveContinuation'];

export function captureSaveNarrative(owner: object) {
    const engine = sources.get(owner);
    if (!engine) return;
    const primary = captureSavePrimary(engine);
    const { current } = primary;
    let rollback;
    try { rollback = exportSaveRollback(engine, primary, current); }
    catch { if (!current()) throw new Error('Narrative save ownership changed while exporting checkpoints.'); }
    if (!current()) throw new Error('Narrative save ownership changed during capture.');
    return { ...primary, rollback };
}

export function captureSavePrimary(engine: Engine, beforeContinuation?: (current: () => boolean) => void) {
    const unsupported = builtinCheckpointSupport(engine.flow);
    if (unsupported) throw new Error(unsupported);
    if (!nativeCheckpointBindings(engine, false)) throw new Error('Native save manager bindings are unavailable.');
    const model = jointRestoreParticipants(engine.scenes, engine.flow);
    const flow = model.flow.capture(), scene = model.scene.capture();
    const snapshot = captureNarrativeSnapshot({ flow: engine.flow, history: engine.history, items: engine.items, scene: engine.scenes, state: engine.stateManager }, engine, true);
    const handlers = captureJointFlowHandlers(engine.flow);
    const bgm = handlers.find(([type]) => type === 'bgm')?.[1], sfx = handlers.find(([type]) => type === 'sfx')?.[1];
    const adapter = bgm && sfx && getBuiltinStoryAudioCheckpoint(engine.audio, { bgm, sfx });
    const audio = adapter?.capture();
    if (!audio) throw new Error('Wait for owned story audio to settle before saving.');
    const index = engine.lastSavePoint, sceneName = engine.currentSceneName;
    const current = () => nativeCheckpointBindings(engine, false) && flow.current() && scene.current() && flow.identity() && scene.identity() && snapshot.current()
        && narrativeDataCurrent(audio, adapter?.capture()) && flow.identity() && scene.identity();
    beforeContinuation?.(current);
    const continuation = captureContinuation.call(engine.flow);
    if (!current()) throw new Error('Narrative save ownership changed during capture.');
    if (audio.bgm) snapshot.payload.system.bgm = audio.bgm.source.kind === 'url' ? audio.bgm.source.url : audio.bgm.source.source;
    else delete snapshot.payload.system.bgm;
    return { continuation, current, index, narrative: { audio, items: snapshot.payload.items, version: 1 } satisfies NarrativeSaveState, payload: snapshot.payload, sceneName };
}

export function exportSaveRollback(engine: Engine, primary: ReturnType<typeof captureSavePrimary>, owns: () => boolean, requireComplete = false) {
    const { continuation, narrative, payload, sceneName } = primary;
    if (!continuation) return;
    const dialogue = engine.flow.currentPresentationContext?.commandType === 'choice' ? { speaker: '', text: 'Choice' } : payload.system.dialogue;
    return exportEngineRollbackSuffix(engine, { continuation, metadata: { scene: sceneName.slice(0, 512),
        ...(dialogue ? { speaker: dialogue.speaker.slice(0, 512), text: dialogue.text.slice(0, 512) } : {}) }, payload, resources: { audio: narrative.audio }, scene: sceneName }, owns, requireComplete);
}

export function isSaveNarrativeSource(owner: object, engine: Engine): boolean { return sources.get(owner) === engine; }

export function parseNarrativeSaveState(input: unknown): NarrativeSaveState {
    const data = cloneBoundedJsonData(input, PRIMARY_NARRATIVE_LIMITS);
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 3 || !['audio', 'items', 'version'].every(key => Object.hasOwn(data, key)) || data.version !== 1) throw new TypeError('Saved narrative state is invalid.');
    const payload = snapshotNarrativePayload({ history: [], items: data.items, state: {}, system: { items: [], sprites: {}, weather: {} }, version: 1 }, PRIMARY_NARRATIVE_LIMITS);
    return { audio: parseStoryAudioSnapshot(data.audio), items: payload.items, version: 1 };
}

export function registerSaveNarrativeConsumer(owner: object): void { consumers.add(owner); }

export function registerSaveNarrativeSource(owner: object, engine: Engine): void {
    if (!consumers.has(owner)) return;
    if (sources.has(owner)) throw new Error('A save manager cannot be shared between Engines.');
    sources.set(owner, engine);
}
