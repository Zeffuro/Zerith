import type { GlobalSearchProjectData } from '../globalSearch';
import type { ReferenceScannerResult } from './types';

import { useProjectStore } from '../../store/storeBootstrap';
import { useReferenceStore } from '../../store/useReferenceStore';
import { isRecord } from '../../utils/typeGuards';
import { currentSceneDocumentErrors } from '../sceneDocuments/authority';
import { flushProjectSceneDocuments } from '../sceneDocuments/compilation';
import { isWriterScenePath } from '../sceneDocuments/reader';
import { collectDataAssetReferences, listProjectAssetFiles } from './assets';
import { scanProjectScriptBranches } from './coordinator';
import { referenceScanOwnership } from './ownership';
import { scanReferenceTree } from './treeScan';

export type ReferenceScannerStateDependencies = {
    collectDataAssetReferences: (projectData: GlobalSearchProjectData, result: ReferenceScannerResult) => Promise<void>;
    listProjectAssetFiles: (projectPath: string) => Promise<string[]>;
    scanReferences: (projectData: GlobalSearchProjectData) => ReferenceScannerResult;
};

export type ReferenceScannerStateSnapshot = {
    assetInventory: string[];
    result: ReferenceScannerResult;
};

const defaultReferenceScannerStateDependencies: ReferenceScannerStateDependencies = {
    collectDataAssetReferences,
    listProjectAssetFiles,
    scanReferences: scanProjectReferences,
};

export async function buildReferenceScannerState(
    projectData: GlobalSearchProjectData,
    dependencies: ReferenceScannerStateDependencies = defaultReferenceScannerStateDependencies,
): Promise<ReferenceScannerStateSnapshot> {
    if (!projectData.projectPath) {
        return {
            assetInventory: [],
            result: createEmptyReferenceScannerResult(),
        };
    }
    const manifest = isRecord(projectData.manifest) ? projectData.manifest : {};
    const sceneSources = isRecord(manifest.scenes) ? manifest.scenes : {};
    const unavailable = Object.entries(sceneSources).filter(([name, source]) => typeof source === 'string' && isWriterScenePath(source) && !Array.isArray(projectData.scenes[name]));
    if (unavailable.length > 0) throw new Error(`Reference scan is incomplete. Fix scene source first: ${unavailable.map(([name]) => name).join(', ')}.`);

    const result = dependencies.scanReferences(projectData);
    await dependencies.collectDataAssetReferences(projectData, result);
    const assetInventory = await dependencies.listProjectAssetFiles(projectData.projectPath);

    return {
        assetInventory,
        result,
    };
}

export async function refreshReferenceScannerState(
    isCurrent: () => boolean = () => true,
    onError?: (error: unknown) => void,
    purpose: 'automatic' | 'manual' = 'manual',
): Promise<ReferenceScannerStateSnapshot> {
    if (!isCurrent()) throw new Error('Reference refresh cancelled.');
    const initial = useProjectStore.getState();
    if (purpose === 'manual') flushProjectSceneDocuments('reference scan');
    const current = useProjectStore.getState();
    if (!isCurrent() || current.projectGeneration !== initial.projectGeneration || current.projectPath !== initial.projectPath) throw new Error('Reference refresh cancelled.');
    const sourceErrors = currentSceneDocumentErrors();
    if (sourceErrors.length > 0) throw new Error(`Reference scan is incomplete. Fix scene source first.\n${sourceErrors.join('\n')}`);
    const project = useProjectStore.getState();
    const ownsRequest = referenceScanOwnership.begin(project, useProjectStore.getState, isCurrent);
    let nextState: ReferenceScannerStateSnapshot;
    try {
        nextState = await buildReferenceScannerState(project);
    } catch (error) {
        if (ownsRequest()) {
            if (!onError) throw error;
            onError(error);
        }
        return { assetInventory: [], result: createEmptyReferenceScannerResult() };
    }
    if (ownsRequest()) useReferenceStore.getState().setSnapshot(nextState);
    return nextState;
}

function createEmptyReferenceScannerResult(): ReferenceScannerResult {
    return {
        assetFiles: {},
        assets: {},
        characters: {},
        items: {},
        variables: {},
    };
}

function scanProjectReferences(projectData: GlobalSearchProjectData): ReferenceScannerResult {
    const result = createEmptyReferenceScannerResult();
    scanProjectScriptBranches(projectData, result, scanReferenceTree);
    return result;
}
