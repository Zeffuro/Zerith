import type { IFlowManager } from '../interfaces/managers';
import type { BaseCommand, CommandHandler, CommandProvenance, ExecutionContext } from '../types';

import { childProvenance, generatedProvenance, loopIterations } from '../runtime/commandProvenance';
import { planForLoop } from '../utils/forLoopPlan';

export interface ForCommand extends BaseCommand {
    body?: BaseCommand[];
    from?: number;
    iterator?: string;
    step?: number;
    to?: number;
    type: 'for';
}

export class ForHandler implements CommandHandler<ForCommand> {
    public autoNext = true;
    public type = 'for' as const;
    private readonly flow: IFlowManager;

    constructor(flow: IFlowManager) {
        this.flow = flow;
    }

    execute = (command: ForCommand, context?: ExecutionContext) => {
        const iterator = command.iterator ?? 'i';
        const body = Array.isArray(command.body) ? command.body : [];
        const { from, iterations, step } = planForLoop(command, body.length);
        const commands: BaseCommand[] = [];
        const provenance: CommandProvenance[] = [];
        let value = from;
        for (let iteration = 0; iteration < iterations; iteration++) {
            commands.push(
                {
                    key: iterator,
                    type: 'set',
                    value,
                },
                ...body,
            );
            if (context) {
                const iterations = loopIterations(context, iteration, value);
                provenance.push(generatedProvenance(context, 'for-iterator', iterations), ...body.map((_command, index) => childProvenance(context, ['body'], index, iterations)));
            }
            value += step;
        }

        if (context) this.flow.injectCommands(commands, { entries: provenance, owner: context });
        else this.flow.injectCommands(commands);
    };
}
