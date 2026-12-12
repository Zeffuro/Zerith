import type { FlowContinuation } from '../managers/flowContinuation';
import type { JointModelGuard } from './jointRestoreRegistry';
import type { CheckpointRestoreSource } from './ownedFlowState';
import type { ReproducerRender } from './reproducerRender';

import { parseFlowContinuation } from '../managers/flowContinuation';
import { sameContinuationJson } from './continuationContent';
import { claimHistoricalCheckpointSources, prepareHistoricalCheckpointSources } from './historicalCheckpointSources';
import { restoreDataSnapshot } from './jointRestoreGuards';
import { jointRestoreParticipants } from './jointRestoreRegistry';
import { stageJointOwned } from './jointRestoreStaging';
import { adoptNarrativeParticipants, narrativeParticipantDiagnostics, narrativeParticipantsAudioCurrent, narrativeParticipantsCurrent, narrativeParticipantsMatch, narrativeParticipantsOwnerCurrent, narrativeParticipantsRetire } from './narrativeRestoreRegistry';
import { ownedContinuationRecord } from './ownedContinuation';
import { assertReproducerAssetPath, assertReproducerContinuation } from './reproducerValidation';

export type JointModelRestoreReceipt = { readonly diagnostics: readonly string[]; readonly historicalSources: readonly object[]; };
export type PreparedJointModelRestore = Readonly<object>;
type Plan = { currentFlow: JointModelGuard; currentScene: JointModelGuard; diagnostics: readonly string[]; flow: object; historical?: object; input?: FlowContinuation; narrative?: object; occurrence?: number; reproducer?: ReproducerRestore; scene: object; source?: CheckpointRestoreSource; target: string };
type ReproducerRestore = { current: () => boolean; render: ReproducerRender };
const plans = new WeakMap<PreparedJointModelRestore, Plan>();

export function attachJointHistoricalCheckpointSources(token: PreparedJointModelRestore, sources: object): void {
    const plan = plans.get(token);
    if (!plan || plan.source || plan.historical) throw new Error('Historical sources require an unused ordinary primary restore plan.');
    claimHistoricalCheckpointSources(sources, plan.scene, plan.flow);
    plan.historical = sources;
}

export function attachJointNarrativeRestore(token: PreparedJointModelRestore, participants: object): void {
    const plan = plans.get(token);
    if (!plan || plan.narrative || !narrativeParticipantsMatch(participants, plan.scene, plan.flow) || !narrativeParticipantsCurrent(participants) || !narrativeParticipantsOwnerCurrent(participants) || !narrativeParticipantsAudioCurrent(participants)) throw new Error('Narrative restore participants changed or are foreign.');
    plan.narrative = participants;
}

export function commitJointModelRestore(scene: object, flow: object, token: PreparedJointModelRestore, requiredHistory?: { frames: number; historyCurrent?: () => boolean; restoreKind: string }): JointModelRestoreReceipt {
    const plan = plans.get(token);
    if (!plan || plan.scene !== scene || plan.flow !== flow) throw new Error('Joint restore plan is foreign, retired or already used.');
    plans.delete(token);
    const adapters = jointRestoreParticipants(scene, flow);
    if (!plan.currentScene.current() || !plan.currentFlow.current()) throw new Error('Joint restore models changed before validation.');
    const historical = plan.historical ? prepareHistoricalCheckpointSources(plan.historical) : undefined;
    let flowStage: import('./jointRestoreRegistry').JointFlowStage, model: import('./jointRestoreRegistry').JointSceneModel;
    let stagedCurrent: () => boolean;
    let stageDiagnostics: readonly string[];
    if (plan.source) {
        if (!plan.source.current() || !plan.source.native.current()) throw new Error('Checkpoint source retired during validation.');
        const owned = plan.source.native.admit(plan.occurrence ?? 0);
        const staged = stageJointOwned(owned, plan.source.fork());
        model = staged.model; flowStage = staged.flow;
        stagedCurrent = () => plan.source!.current() && plan.source!.native.current(); stageDiagnostics = [];
    } else {
        const sceneStage = adapters.scene.stage(plan.target, plan.input!);
        flowStage = adapters.flow.stage(sceneStage);
        if (plan.reproducer) {
            verifyReproducerStage(sceneStage, flowStage);
            if (flowStage.replay!.kind !== plan.reproducer.render.kind) throw new Error('The preview snapshot presentation kind changed.');
            flowStage.replay!.render = plan.reproducer.render;
        }
        model = adapters.scene.finish(sceneStage, flowStage);
        stagedCurrent = sceneStage.current; stageDiagnostics = sceneStage.diagnostics;
    }
    const retained = historical?.current() ? historical : undefined;
    if (requiredHistory && (!flowStage.admission || stageDiagnostics.length > 0
        || (retained?.handles.length ?? 0) !== requiredHistory.frames)) throw new Error(`The ${requiredHistory.restoreKind} or its rollback history could not be restored exactly.`);
    if (retained) flowStage.state = retained.state;
    const receipt = Object.freeze({ diagnostics: Object.freeze([...plan.diagnostics, ...stageDiagnostics, ...(plan.narrative ? narrativeParticipantDiagnostics(plan.narrative) : [])]), historicalSources: retained?.handles ?? Object.freeze([]) });
    if (plan.reproducer && !plan.reproducer.current()) throw new Error('The preview snapshot owner changed during final validation.');
    if (!plan.currentScene.current() || !plan.currentFlow.current() || (plan.narrative && !narrativeParticipantsCurrent(plan.narrative)) || !stagedCurrent() || (plan.narrative && !narrativeParticipantsAudioCurrent(plan.narrative)) || !plan.currentScene.identity() || !plan.currentFlow.identity() || (plan.source && !plan.source.current()) || (plan.narrative && !narrativeParticipantsCurrent(plan.narrative, true))) throw new Error('Joint restore ownership changed during validation.');
    if (plan.narrative && !narrativeParticipantsOwnerCurrent(plan.narrative)) throw new Error('Engine restore ownership changed during validation.');
    if (requiredHistory?.historyCurrent?.() === false) throw new Error(`Rollback history changed while preparing the ${requiredHistory.restoreKind}.`);
    // No user code, schemas, handlers, assets or notifications below this boundary.
    if (plan.narrative) narrativeParticipantsRetire(plan.narrative);
    adapters.scene.adopt(model);
    adapters.flow.adopt(flowStage);
    if (plan.narrative) adoptNarrativeParticipants(plan.narrative);
    return receipt;
}

export async function prepareJointCheckpointRestore(scene: object, flow: object, handle: object): Promise<PreparedJointModelRestore> {
    const adapters = jointRestoreParticipants(scene, flow);
    const currentFlow = adapters.flow.capture(), currentScene = adapters.scene.capture();
    const source = adapters.flow.checkpoint(handle);
    if (!currentFlow.current() || !currentScene.current() || !source.current()) throw new Error('Checkpoint restore owner changed during materialization.');
    const occurrence = adapters.flow.occurrence();
    const admitted = source.native.admit(occurrence);
    await adapters.scene.prepareOwned(admitted);
    if (!currentFlow.current() || !currentScene.current() || !source.current() || !source.native.current()) throw new Error('Checkpoint restore owner changed during preparation.');
    const token = Object.freeze({});
    plans.set(token, { currentFlow, currentScene, diagnostics: Object.freeze([]), flow, occurrence, scene, source, target: source.scene });
    return token;
}

export async function prepareJointModelRestore(scene: object, flow: object, target: string, index: number, input?: FlowContinuation, reproducer?: ReproducerRestore): Promise<PreparedJointModelRestore> {
    const adapters = jointRestoreParticipants(scene, flow);
    const currentFlow = adapters.flow.capture(), currentScene = adapters.scene.capture();
    const diagnostics: string[] = [];
    const parsed = input === undefined ? undefined : parseFlowContinuation(input, reason => diagnostics.push(reason));
    if (input !== undefined && !parsed) throw new Error('Joint restore continuation is invalid.');
    const detached = parsed && restoreDataSnapshot(parsed);
    if (!currentScene.current() || !currentFlow.current()) throw new Error('Models changed while preparing joint restoration.');
    let continuation: FlowContinuation;
    if (reproducer) {
        if (!detached || diagnostics.length > 0) throw new Error('The preview snapshot continuation is incomplete.');
        const sceneStage = adapters.scene.stage(target, detached);
        const flowStage = adapters.flow.stage(sceneStage);
        const admission = verifyReproducerStage(sceneStage, flowStage);
        if (!reproducer.current() || !sceneStage.current() || !currentScene.current() || !currentFlow.current()) throw new Error('The preview snapshot owner changed during staged validation.');
        await adapters.scene.prepareOwned(admission, path => {
            if (!reproducer.current()) throw new Error('The preview snapshot owner changed during asset preparation.');
            assertReproducerAssetPath(path);
        });
        if (!reproducer.current() || !sceneStage.current()) throw new Error('The preview snapshot changed while preloading authored assets.');
        continuation = detached;
    } else {
        const preloaded = await adapters.scene.prepare(target, index, detached);
        continuation = detached ?? { injectedCommands: [], nextIndex: preloaded.index, runtimeScript: preloaded.runtimeScript, sourceFingerprint: preloaded.sourceFingerprint };
    }
    if (!currentScene.current() || !currentFlow.current()) throw new Error('Models changed while preloading joint restoration.');
    const token = Object.freeze({});
    plans.set(token, { currentFlow, currentScene, diagnostics: Object.freeze(diagnostics), flow, input: restoreDataSnapshot(continuation), reproducer, scene, target });
    return token;
}

function verifyReproducerStage(scene: import('./jointRestoreRegistry').JointSceneStage, flow: import('./jointRestoreRegistry').JointFlowStage) {
    if (!flow.admission || !flow.replay?.owned || scene.diagnostics.length > 0) throw new Error('The preview snapshot requires an exact native continuation.');
    assertReproducerContinuation(flow.continuation, scene.scene, scene.readSource);
    const { injectedCommands, provenance, replay, runtimeScript } = flow.continuation;
    const native = ownedContinuationRecord(flow.admission);
    const queue = native.queue.entries();
    const work = { spent: 0 };
    if (!sameContinuationJson(runtimeScript, native.layout, work) || !sameContinuationJson(replay, native.replay, work)
        || !sameContinuationJson(injectedCommands, queue.map(entry => entry.command), work)
        || !sameContinuationJson(provenance?.replay, native.replayOrigin, work)
        || !sameContinuationJson(provenance?.runtime, native.origins, work)
        || !sameContinuationJson(provenance?.injected, queue.map(entry => entry.provenance), work)) {
        throw new Error('The preview snapshot differs from the admitted native continuation.');
    }
    return flow.admission;
}
