import type { Engine, ExecutionContext } from '@zeffuro/zerith-core';

import type { NarrativeSourceBinding } from './narrativeSourceBacking';

import { diffNarrativeVariables, type NarrativeCommand, type NarrativeVariableChange, narrativeVariableSignature, readNarrativeCommand } from './narrativeDebugModel';

export type NarrativeDebugSnapshot = {
    changes: NarrativeVariableChange[];
    command?: NarrativeCommand;
    issue?: string;
    trace: readonly NarrativeTraceEntry[];
};
export type NarrativeTraceEntry = {
    commandType?: string;
    executionScene: string;
    generation: number;
    lineId?: string;
    macros: string[];
    occurrence: number;
    origin: ExecutionContext['provenance']['origin'];
    selectedAt: number;
};

export function createNarrativeDebugSession(engine: Engine, owns: () => boolean, sourceFileForExecution?: (execution: ExecutionContext) => NarrativeSourceBinding | string | undefined) {
    let disposed = false;
    let choiceReady: ExecutionContext | undefined;
    let command: NarrativeCommand | undefined;
    let changes: NarrativeVariableChange[] = [];
    let previous: Map<string, string> | undefined;
    let issue: string | undefined;
    let trace: { bytes: number; entry: NarrativeTraceEntry }[] = [];
    let traceBytes = 0;
    let snapshot: NarrativeDebugSnapshot = { changes, trace: [] };
    let signature = '';
    let selectionSequence = 0;
    let selecting = 0;
    const released = new WeakSet<NarrativeSourceBinding>();
    const isCurrent = (request?: number) => {
        if (disposed || (request !== undefined && request !== selectionSequence)) return false;
        let valid: boolean;
        try { valid = owns(); } catch { return false; }
        return valid && !disposed && (request === undefined || request === selectionSequence);
    };
    const release = (binding: NarrativeSourceBinding | string | undefined) => {
        if (!binding || typeof binding === 'string' || binding === command?.sourceBinding || released.has(binding)) return;
        released.add(binding);
        try { binding.dispose(); } catch { /* Optional observer cleanup must not interrupt dispatch. */ }
    };
    const select = (execution: ExecutionContext) => {
        const request = ++selectionSequence;
        let sourceFile: NarrativeSourceBinding | string | undefined;
        selecting++;
        try {
            if (!isCurrent(request)) return;
            const previousCommand = command;
            command = undefined;
            choiceReady = undefined;
            release(previousCommand?.sourceBinding);
            if (!isCurrent(request)) return;
            let selected: NarrativeCommand;
            try {
                sourceFile = sourceFileForExecution?.(execution);
                if (!isCurrent(request)) return;
                if (typeof sourceFile === 'object' && released.has(sourceFile)) throw new Error('Source binding has already retired.');
                selected = readNarrativeCommand(execution, unit => {
                    if (!isCurrent(request)) return;
                    const scenes = engine.scenes;
                    const read = scenes.readAuthoredUnit?.bind(scenes);
                    if (!isCurrent(request)) return;
                    const script = read?.(unit);
                    return isCurrent(request) ? script : undefined;
                }, sourceFile);
            } catch (error) {
                release(sourceFile);
                sourceFile = undefined;
                if (!isCurrent(request)) return;
                let sourceIssue = 'Runtime source is unavailable.';
                try { if (error instanceof Error) sourceIssue = error.message; } catch { sourceIssue = 'Runtime source is unavailable.'; }
                selected = { execution, sourceIssue };
            }
            if (!isCurrent(request)) return;
            const entry: NarrativeTraceEntry = { commandType: execution.commandType, executionScene: execution.executionScene,
                generation: execution.generation, lineId: selected.lineId, macros: execution.provenance.frames.map(frame => frame.macro),
                occurrence: execution.occurrence, origin: execution.provenance.origin, selectedAt: Date.now() };
            const bytes = JSON.stringify(entry).length * 2;
            if (!isCurrent(request)) return;
            command = selected;
            signature = '';
            sourceFile = undefined;
            if (bytes <= 512 * 1024) { trace.push({ bytes, entry }); traceBytes += bytes; }
            while (trace.length > 120 || traceBytes > 512 * 1024) traceBytes -= trace.shift()!.bytes;
        } finally {
            release(sourceFile);
            selecting--;
        }
    };
    const pull = () => {
        if (!isCurrent()) return;
        const presentation = engine.flow.currentPresentationContext;
        if (presentation && !command && selecting === 0) select(presentation);
        try {
            const current = narrativeVariableSignature(engine.stateManager.state);
            if (previous) {
                const nextChanges = diffNarrativeVariables(previous, current);
                if (nextChanges.length > 0) changes = nextChanges;
            }
            previous = current;
            issue = command?.sourceIssue;
        } catch (error) { issue = error instanceof Error ? error.message : 'Runtime variables are unavailable.'; }
        const nextSignature = JSON.stringify([command?.execution, changes, issue, trace.map(item => [item.entry.generation, item.entry.occurrence])]);
        if (nextSignature !== signature) {
            signature = nextSignature;
            snapshot = { changes, command, issue, trace: trace.map(item => item.entry) };
        }
        return snapshot;
    };
    const onChoiceShown = () => {
        if (!isCurrent()) return;
        const context = engine.flow.currentPresentationContext;
        if (context && engine.flow.currentInteraction === 'choice' && command?.execution === context) choiceReady = context;
    };
    engine.events.on('flow:execution', select);
    engine.events.on('choice:shown', onChoiceShown);
    return {
        canCopyPresentation: () => {
            if (!isCurrent()) return false;
            const context = engine.flow.currentPresentationContext;
            if (!context) return false;
            return engine.flow.currentInteraction === 'dialogue' ? engine.flow.isBusy === false
                : engine.flow.currentInteraction === 'choice' && choiceReady === context;
        },
        clearTrace: () => { if (isCurrent()) { trace = []; traceBytes = 0; signature = ''; } },
        dispose: () => {
            if (disposed) return;
            disposed = true;
            selectionSequence++;
            const previousCommand = command;
            command = undefined;
            choiceReady = undefined;
            try { engine.events.off('flow:execution', select); }
            finally { try { engine.events.off('choice:shown', onChoiceShown); } finally { release(previousCommand?.sourceBinding); } }
        },
        pull,
    };
}
