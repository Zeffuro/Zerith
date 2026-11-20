import type { BaseCommand, ExecutionContext } from '../types';

const settlements = new WeakMap<object, (context?: ExecutionContext) => boolean>();
const executions = new WeakMap<object, { command: BaseCommand; context: ExecutionContext }>();

export function consumeNativeDialogueExecution(handler: object, command: BaseCommand, context?: ExecutionContext): ExecutionContext | undefined {
    const execution = executions.get(handler);
    executions.delete(handler);
    return execution?.command === command && execution.context === context ? context : undefined;
}

export function nativeDialogueSettlement(handler: object | undefined, context?: ExecutionContext): boolean | undefined {
    if (!handler) return;
    return settlements.get(handler)?.(context);
}

export function registerNativeDialogueSettlement(handler: object, settled: (context?: ExecutionContext) => boolean): void {
    if (settlements.has(handler)) throw new Error('Native dialogue settlement is already registered.');
    settlements.set(handler, settled);
}

export function stampNativeDialogueExecution(handler: object, command: BaseCommand, context: ExecutionContext, presentation: boolean): void {
    if (!settlements.has(handler)) return;
    if (presentation) executions.set(handler, { command, context });
    else executions.delete(handler);
}
