import type { StoryAudioSnapshot } from '../managers/audio/StoryAudioSnapshot';
import type { FlowContinuation } from '../managers/flowContinuation';
import type { PortableRollbackSuffix } from './portableRollbackSuffix';

import { snapshotNarrativePayload } from './narrativeCheckpointPayload';
import { narrativeDataCurrent } from './narrativeRestoreData';

export function rollbackMatchesPrimary(suffix: PortableRollbackSuffix, scene: string, continuation: FlowContinuation | undefined, payload: unknown, audio: StoryAudioSnapshot): boolean {
    try {
        const tail = suffix.frames.at(-1);
        if (!tail || !continuation) return false;
        const source = suffix.sources[tail.source];
        if (!source || source.scene !== scene) return false;
        const provenance = tail.continuation.provenance;
        const restored = { ...tail.continuation, ...(provenance ? { provenance: { ...provenance, units: provenance.units.map(index => suffix.units[index]) } } : {}),
            runtimeScript: source.runtimeScript, sourceFingerprint: source.sourceFingerprint };
        return narrativeDataCurrent(restored, continuation) && narrativeDataCurrent(tail.payload, snapshotNarrativePayload(payload))
            && narrativeDataCurrent(tail.resources.audio, audio);
    } catch { return false; }
}
