import type { FlowContinuation, PreparedSceneRestore, SceneContinuation } from '../../managers/flowContinuation';
import type { OwnedContentCatalog, OwnedVersion } from '../../runtime/ownedContent';
import type { OwnedContinuation } from '../../runtime/ownedContinuation';
import type { OwnedQueueEntry } from '../../runtime/ownedQueue';
import type { ProvenanceUnit } from '../../runtime/provenancePacket';
import type { BaseCommand, CommandProvenance, SceneMap, Script } from '../../types';
import type { IBaseManager } from './IBaseManager';

export interface ISceneManager extends IBaseManager {
    addScene(name: string, script: Script, owns?: () => boolean): void;
    adoptOwnedContinuation?(admission: OwnedContinuation): void;
    cancelSceneLoad?(): void;
    captureOwnedScene?(): OwnedVersion;
    captureSceneContinuation?(): SceneContinuation;
    captureSceneProvenance?(): readonly CommandProvenance[];
    commitSaveRestore?(prepared: PreparedSceneRestore): void;
    currentIndex: number;
    currentSceneName: string;
    getCommandAt(index: number): BaseCommand | undefined;
    getCommandProvenance?(index: number): CommandProvenance | undefined;
    getLastOriginalIndex(runtimeIndex: number): number;
    getOriginalIndex(runtimeIndex: number): number;
    getOwnedContent?(): OwnedContentCatalog | undefined;
    getOwnedEntry?(index: number): OwnedQueueEntry | undefined;
    getOwnedNavigation?(): object;
    getTemplate(name: string): Script | undefined;
    hasScene(name: string): boolean;
    injectCommands(commands: BaseCommand[], provenance?: readonly CommandProvenance[]): void;
    isPreparedRestoreCurrent?(prepared: PreparedSceneRestore): boolean;
    isSceneContinuationCurrent?(sceneName: string, continuation: SceneContinuation): boolean;
    jumpToScene(sceneName: string, startIndex?: number, owns?: () => boolean): Promise<void>;
    loadOwnedContent?(scenes: SceneMap, templates?: Record<string, Script>, owns?: () => boolean): void;
    loadScenes(scenes: SceneMap, owns?: () => boolean): void;
    prepareSaveRestore?(sceneName: string, index: number, continuation?: FlowContinuation): Promise<PreparedSceneRestore>;
    readAuthoredUnit?(unit: ProvenanceUnit): Script | undefined;
    registerTemplate(name: string, script: Script): void;
    restoreSceneProvenance?(provenance?: readonly CommandProvenance[]): void;
    readonly script: Script;
    readonly scriptLength: number;
}

