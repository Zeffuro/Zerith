import type { Engine } from '@zeffuro/zerith-core';

import type { NarrativeTraceEntry } from './narrativeDebugSession';

import { cloneNarrativeData } from './narrativeDebugModel';

export function captureNarrativeDebugPacket(engine: Engine, owns: () => boolean, trace: readonly NarrativeTraceEntry[], readiness?: () => boolean): string {
    const flow = engine.flow;
    const context = flow.currentPresentationContext;
    const interaction = flow.currentInteraction;
    // A shown choice stays busy while awaiting input; its observing session owns readiness.
    const ready = () => interaction === 'dialogue' ? flow.isBusy === false && (readiness?.() ?? true)
        : interaction === 'choice' && readiness?.() === true;
    const check = () => {
        if (!owns() || engine.flow !== flow || !context || flow.currentPresentationContext !== context || flow.currentInteraction !== interaction) throw new Error('Preview changed or has no established presentation.');
        if (!ready()) throw new Error('Wait for established dialogue or an observed choice before copying a snapshot.');
        if (!owns() || engine.flow !== flow || flow.currentPresentationContext !== context || flow.currentInteraction !== interaction) throw new Error('Preview changed while checking presentation readiness.');
    };
    check();
    const release = flow.acquireSuspension?.();
    if (!release) throw new Error('This runtime cannot suspend safely for a diagnostic snapshot.');
    let text: string;
    try {
        check();
        const continuation = flow.captureSaveContinuation?.();
        if (!continuation) throw new Error('Validated game continuation is unavailable.');
        const report = cloneNarrativeData({ audio: { ...engine.audio.getVolumes(), currentBgmUrl: engine.audio.currentBgmUrl }, context, continuation,
            history: engine.history.serialize(), index: engine.currentIndex, items: engine.items.getAll(), persistent: engine.stateManager.persistentState,
            scene: engine.currentSceneName, state: engine.stateManager.state, system: engine.stateManager.system, trace, type: 'zerith.debugSnapshot', version: 1 }, 250_000, true);
        text = JSON.stringify(report);
        if (text.length * 2 > 8 * 1024 * 1024) throw new Error('Diagnostic snapshot exceeds 8 MiB.');
        check();
    } finally { release(); }
    check();
    return text;
}
