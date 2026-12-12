import type { RegisteredCommandHandler } from '../interfaces/ICommandHandler';
import type { FlowContinuation, PreparedSceneRestore } from '../managers/flowContinuation';
import type { CommandProvenance, ExecutionContext, RuntimeEntry, Script } from '../types';
import type { FlowCommandQueue } from './flowCommandQueue';
import type { RestoreGuard } from './jointRestoreGuards';
import type { OwnedContentCatalog, OwnedVersion } from './ownedContent';
import type { OwnedContinuation } from './ownedContinuation';
import type { CheckpointRestoreSource, OwnedFlowState } from './ownedFlowState';
import type { OwnedQueueEntry } from './ownedQueue';
import type { ProvenanceUnit } from './provenancePacket';
import type { ReproducerRender } from './reproducerRender';

export type JointFlowAdapter = {
    adopt: (stage: JointFlowStage) => void;
    capture: () => JointModelGuard;
    captureCheckpointReplay: () => RestoreGuard | undefined;
    checkpoint: (handle: object) => CheckpointRestoreSource;
    handlers: () => readonly (readonly [string, RegisteredCommandHandler])[];
    isSuspended: () => boolean;
    occurrence: () => number;
    reproducerPresentation: () => ReproducerPresentation | undefined;
    scenes: object;
    stage: (scene: JointSceneStage) => JointFlowStage;
};

export type JointFlowStage = {
    admission?: OwnedContinuation;
    continuation: FlowContinuation;
    occurrence: number;
    queue: FlowCommandQueue;
    replay?: { command: RuntimeEntry['command']; kind: 'choice' | 'dialogue'; owned?: OwnedQueueEntry; provenance: CommandProvenance; render?: ReproducerRender };
    state: OwnedFlowState;
};
export type JointModelGuard = { current: RestoreGuard; identity: RestoreGuard };
export type JointSceneAdapter = {
    adopt: (model: JointSceneModel) => void;
    capture: () => JointModelGuard;
    catalog: () => OwnedContentCatalog | undefined;
    finish: (stage: JointSceneStage, flow: JointFlowStage) => JointSceneModel;
    isLoading: () => boolean;
    prepare: (scene: string, index: number, input?: FlowContinuation) => Promise<PreparedSceneRestore>;
    prepareOwned: (admission: OwnedContinuation, validatePath?: (path: string) => void) => Promise<void>;
    stage: (scene: string, input: FlowContinuation) => JointSceneStage;
};

export type JointSceneModel = { index: number; layout?: OwnedVersion; navigation: object; origins: CommandProvenance[]; runtime: RuntimeEntry[]; scene: string };
export type JointSceneStage = {
    catalog?: OwnedContentCatalog;
    continuation: FlowContinuation;
    current: RestoreGuard;
    diagnostics: string[];
    readSource: (unit: ProvenanceUnit) => Script | undefined;
    scene: string;
};

export type ReproducerPresentation = Readonly<{
    command: RuntimeEntry['command'];
    context: ExecutionContext;
    current: RestoreGuard;
    kind: 'choice' | 'dialogue';
}>;

const scenes = new WeakMap<object, JointSceneAdapter>();
const flows = new WeakMap<object, JointFlowAdapter>();

export function captureJointFlowHandlers(flow: object): readonly (readonly [string, RegisteredCommandHandler])[] {
    const adapter = flows.get(flow);
    if (!adapter) throw new Error('This Flow does not support trusted handler snapshots.');
    return adapter.handlers();
}
export function jointRestoreParticipants(scene: object, flow: object): { flow: JointFlowAdapter; scene: JointSceneAdapter } {
    const flowAdapter = flows.get(flow), sceneAdapter = scenes.get(scene);
    if (!sceneAdapter || !flowAdapter || flowAdapter.scenes !== scene) throw new Error('These managers do not support joint model restoration.');
    return { flow: flowAdapter, scene: sceneAdapter };
}

export function registerJointFlow(owner: object, adapter: JointFlowAdapter): void { if (flows.has(owner)) throw new Error('Flow restore participant already exists.'); flows.set(owner, Object.freeze(adapter)); }

// Only built-in constructors register fixed, callback-free adoption participants.
export function registerJointScene(owner: object, adapter: JointSceneAdapter): void { if (scenes.has(owner)) throw new Error('Scene restore participant already exists.'); scenes.set(owner, Object.freeze(adapter)); }
