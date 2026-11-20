import type { Engine } from '../Engine';
import type { FlowContinuation } from '../managers/flowContinuation';
import type { ReproducerRender } from './reproducerRender';

import { sameContinuationJson } from './continuationContent';
import { isNativeExecutionRunCurrent, startNativeExecutionRun, stopNativeExecutionRun } from './executionRun';
import { jointRestoreParticipants } from './jointRestoreRegistry';
import { armReproducerRender, isReproducerRenderContext } from './reproducerRender';

export async function startReproducerReplay(engine: Engine, continuation: FlowContinuation | undefined, render: ReproducerRender, owns: () => boolean, release: () => void): Promise<void> {
    const { flow } = engine;
    const replay = continuation?.replay;
    const origin = continuation?.provenance?.replay?.origin;
    const native = jointRestoreParticipants(engine.scenes, flow).flow;
    if (!replay || !origin || !owns()) throw new Error('Narrative state was restored. Preview changed before replay could start.');
    const run = startNativeExecutionRun(flow);
    if (!run) throw new Error('Narrative state was restored. The native replay could not start.');
    const current = () => owns() && isNativeExecutionRunCurrent(run, flow);
    const disarm = armReproducerRender(render, current);
    const deadline = performance.now() + 15_000;
    try {
        release();
        while (current()) {
            const shown = native.reproducerPresentation();
            if (shown) {
                const work = { spent: 0 };
                if (isReproducerRenderContext(render, shown.context) && shown.kind === replay.kind && sameContinuationJson(shown.command, replay.command, work)
                    && sameContinuationJson(shown.context.provenance.origin, origin, work) && shown.current() && current()) return;
                throw new Error('Narrative state was restored. Preview entered a different presentation.');
            }
            if (!flow.isBusy || performance.now() >= deadline) break;
            await new Promise<void>(resolve => { setTimeout(resolve, 16); });
        }
        throw new Error('Narrative state was restored. The replay did not reach its saved presentation.');
    } catch (error) {
        stopNativeExecutionRun(run, flow);
        throw error;
    } finally { disarm(); }
}
