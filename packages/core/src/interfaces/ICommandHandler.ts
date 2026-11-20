import type { BaseCommand, CommandType } from '../types/Commands';
import type { ExecutionContext } from '../types/ExecutionContext';

export type CommandHandlerConstructor =
    new (...arguments_: unknown[]) => RegisteredCommandHandler;

export type CommandHandlerProvider =
    | CommandHandlerConstructor
    | RegisteredCommandHandler;

export type CommandHandlerRegistry = Map<CommandType, RegisteredCommandHandler>;

export interface ICommandHandler<
    T extends BaseCommand = BaseCommand,
> {
    autoNext?: boolean;
    destroy?(): Promise<void> | void;
    execute(command: T, context?: ExecutionContext): Promise<void> | void;
    onAdvance?(): void;
    reset?(): void;
    type: T['type'];
}

export type RegisteredCommandHandler = ICommandHandler<BaseCommand>;




