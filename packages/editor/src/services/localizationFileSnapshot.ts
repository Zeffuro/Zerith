import { GameManifestSchema, LocaleBundleSchema, LocalizationConfigSchema } from '@zeffuro/zerith-core/schemas';

import type { ProjectState } from '../store/project/types';

import { resolveProjectFilePath } from '../store/project/projectPreparation';
import { canonicalPathForComparison } from '../utils/pathComparison';
import { isRecord } from '../utils/typeGuards';
import { ownLocalizationValue } from './localizationRecords';

export function isProjectManifestPath(path: string, projectPath: string | undefined): boolean {
    return projectPath !== undefined && canonicalPathForComparison(resolveProjectFilePath(projectPath, 'game.json')) === canonicalPathForComparison(path);
}

export function validateLocalizationFileSnapshot(path: string, text: string, project: Pick<ProjectState, 'localePaths' | 'locales' | 'projectPath'>): void {
    if (isProjectManifestPath(path, project.projectPath)) {
        const manifest: unknown = JSON.parse(text);
        if (Object.keys(project.locales ?? {}).some(locale => !ownLocalizationValue(project.localePaths, locale))) {
            GameManifestSchema.parse(manifest);
        } else {
            if (!isRecord(manifest)) throw new Error('Manifest must be an object.');
            LocalizationConfigSchema.optional().parse(manifest.localization);
        }
    } else if (Object.values(project.localePaths ?? {}).some(candidate => candidate !== undefined && canonicalPathForComparison(candidate) === canonicalPathForComparison(path))) {
        LocaleBundleSchema.parse(JSON.parse(text) as unknown);
    }
}
