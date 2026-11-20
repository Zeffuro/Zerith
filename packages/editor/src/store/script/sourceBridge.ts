import type { SceneMutation } from '../../services/sceneDocuments/mutations';

type SourceBridge = {
    historyAvailable: (direction: 'redo' | 'undo') => boolean | undefined;
    mutate: (mutation: SceneMutation) => boolean;
    travelHistory: (direction: 'redo' | 'undo') => boolean;
};

let bridge: SourceBridge | undefined;

export function commitSceneMutation(mutation: SceneMutation): boolean {
    return bridge?.mutate(mutation) ?? false;
}

export function registerScriptSourceBridge(next: SourceBridge): void {
    bridge = next;
}

export function sceneDocumentHistoryAvailable(direction: 'redo' | 'undo'): boolean | undefined {
    return bridge?.historyAvailable(direction);
}

export function travelSceneDocumentHistory(direction: 'redo' | 'undo'): boolean {
    return bridge?.travelHistory(direction) ?? false;
}
