import type { IFlowManager } from '../interfaces/managers';
import type { BaseCommand, CommandHandler, ExecutionContext } from '../types';

import { runGeneratedCommand } from '../runtime/commandProvenance';
import { presentationExecutionSignal } from '../runtime/presentationExecution';

export interface SceneChangeCommand extends BaseCommand {
    altText?: string;
    assetUrl: string;
    duration?: number;
    type: 'scene_change';
}

export class SceneChangeHandler implements CommandHandler<SceneChangeCommand> {
    public autoNext = true;
    public type = 'scene_change' as const;
    private readonly flow: IFlowManager;

    constructor(flow: IFlowManager) {
        this.flow = flow;
    }

    execute = async (command: SceneChangeCommand, context?: ExecutionContext) => {
        const fadeTime = (command.duration || 1000) / 2;
        const signal = presentationExecutionSignal(context);

        await runGeneratedCommand(this.flow, {
            action: 'fade_out',
            duration: fadeTime,
            type: 'transition'
        }, context, 'scene-change-fade-out', signal);

        await runGeneratedCommand(this.flow, {
            ...(command.altText === undefined ? {} : { altText: command.altText }),
            assetUrl: command.assetUrl,
            type: 'background'
        }, context, 'scene-change-background', signal);

        await runGeneratedCommand(this.flow, {
            action: 'fade_in',
            duration: fadeTime,
            type: 'transition'
        }, context, 'scene-change-fade-in', signal);
    };
}
