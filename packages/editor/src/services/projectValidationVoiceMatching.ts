import type { VoiceConvention, VoiceConventionEntry, VoiceSourceUnit } from '@zeffuro/zerith-core/source';

import { inspectVoiceMatching } from '@zeffuro/zerith-core/utils/ReleaseReadiness';

import type { fsReadDirectory } from './fs';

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
    const entries = inspectVoiceMatching(config, units, inventory);
    if (!entries) return { reason: 'Voice matches could not be checked for the saved dialogue.', status: 'unavailable' };
    return { entries, macroFile, status: 'ready' };
}
