import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { fsWriteTextFile } from './fs';

type SaveCallbacks = { onAcknowledged?: () => void; onSaved?: () => void; onWriteStart?: () => void };

export async function saveWorkbenchTextFile(path: string, content: string, isCurrent?: () => boolean, { onAcknowledged, onSaved, onWriteStart }: SaveCallbacks = {}): Promise<void> {
    const checkCurrent = () => {
        if (isCurrent && !isCurrent()) throw new Error('Project changed while saving. The current project was kept.');
    };
    checkCurrent();
    const tab = useWorkbenchStore.getState().tabs.find((entry) => entry.path === path);
    const previousText = tab?.textContent;
    const options = tab?.savedTextContent === undefined ? undefined : { expectedContent: tab.savedTextContent };
    if (onWriteStart) await fsWriteTextFile(path, content, options, isCurrent, onWriteStart);
    else if (isCurrent) await fsWriteTextFile(path, content, options, isCurrent);
    else await fsWriteTextFile(path, content, options);
    checkCurrent();
    onSaved?.();
    if (tab) {
        const current = useWorkbenchStore.getState().tabs.find((entry) => entry.id === tab.id && entry.path === path);
        if (!current || current.savedTextContent !== tab.savedTextContent) throw new Error('File saved, but its editor changed while saving. Review the current edit.');
        useWorkbenchStore.getState().setTabSavedContent(tab.id, content);
        onAcknowledged?.();
        if (current.textContent !== previousText) throw new Error('Earlier revision saved. Newer edits remain unsaved.');
    }
}
