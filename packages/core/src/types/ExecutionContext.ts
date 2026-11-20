import type { BaseCommand } from './Commands';

export type AuthoredAddress = { readonly path: readonly (number | string)[]; readonly unit: { readonly kind: 'macro' | 'scene'; readonly name: string } };
export type CommandInjection = { readonly entries: readonly CommandProvenance[]; readonly owner: ExecutionContext };
export type CommandInvocation = { readonly owner?: ExecutionContext; readonly provenance: CommandProvenance; readonly signal?: AbortSignal };
export type CommandProvenance = { readonly frames: readonly ExecutionFrame[]; readonly iterations: readonly ExecutionIteration[]; readonly origin: ExecutionOrigin };
export type ExecutionContext = { readonly commandType?: string; readonly executionScene: string; readonly generation: number; readonly occurrence: number; readonly provenance: CommandProvenance };
export type ExecutionFrame = { readonly callsite?: AuthoredAddress; readonly id: number; readonly macro: string };
export type ExecutionIteration = { readonly frame?: number; readonly index: number; readonly owner?: AuthoredAddress; readonly value?: number };
export type ExecutionOrigin = { readonly address: AuthoredAddress; readonly kind: 'authored' }
    | { readonly kind: 'generated'; readonly owner?: AuthoredAddress; readonly reason: string }
    | { readonly kind: 'unknown'; readonly reason: string };
export type QueuedCommand = { command: BaseCommand; provenance: CommandProvenance };
