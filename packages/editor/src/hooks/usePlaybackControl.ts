import type { Engine, Script } from '@zeffuro/zerith-core';
import type { RefObject } from 'react';

import { captureNativeExecutionRunIdentity } from '@zeffuro/zerith-core';
import { useEffect, useRef } from 'react';

import { debugExecutionEpoch, isDebugExecutionOwned } from '../services/debugExecutionScope';
import { refreshStoppedPreviewLocalization } from '../services/previewLocalization';
import { discardPreviewContinuation, getPreviewSourceGate, isPreviewExecutionCurrent, preparePreviewExecution, resumePreviewHandoff } from '../services/previewSourceGate';
import { findSourceDebugController } from '../services/sourceDebugController';
import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { usePlaytestStore } from '../store/usePlaytestStore';

type WritableReference<T> = { current: T };

export function shouldFocusPreviewPlayback(container: HTMLElement | null): container is HTMLElement {
    const focused = container?.ownerDocument?.activeElement;
    return Boolean(container && !(focused?.matches(':focus-visible') && focused.closest('[data-preview-toolbar]')));
}

export async function startPreviewPlayback(
    engine: Engine,
    script: Script,
    playFromIndex: number | undefined,
    requestId: number,
    getLatestRequestId: () => number,
    explicit = false,
): Promise<void> {
    const identity = captureNativeExecutionRunIdentity(engine.flow);
    let epoch = debugExecutionEpoch(engine);
    const stable = () => requestId === getLatestRequestId() && debugExecutionEpoch(engine) === epoch && identity?.() !== false;
    const token = preparePreviewExecution(engine, 'preview play', explicit);
    if (!token || !stable()) return;
    const owns = () => stable() && isPreviewExecutionCurrent(token) && stable();
    const requestedIndex = typeof playFromIndex === 'number' ? playFromIndex : 0;
    const startIndex = Math.min(Math.max(0, requestedIndex), Math.max(0, script.length - 1));

    const debuggerControl = findSourceDebugController(engine);
    const expectedEpoch = epoch + (debuggerControl?.getSnapshot().active && isDebugExecutionOwned(engine) ? 1 : 0);
    debuggerControl?.cancel();
    epoch = expectedEpoch;
    if (!owns()) return;
    engine.flow.stop(); if (!owns()) return;
    engine.clear(owns); if (!owns()) return;
    if (!refreshStoppedPreviewLocalization(engine, script) || !owns()) return;
    useEngineBridgeStore.getState().setPreviewSourceFile(engine, useProjectStore.getState().activeFile);
    if (!owns()) return;
    const sceneManager = engine.scenes;
    sceneManager.addScene('preview', script, owns);
    if (!owns()) return;
    await sceneManager.jumpToScene('preview', startIndex, owns);

    if (!owns()) return;

    if (!preparePreviewExecution(engine, 'preview loaded') || !owns()) return;
    engine.start();
}

export function usePlaybackControl({
    containerReference,
    engineReference,
    pauseTrigger,
    playbackRequestIdRef,
    playFromIndex,
    playTrigger,
    resumeTrigger,
    scriptRef,
    stepTrigger,
    stopTrigger,
}: {
    containerReference: RefObject<HTMLDivElement | null>;
    engineReference: WritableReference<Engine | undefined>;
    pauseTrigger: number;
    playbackRequestIdRef: WritableReference<number>;
    playFromIndex: number | undefined;
    playTrigger: number;
    resumeTrigger: number;
    scriptRef: WritableReference<Script>;
    stepTrigger: number;
    stopTrigger: number;
}) {
    const handledPlayTrigger = useRef(playTrigger);
    useEffect(() => {
        if (handledPlayTrigger.current === playTrigger) return;
        handledPlayTrigger.current = playTrigger;
        if (usePlaytestStore.getState().request) return;
        if (engineReference.current && playTrigger > 0) {
            const container = containerReference.current;
            const focusPreview = shouldFocusPreviewPlayback(container);
            const requestId = ++playbackRequestIdRef.current;
            void startPreviewPlayback(
                engineReference.current,
                scriptRef.current,
                playFromIndex,
                requestId,
                () => playbackRequestIdRef.current,
                true,
            );
            if (focusPreview) container.focus();
            if (!getPreviewSourceGate().blocked) engineReference.current.setInputEnabled(containerReference.current?.contains(document.activeElement) ?? false);
        }
    }, [containerReference, engineReference, playbackRequestIdRef, playFromIndex, playTrigger, scriptRef]);

    useEffect(() => {
        if (usePlaytestStore.getState().request) return;
        if (engineReference.current && stopTrigger > 0) {
            playbackRequestIdRef.current++;
            discardPreviewContinuation();
            stopPreviewPlayback(engineReference.current, scriptRef.current);
            containerReference.current?.blur();
        }
    }, [containerReference, engineReference, playbackRequestIdRef, scriptRef, stopTrigger]);

    useEffect(() => {
        if (engineReference.current && pauseTrigger > 0) {
            engineReference.current.pause();
        }
    }, [engineReference, pauseTrigger]);

    useEffect(() => {
        const engine = engineReference.current;
        if (engine && resumeTrigger > 0) {
            const container = containerReference.current;
            const focusPreview = shouldFocusPreviewPlayback(container);
            const gate = getPreviewSourceGate();
            if (gate.transferReady || gate.transferring) {
                const focused = container?.ownerDocument.activeElement;
                void resumePreviewHandoff(engine).then(restored => {
                    if (!restored || engineReference.current !== engine || getPreviewSourceGate().blocked || !engine.isStarted) return;
                    if (focusPreview && container.ownerDocument.activeElement === focused) container.focus();
                    engine.setInputEnabled(containerReference.current?.contains(document.activeElement) ?? false);
                });
                return;
            }
            const epoch = debugExecutionEpoch(engine), identity = captureNativeExecutionRunIdentity(engine.flow);
            const token = preparePreviewExecution(engine, 'preview resume', true, 'continue');
            const owns = () => engineReference.current === engine && debugExecutionEpoch(engine) === epoch && identity?.() !== false;
            if (!token || !owns()) return;
            const debuggerControl = findSourceDebugController(engine);
            if (debuggerControl?.pull().active) { if (!debuggerControl.continue()) return; }
            else { engine.resume(() => owns() && isPreviewExecutionCurrent(token) && owns()); if (!owns()) return; }
            if (engineReference.current !== engine || !isPreviewExecutionCurrent(token)) return;
            if (focusPreview) container.focus();
            engine.setInputEnabled(containerReference.current?.contains(document.activeElement) ?? false);
        }
    }, [containerReference, engineReference, resumeTrigger]);

    useEffect(() => {
        const engine = engineReference.current;
        if (engine && stepTrigger > 0) {
            const epoch = debugExecutionEpoch(engine), identity = captureNativeExecutionRunIdentity(engine.flow);
            if (!preparePreviewExecution(engine, 'preview step', true, 'continue') || engineReference.current !== engine
                || debugExecutionEpoch(engine) !== epoch || identity?.() === false) return;
            if (findSourceDebugController(engine)?.pull().active) return;
            engine.step();
        }
    }, [engineReference, stepTrigger]);
}

function stopPreviewPlayback(engine: Engine, script: Script): void {
    const identity = captureNativeExecutionRunIdentity(engine.flow);
    const debuggerControl = findSourceDebugController(engine);
    const epoch = debugExecutionEpoch(engine) + (debuggerControl?.getSnapshot().active && isDebugExecutionOwned(engine) ? 1 : 0);
    debuggerControl?.cancel();
    const owns = () => debugExecutionEpoch(engine) === epoch && identity?.() !== false;
    if (!owns()) return;
    engine.flow.stop(); if (!owns()) return;
    engine.clear(owns); if (!owns()) return;
    engine.scenes.addScene('preview', script, owns);
}
