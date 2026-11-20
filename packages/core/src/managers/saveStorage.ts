import type { IStorageProvider } from '../interfaces/providers';
import type { SaveState } from './SaveManager';

export type SaveResult = { historyOmitted: boolean };

export function writeSaveStorage(storage: IStorageProvider, key: string, data: SaveState, validate: () => void): SaveResult {
    const complete = JSON.stringify(data);
    validate();
    try { storage.setItem(key, complete); }
    catch (error) {
        if (!Object.hasOwn(data, 'rollback') || (typeof DOMException === 'undefined' || !(error instanceof DOMException)) || error.name !== 'QuotaExceededError') throw error;
        const primary = { ...data };
        delete primary.rollback;
        const fallback = JSON.stringify(primary);
        validate();
        storage.setItem(key, fallback);
        return { historyOmitted: true };
    }
    return { historyOmitted: false };
}
