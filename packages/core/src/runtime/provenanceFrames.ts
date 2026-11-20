import type { CommandProvenance } from '../types';
import type { ProvenancePacket } from './provenancePacket';

import { deepClone } from '../utils/deepClone';

export function remapProvenanceFrames(packet: ProvenancePacket, offset: number): { maximum: number; packet: ProvenancePacket } {
    const result = deepClone(packet);
    const entries = [...result.runtime.filter(entry => entry !== 'original'), ...result.injected, ...(result.replay ? [result.replay] : [])];
    const ids = [...new Set(entries.flatMap(entry => entry.frames.map(frame => frame.id)))].toSorted((left, right) => left - right);
    let maximum = offset;
    const replacements = new Map(ids.map(id => {
        if (!Number.isSafeInteger(++maximum)) throw new Error('Runtime provenance occurrence space is exhausted.');
        return [id, maximum];
    }));
    const remap = (entry: CommandProvenance): CommandProvenance => ({ ...entry,
        frames: entry.frames.map(frame => ({ ...frame, id: replacements.get(frame.id)! })),
        iterations: entry.iterations.map(iteration => ({ ...iteration, ...(iteration.frame === undefined ? {} : { frame: replacements.get(iteration.frame)! }) })) });
    result.runtime = result.runtime.map(entry => entry === 'original' ? entry : remap(entry));
    result.injected = result.injected.map(entry => remap(entry));
    if (result.replay) result.replay = remap(result.replay);
    result.occurrence = maximum;
    return { maximum, packet: result };
}
