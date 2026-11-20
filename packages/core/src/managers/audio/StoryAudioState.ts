import type { AudioInventorySource, AudioInventoryVisitor } from '../../runtime/audioInventory';
import type { OwnedStoryRequest } from './OwnedStoryAudio';
import type { StoryAudioEntry, StoryAudioSnapshot } from './StoryAudioSnapshot';

import { audioInventorySource } from '../../runtime/audioInventory';
import { parseStoryAudioSnapshot } from './StoryAudioSnapshot';

type Entry = { channel: 'bgm' | 'sfx' | 'typing'; loop: boolean; pending: boolean; source?: AudioInventorySource; value?: StoryAudioEntry };
export class StoryAudioState {
    public admission = 0;
    public revision = 0;
    private readonly entries = new Map<OwnedStoryRequest, Entry>();

    public begin(request: OwnedStoryRequest, channel: Entry['channel'], loop: boolean, value?: StoryAudioEntry): void {
        if (!request.active) return;
        this.admission++; this.revision++;
        this.entries.set(request, { channel, loop, pending: true, source: audioInventorySource(value?.source), value });
    }
    public capture(): StoryAudioSnapshot | undefined {
        const result: StoryAudioSnapshot = { sfx: [], version: 1 };
        for (const [request, entry] of this.entries) {
            if (entry.pending && request.active) return;
            if (!request.playing) continue;
            if (entry.channel !== 'bgm' && !request.loop) continue;
            if (!entry.value) return;
            const value = { ...entry.value, loop: request.loop, paused: request.paused };
            if (entry.channel === 'bgm') { if (result.bgm) return; result.bgm = value; }
            else result.sfx.push(value);
        }
        try { return parseStoryAudioSnapshot(result); } catch { return; }
    }
    public inspect(visitor: AudioInventoryVisitor): void {
        for (const [request, entry] of this.entries) {
            if (!visitor.visit()) return;
            if (entry.channel === 'typing') continue;
            const state = request.inventoryState;
            if (!state || (state === 'loading' && !entry.pending)) continue;
            if (!visitor.append({ channel: entry.channel, loop: state === 'loading' ? entry.loop : request.loop, source: entry.source, state })) return;
        }
    }
    public remove(request: OwnedStoryRequest): void {
        const entry = this.entries.get(request);
        if (this.entries.delete(request) && entry && (entry.channel === 'bgm' || entry.loop || entry.pending)) this.revision++;
    }
    public settled(request: OwnedStoryRequest): void { const entry = this.entries.get(request); if (entry) { entry.pending = false; this.revision++; } }
}
