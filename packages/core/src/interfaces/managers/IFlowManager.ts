import type { FlowContinuation } from '../../managers/flowContinuation';
import type { ExecutionEntryHold } from '../../runtime/executionEntryHold';
import type { OwnedVersion } from '../../runtime/ownedContent';
import type { BaseCommand, CommandInjection, CommandInvocation, ExecutionContext } from '../../types';
import type { RegisteredCommandHandler } from '../ICommandHandler';
import type { IBaseManager } from './IBaseManager';

export interface IFlowManager extends IBaseManager {
    acquireSuspension?(): () => void;
    captureContinuationCheckpoint?(): OwnedVersion;
    captureSaveContinuation?(): FlowContinuation;
    completePresentation?(kind: 'choice'): void;
    consumeSkip(): boolean;
    continuationCheckpointStats?(): { checkpoints: number; logicalBytes: number; resources: number };
    readonly currentInteraction?: 'choice' | 'dialogue';
    readonly currentPresentationContext?: ExecutionContext;
    readonly currentPresentationRevealed?: boolean;
    readonly currentPresentationSettled?: boolean;
    destroyHandlers(): void;
    getHandler(type: BaseCommand['type']): RegisteredCommandHandler | undefined;
    holdExecutionEntry?(context: ExecutionContext): ExecutionEntryHold | undefined;
    injectCommands(commands: BaseCommand[], metadata?: CommandInjection): void;
    readonly isBusy?: boolean;
    isContinuationCheckpointCurrent?(handle: OwnedVersion): boolean;
    readonly isPaused: boolean;
    readonly isRestoringPresentation?: boolean;
    readonly isStarted: boolean;
    readonly lastSavePoint: number;
    markPresentationSettled?(context: ExecutionContext): boolean;
    materializeContinuationCheckpoint?(handle: OwnedVersion): FlowContinuation;
    pause(): void;
    playNext(): Promise<void>;
    registerHandler(handler: RegisteredCommandHandler): void;
    registerHandlers(handlers: RegisteredCommandHandler[]): void;
    releaseContinuationCheckpoint?(handle: OwnedVersion): boolean;
    requestAutomaticContinuation?(handler: RegisteredCommandHandler): Promise<void>;
    requestSkip(): void;
    reset(): void;
    resetHandlers(except?: readonly string[], owns?: () => boolean): void;
    restoreSaveContinuation?(continuation: FlowContinuation): void;
    resume(): void;
    runCommand(command: BaseCommand, metadata?: CommandInvocation): Promise<void>;
    start(): void;
    step(): void;
    stop(): void;
    // With destroy:false, only detach the registry entry.
    unregisterHandler(type: BaseCommand['type'], options?: { destroy?: boolean }): Promise<void> | void;
}

