import type { IEventBus, IFlowManager } from '../../interfaces/managers';
import type { DialoguePresentationCue, ExecutionContext } from '../../types';

import { runGeneratedCommand } from '../../runtime/commandProvenance';
import { waitForAbortableDelay } from '../../utils/AsyncHelpers';

interface Options {
    context?: ExecutionContext;
    current: () => boolean;
    events: IEventBus;
    flow: IFlowManager;
    signal: AbortSignal;
}

export function startDialogueCues(cues: readonly DialoguePresentationCue[], options: Options) {
    const { context, current, events, flow, signal } = options;
    const controller = new AbortController();
    const cueSignal = AbortSignal.any([signal, controller.signal]);
    let done = false;
    let skipped = false;
    const skip = () => {
        skipped = true;
        controller.abort();
    };
    events.on('flow:skip_requested', skip);
    const finished = play().finally(() => {
        done = true;
    });
    return {
        dispose: () => {
            events.off('flow:skip_requested', skip);
            if (!done) controller.abort();
        },
        finished,
        isSkipping: () => skipped,
        signal: cueSignal,
        skip,
    };

    async function play() {
        const started = performance.now();
        for (const { at, effect } of cues.toSorted((a, b) => a.at - b.at)) {
            if (cueSignal.aborted || !current()) return;
            await waitForAbortableDelay(started + at - performance.now(), cueSignal);
            if (cueSignal.aborted || !current()) return;
            const command = effect.type === 'flash' || effect.type === 'shake' ? { ...effect, wait: true } : effect;
            await runGeneratedCommand(flow, command, context, 'dialogue-cue', cueSignal);
        }
    }
}
