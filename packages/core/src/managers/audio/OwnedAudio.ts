import type { IMediaInstance, Sound } from '@pixi/sound';

import { sound } from '@pixi/sound';
import { DOMAdapter } from 'pixi.js';

export interface OwnedAudio {
    abort: AbortController;
    alias: string;
    disposalRequested: boolean;
    disposed: boolean;
    loading: boolean;
    sound?: Sound;
}

export function audioInstancePaused(owned: OwnedAudio | undefined, instance: IMediaInstance): boolean {
    const resource = owned?.sound;
    return instance.paused || resource?.paused === true || resource?.media?.context?.paused === true;
}

export function createOwnedAudio(alias: string): OwnedAudio {
    return { abort: new AbortController(), alias, disposalRequested: false, disposed: false, loading: true };
}

export function disposeOwnedAudio(owned: OwnedAudio): void {
    if (owned.disposed) return;
    owned.disposalRequested = true;
    owned.abort.abort();
    // Pixi decoding still dereferences its media until the loaded callback runs.
    if (owned.loading) return;
    owned.disposed = true;
    if (!owned.sound) return;
    if (sound.exists(owned.alias) && sound['find'](owned.alias) === owned.sound) sound.remove(owned.alias);
    else if (owned.sound.media) owned.sound.destroy();
}

export function findOwnedAudio(owned: OwnedAudio | undefined): OwnedAudio | undefined {
    return owned && !owned.disposalRequested && sound.exists(owned.alias) && sound['find'](owned.alias) === owned.sound
        ? owned : undefined;
}

export async function loadOwnedAudio(
    owned: OwnedAudio,
    url: string,
    options: { allocateAlias: () => string; assertActive: () => void; getVolume: () => number },
    resolve: () => void,
    reject: (error: unknown) => void,
): Promise<void> {
    try {
        let source: ArrayBuffer | undefined;
        if (!sound.useLegacy) {
            const response = await DOMAdapter.get().fetch(url, { signal: owned.abort.signal });
            if (!response.ok) throw new Error(`Audio '${url}' failed to load (${response.status}).`);
            source = await response.arrayBuffer();
        }
        options.assertActive();
        if (owned.disposalRequested) throw new Error('Audio playback was stopped while loading.');
        while (sound.exists(owned.alias)) owned.alias = options.allocateAlias();
        owned.sound = sound.add(owned.alias, {
            loaded: (error) => {
                owned.loading = false;
                if (error) reject(error);
                else resolve();
                if (owned.disposalRequested && owned.sound) disposeOwnedAudio(owned);
            },
            preload: true,
            source,
            url,
        });
        owned.sound.volume = options.getVolume();
        // A synchronous loaded callback can retire the resource before add returns.
        if (owned.disposalRequested) disposeOwnedAudio(owned);
    } catch (error) {
        owned.loading = false;
        reject(error);
        if (owned.disposalRequested) disposeOwnedAudio(owned);
    }
}
