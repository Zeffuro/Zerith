import type { IFlowManager } from '../interfaces/managers';
import type { BaseCommand, CommandHandler, ExecutionContext } from '../types';

import { injectChildren } from '../runtime/commandProvenance';

export interface BlockCommand extends BaseCommand {
    commands: BaseCommand[];
    type: 'block';
}

export class BlockHandler implements CommandHandler<BlockCommand> {
    public autoNext = true;
    public type = 'block' as const;
    private readonly flow: IFlowManager;

    constructor(flow: IFlowManager) {
        this.flow = flow;
    }

    execute = (command: BlockCommand, context?: ExecutionContext) => {
        injectChildren(this.flow, command.commands, context, ['commands']);
        return Promise.resolve();
    };
}