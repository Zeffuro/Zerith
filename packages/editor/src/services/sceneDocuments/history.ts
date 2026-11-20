import type { SceneDocumentHistory } from './types';

import { useProjectStore } from '../../store/storeBootstrap';
import { sceneDocumentKey } from './reader';

const histories = new Map<string, SceneDocumentHistory>();
const groups = new Map<string, ReturnType<typeof setTimeout> | undefined>();
let historySession = '';
const maximumHistory = 100;
const maximumHistoryBytes = 16 * 1024 * 1024;
const maximumHistoryFrames = 1000;

export function closeSceneDocumentHistoryGroup(path: string): void {
    const key = sceneDocumentKey(path);
    clearTimeout(groups.get(key));
    groups.delete(key);
}

export function recordSceneDocumentHistory(path: string, previous: string, text: string, mode: 'none' | 'record' | 'redo' | 'undo', grouped = false, composing = false): void {
    const history = sceneDocumentHistoryFor(path);
    const key = sceneDocumentKey(path);
    if (!grouped) closeSceneDocumentHistoryGroup(path);
    if (mode === 'record') {
        if (!grouped || !groups.has(key)) history.past.push(previous);
        history.past = history.past.slice(-maximumHistory);
        history.future = [];
    } else if (mode === 'undo' && history.past.includes(text)) {
        history.future.unshift(previous);
        while (history.past.at(-1) !== text) history.future.unshift(history.past.pop()!);
        history.past.pop();
    } else if (mode === 'redo' && history.future.includes(text)) {
        history.past.push(previous);
        while (history.future[0] !== text) history.past.push(history.future.shift()!);
        history.future.shift();
    }
    if (grouped) {
        clearTimeout(groups.get(key));
        groups.set(key, composing ? undefined : setTimeout(() => groups.delete(key), 750));
    }
    enforceHistoryBudget();
}

export function resetSceneDocumentHistory(path: string): void {
    closeSceneDocumentHistoryGroup(path);
    histories.delete(sceneDocumentKey(path));
}

export function sceneDocumentHistoryFor(path: string): SceneDocumentHistory {
    const project = useProjectStore.getState();
    const session = `${project.projectGeneration}:${project.projectPath}`;
    if (historySession !== session) {
        for (const timer of groups.values()) clearTimeout(timer);
        groups.clear();
        histories.clear();
        historySession = session;
    }
    const key = sceneDocumentKey(path);
    let history = histories.get(key);
    if (!history) { history = { future: [], past: [] }; histories.set(key, history); }
    return history;
}

function enforceHistoryBudget(): void {
    let bytes = 0;
    let frames = 0;
    for (const history of histories.values()) {
        frames += history.past.length + history.future.length;
        for (const text of [...history.past, ...history.future]) bytes += text.length * 2;
    }
    for (const [key, history] of histories) {
        while ((bytes > maximumHistoryBytes || frames > maximumHistoryFrames) && (history.past.length > 0 || history.future.length > 0)) {
            const removed = history.past.length > 0 ? history.past.shift()! : history.future.pop()!;
            bytes -= removed.length * 2;
            frames--;
            closeSceneDocumentHistoryGroup(key);
        }
    }
}
