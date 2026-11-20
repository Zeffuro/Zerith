import type { HistoryReadState } from './historyReadState';
import type { HistoryVoice } from './historyVoice';

import { normalizeHistoryReadState } from './historyReadState';
import { normalizeHistoryVoice } from './historyVoice';

export type { HistoryReadState } from './historyReadState';
export type { HistoryVoice } from './historyVoice';
import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { narrativeDataCurrent, snapshotNarrativeData } from '../runtime/narrativeRestoreData';
import { registerNarrativeHistory } from '../runtime/narrativeRestoreRegistry';

export interface HistoryEntry {
    readState?: HistoryReadState;
    speaker: string;
    text: string;
    timestamp: number;
    voice?: HistoryVoice;
}



export class HistoryManager {
    public get length(): number {
        return this.entries.length;
    }
    private _maxEntries: number;

    private entries: HistoryEntry[] = [];

    constructor(maxEntries: number = 200) {
        this._maxEntries = maxEntries;
        if (new.target === HistoryManager) registerNarrativeHistory(this, {
            adopt: entries => { this.entries = entries; },
            capture: () => {
                const identity = captureRestoreFields(this, ['_maxEntries', 'entries']);
                if (!Number.isSafeInteger(this._maxEntries) || this._maxEntries < 0 || this._maxEntries > 500_000) throw new Error('History capacity is invalid.');
                const snapshot = snapshotNarrativeData(this.entries);
                return { current: () => identity() && narrativeDataCurrent(snapshot, this.entries), identity };
            },
            limit: () => this._maxEntries,
            read: () => snapshotNarrativeData(this.entries),
            stage: entries => this._maxEntries === 0 ? [] : entries.map(entry => normalizeHistoryEntry(entry)!).slice(-this._maxEntries),
        });
    }

    public clear() {
        this.entries = [];
    }

    public deserialize(entries: readonly HistoryEntry[]): void {
        this.entries = entries
            .map((entry) => normalizeHistoryEntry(entry))
            .filter((entry): entry is HistoryEntry => entry !== undefined)
            .slice(-this._maxEntries);
    }

    public getAll(): readonly HistoryEntry[] {
        return this.entries;
    }

    public getRecent(count: number): HistoryEntry[] {
        return this.entries.slice(-count);
    }

    public push(speaker: string, text: string, readState?: HistoryReadState, voice?: HistoryVoice) {
        const reference = normalizeHistoryReadState(readState);
        const replay = normalizeHistoryVoice(voice);
        this.entries.push({
            ...(reference ? { readState: reference } : {}),
            speaker,
            text,
            timestamp: Date.now(),
            ...(replay ? { voice: replay } : {}),
        });

        if (this.entries.length > this._maxEntries) {
            this.entries.shift();
        }
    }

    public serialize(): HistoryEntry[] {
        return this.entries.map((entry) => ({ ...entry, ...(entry.readState ? { readState: cloneHistoryReadState(entry.readState) } : {}),
            ...(entry.voice ? { voice: { ...entry.voice } } : {}) }));
    }
}

export function normalizeHistoryEntry(entry: unknown): HistoryEntry | undefined {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const own = (key: string): unknown => Object.getOwnPropertyDescriptor(entry, key)?.value;
    const speaker = own('speaker'), text = own('text'), timestamp = own('timestamp');
    if (typeof speaker !== 'string' || typeof text !== 'string' || typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return;
    const readState = normalizeHistoryReadState(own('readState'));
    const voice = normalizeHistoryVoice(own('voice'));
    return { ...(readState ? { readState } : {}), speaker, text, timestamp, ...(voice ? { voice } : {}) };
}


function cloneHistoryReadState(value: HistoryReadState): HistoryReadState {
    const unit = Object.getOwnPropertyDescriptor(value, 'unit')?.value as HistoryReadState['unit'];
    return unit ? { lineId: value.lineId, unit: { ...unit }, wasRead: value.wasRead } : { ...value };
}
