import type { FlowContinuation } from '../managers/flowContinuation';
import type { CommandProvenance, Script } from '../types';
import type { JointFlowStage, JointSceneModel, JointSceneStage } from './jointRestoreRegistry';
import type { OwnedContinuation } from './ownedContinuation';
import type { ProvenanceUnit } from './provenancePacket';

import { canonicalContinuationJson, parseFlowContinuation, sourceFingerprint } from '../managers/flowContinuation';
import { SchemaRegistry } from '../schemas';
import { authoredProvenance, unknownProvenance } from './commandProvenance';
import { FlowCommandQueue } from './flowCommandQueue';
import { restoreDataCurrent, restoreDataSnapshot } from './jointRestoreGuards';
import { freezeOwned, OwnedContentCatalog } from './ownedContent';
import { admitOwnedContinuation, ownedContinuationRecord } from './ownedContinuation';
import { OwnedFlowState } from './ownedFlowState';
import { ownedLayoutFromAdmission } from './ownedSceneLayout';
import { remapProvenanceFrames } from './provenanceFrames';
import { runtimeProvenance } from './provenancePacket';
import { validateProvenancePacket } from './provenanceValidation';

const captureOwnedSources = Reflect.get(OwnedContentCatalog.prototype, 'captureRestoreSources');

export function finishJointScene(scene: JointSceneStage, flow: JointFlowStage): JointSceneModel {
    const owned = flow.admission && ownedContinuationRecord(flow.admission);
    const runtime = owned ? owned.layout : flow.continuation.runtimeScript;
    const packet = flow.continuation.provenance;
    // Share the canonical origins so the owned layout guard can use identity.
    const origins: CommandProvenance[] = owned && (packet ? packet.runtime.every(entry => entry === 'original') : runtime.every(entry => entry.kind === 'original'))
        ? owned.layoutEntries.map(entry => entry.provenance)
        : (packet ? runtimeProvenance(packet, flow.continuation, scene.scene)
            : runtime.map(entry => entry.kind === 'original' ? authoredProvenance('scene', scene.scene, [entry.originalIndex]) : unknownProvenance('continuation-restore')));
    return { index: flow.continuation.nextIndex, navigation: Object.freeze({}), ...(flow.admission ? { layout: ownedLayoutFromAdmission(flow.admission) } : {}),
        origins: freezeOwned(origins), runtime: freezeOwned(runtime), scene: scene.scene };
}

export function stageJointFlow(scene: JointSceneStage, occurrence: number): JointFlowStage {
    const revision = SchemaRegistry.revision;
    const report = (reason: string) => { scene.diagnostics.push(reason); };
    const parsed = parseFlowContinuation(scene.continuation, report);
    if (!parsed) throw new Error('Joint Flow continuation failed fresh validation.');
    let packet = validateProvenancePacket(parsed, scene.scene, scene.readSource, report);
    let maximum = occurrence;
    if (packet) { const remapped = remapProvenanceFrames(packet, occurrence); packet = remapped.packet; maximum = remapped.maximum; }
    const continuation = { ...parsed }; delete continuation.provenance;
    if (packet) continuation.provenance = packet;
    const frozen = restoreDataSnapshot(continuation);
    const admission = scene.catalog ? admitOwnedContinuation(scene.catalog, scene.scene, frozen, report) : undefined;
    const owned = admission && ownedContinuationRecord(admission);
    const queue = new FlowCommandQueue();
    if (owned) queue.adopt(owned.queue);
    else queue.replace(frozen.injectedCommands.map((command, index) => ({ command, provenance: packet?.injected[index] ?? unknownProvenance('continuation-restore') })));
    const replay = owned?.replay && owned.replayEntry ? { ...owned.replay, owned: owned.replayEntry, provenance: owned.replayEntry.provenance }
        : (frozen.replay ? { ...frozen.replay, provenance: packet?.replay ?? unknownProvenance('continuation-restore') } : undefined);
    if (revision !== SchemaRegistry.revision) throw new Error('Schemas changed during joint Flow validation.');
    return { ...(admission ? { admission } : {}), continuation: frozen, occurrence: maximum, queue, state: new OwnedFlowState(), ...(replay ? { replay } : {}) };
}

export function stageJointOwned(admission: OwnedContinuation, state: OwnedFlowState): { flow: JointFlowStage; model: JointSceneModel } {
    const record = ownedContinuationRecord(admission);
    const queue = new FlowCommandQueue(); queue.adopt(record.queue);
    const replay = record.replay && record.replayEntry ? { ...record.replay, owned: record.replayEntry, provenance: record.replayEntry.provenance } : undefined;
    const continuation: FlowContinuation = { injectedCommands: [], nextIndex: record.cursor, runtimeScript: record.layout, sourceFingerprint: '$native-checkpoint' };
    return {
        flow: { admission, continuation, occurrence: record.occurrence, queue, ...(replay ? { replay } : {}), state },
        model: { index: record.cursor, layout: ownedLayoutFromAdmission(admission), navigation: Object.freeze({}),
            origins: Object.freeze(record.layoutEntries.map(entry => entry.provenance)) as unknown as CommandProvenance[], runtime: record.layout, scene: record.scene },
    };
}

export function stageJointScene(scene: string, input: FlowContinuation, source: () => Script, templates: () => [string, Script][], read: (unit: ProvenanceUnit) => Script | undefined, catalog?: OwnedContentCatalog): JointSceneStage {
    const revision = SchemaRegistry.revision;
    const owned = catalog && captureOwnedSources.call(catalog, scene);
    const sourceCopy = restoreDataSnapshot(owned?.root ?? source()), templateCopy = restoreDataSnapshot(owned?.templates ?? templates());
    const extras = new Map<string, { script: Script; unit: ProvenanceUnit }>();
    const readSource = (unit: ProvenanceUnit): Script | undefined => {
        if (unit.kind === 'scene' && unit.name === scene) return sourceCopy;
        if (unit.kind === 'macro') return templateCopy.find(([name]) => name === unit.name)?.[1];
        const key = JSON.stringify([unit.kind, unit.name]);
        const existing = extras.get(key);
        if (existing) return existing.script;
        const script = owned ? owned.read(unit) : read(unit);
        if (!script) return;
        const copy = restoreDataSnapshot(script); extras.set(key, { script: copy, unit: { ...unit } }); return copy;
    };
    const diagnostics: string[] = [], report = (reason: string) => { diagnostics.push(reason); };
    const parsed = parseFlowContinuation(input, report);
    if (!parsed) throw new Error('Joint scene continuation failed fresh validation.');
    const originals = parsed.runtimeScript.filter(entry => entry.kind === 'original');
    if (parsed.sourceFingerprint !== sourceFingerprint(sourceCopy, templateCopy) || originals.length !== sourceCopy.length
        || originals.some((entry, index) => entry.originalIndex !== index || canonicalContinuationJson(entry.command) !== canonicalContinuationJson(sourceCopy[index]))) throw new Error('Joint restore authored content changed.');
    const packet = validateProvenancePacket(parsed, scene, readSource, report);
    const continuation = { ...parsed }; delete continuation.provenance;
    if (packet) continuation.provenance = packet;
    const current = () => revision === SchemaRegistry.revision && (owned ? owned.current()
        : restoreDataCurrent(sourceCopy, source()) && restoreDataCurrent(templateCopy, templates())
            && [...extras.values()].every(entry => restoreDataCurrent(entry.script, read(entry.unit))));
    return { ...(catalog ? { catalog } : {}), continuation: restoreDataSnapshot(continuation), current, diagnostics, readSource, scene };
}
