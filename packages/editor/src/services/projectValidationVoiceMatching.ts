import type { VoiceConvention, VoiceConventionEntry, VoiceSourceUnit } from '@zeffuro/zerith-core/source';

import { buildVoiceConventionIndex } from '@zeffuro/zerith-core/source';

import type { fsReadDirectory } from './fs';

import { getAtPath } from '../utils/scriptPathUtilities';
import { readVoiceMatchingInventory } from './voiceMatchingInventory';

export type ProjectVoiceMatchingReport =
    | { entries: readonly VoiceConventionEntry[]; macroFile?: string; status: 'ready' }
    | { reason: string; status: 'unavailable' };

export async function createProjectVoiceMatchingReport({ config, macroFile, projectPath, readDirectory, sourceError, units }: {
    config: VoiceConvention;
    macroFile?: string;
    projectPath: string;
    readDirectory?: typeof fsReadDirectory;
    sourceError?: string;
    units: readonly VoiceSourceUnit[];
}): Promise<ProjectVoiceMatchingReport> {
    if (sourceError) return { reason: sourceError, status: 'unavailable' };
    const inventory = readDirectory && await readVoiceMatchingInventory(projectPath, config, units, readDirectory);
    if (!inventory) return { reason: 'The configured voice folders could not be checked.', status: 'unavailable' };
    const index = buildVoiceConventionIndex(config, units, inventory);
    if (index.status !== 'ready') return { reason: 'Voice matches could not be checked for the saved dialogue.', status: 'unavailable' };
    const scripts = new Map(units.map(unit => [JSON.stringify([unit.kind, unit.name]), unit.commands]));
    const entries = index.entries.filter(entry => {
        if (entry.status === 'matched' || entry.status === 'absent') return false;
        const command = getAtPath<{ voice?: unknown }>(scripts.get(JSON.stringify([entry.unit.kind, entry.unit.name])), [...entry.path]);
        return command?.voice === undefined;
    });
    return { entries, macroFile, status: 'ready' };
}
