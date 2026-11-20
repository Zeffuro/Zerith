import type { IAssetManager } from '../../interfaces/managers/IAssetManager';
import type { AudiosheetDescriptor } from '../../types';
import type { OwnedAudio } from './OwnedAudio';
import type { StoryAudioEntry, StoryAudioSnapshot } from './StoryAudioSnapshot';

import { sameContinuationJson } from '../../runtime/continuationContent';
import { parseAudiosheetDescriptor } from '../../schemas';
import { cloneBoundedJsonData, snapshotBoundedJsonData } from '../../utils/boundedJsonData';
import { parseStoryAudioSnapshot } from './StoryAudioSnapshot';

export type PreparedStorySound = { adopt(): void; dispose(): void; isCurrent(): boolean; owned: OwnedAudio; url: string };
export type StoryAudioHandler = {
    current(): boolean;
    notify(save: object, emit: () => void): void;
    ready(): boolean;
    reset(): void;
    revision(): number;
    signal(entry: StoryAudioEntry, resolved: string): AbortSignal;
};
export type StoryAudioHost = {
    admission(): number;
    capture(): StoryAudioSnapshot | undefined;
    current(): boolean;
    restart(sound: PreparedStorySound, entry: StoryAudioEntry, channel: 'bgm' | 'sfx', signal: AbortSignal): { pending: Promise<void>; stop(): void };
    revision(): number;
    stage(url: string, signal: AbortSignal): Promise<PreparedStorySound>;
    stop(): void;
};
export type StoryAudioPrepared = {
    apply(owns: () => boolean): Promise<'applied' | 'presentation-failed' | 'stale'>;
    dispose(): void;
    isCurrent(): boolean;
    notify(save: object, emit: () => void): boolean;
};
const managers = new WeakMap<object, StoryAudioHost>();
const preparedProofs = new WeakMap<object, { audio: object; current: () => boolean }>();
// eslint-disable-next-line @typescript-eslint/unbound-method
const abortState = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')?.get;
const handlers = new WeakMap<object, { audio: object; channel: 'bgm' | 'sfx'; handler: StoryAudioHandler }>();

export function getBuiltinStoryAudioCheckpoint(audio: object, participants: { bgm: object; sfx: object }) {
    const bgm = handlers.get(participants.bgm), host = managers.get(audio), sfx = handlers.get(participants.sfx);
    if (!host || !bgm || !sfx || !host.current() || !bgm.handler.current() || !sfx.handler.current() || bgm.audio !== audio || sfx.audio !== audio || bgm.channel !== 'bgm' || sfx.channel !== 'sfx') return;
    const builtins = [bgm.handler, sfx.handler];
    const available = () => host.current() && builtins.every(handler => handler.current() && handler.ready());
    return {
        capture: (): StoryAudioSnapshot | undefined => available() ? host.capture() : undefined,
        prepare: async (input: unknown, options: { assets: IAssetManager; owns(): boolean; signal: AbortSignal }): Promise<StoryAudioPrepared> => {
            const assets = options.assets;
            const signal = options.signal;
            const ownsPreparation = options.owns.bind(options);
            const data = parseStoryAudioSnapshot(input);
            const revision = host.revision(), revisions = builtins.map(handler => handler.revision());
            const captured = host.capture();
            if (!available() || !captured || !ownsPreparation() || aborted(signal)) throw new Error('Story audio is not ready.');
            const sheets = new Map<string, { descriptor: AudiosheetDescriptor; proof: () => boolean }>();
            const descriptorBudget = { bytes: 0, nodes: 0 };
            const plans: { channel: 'bgm' | 'sfx'; entry: StoryAudioEntry; sound: PreparedStorySound }[] = [];
            const staged = new Map<string, PreparedStorySound>();
            let consumed = false;
            let disposed = false;
            let cancelApply: (() => void) | undefined;
            let notificationOwner: (() => boolean) | undefined;
            let notificationReady = false;
            const dispose = () => { if (!consumed) { consumed = true; for (const sound of staged.values()) sound.dispose(); } };
            const nativeCurrent = () => {
                try { return !consumed && !aborted(signal) && available() && host.revision() === revision
                    && builtins.every((handler, index) => handler.revision() === revisions[index]) && sameContinuationJson(captured, host.capture(), { spent: 0 })
                    && [...staged.values()].every(sound => sound.isCurrent()); } catch { return false; }
            };
            const pureCurrent = () => { try { return nativeCurrent() && [...sheets.values()].every(sheet => sheet.proof()); } catch { return false; } };
            const current = () => ownsPreparation() && nativeCurrent();
            signal.addEventListener('abort', dispose, { once: true });
            try {
                const entries: { channel: 'bgm' | 'sfx'; entry: StoryAudioEntry }[] = data.sfx.map(entry => ({ channel: 'sfx', entry }));
                if (data.bgm) entries.unshift({ channel: 'bgm', entry: data.bgm });
                for (const plan of entries) {
                    if (!current()) throw new Error('Story audio preparation expired.');
                    const authored = await resolveSource(plan.entry, assets, sheets, descriptorBudget);
                    if (!current()) throw new Error('Story audio preparation expired.');
                    const resolved = await assets.resolve(authored);
                    if (!current()) throw new Error('Story audio preparation expired.');
                    let sound = staged.get(resolved);
                    if (!sound) {
                        sound = await host.stage(resolved, signal);
                        if (consumed) { sound.dispose(); throw new Error('Story audio preparation expired.'); }
                        staged.set(resolved, sound);
                    }
                    const duration = sound.owned.sound?.duration;
                    if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0 || plan.entry.start >= duration
                        || (plan.entry.duration !== undefined && plan.entry.start + plan.entry.duration > duration))) throw new Error('Audio cue exceeds the decoded source.');
                    plans.push({ ...plan, sound });
                }
                if (!ownsPreparation() || !pureCurrent()) throw new Error('Story audio preparation expired.');
            } catch (error) { dispose(); signal.removeEventListener('abort', dispose); throw error; }
            const prepared: StoryAudioPrepared = {
                apply: async owns => {
                    if (!ownsPreparation() || !pureCurrent() || !owns()) return 'stale';
                    consumed = true; notificationOwner = owns;
                    signal.removeEventListener('abort', dispose);
                    const admission = host.admission();
                    const stops: (() => void)[] = [];
                    const abort = () => { for (const stop of stops) stop(); };
                    cancelApply = abort;
                    signal.addEventListener('abort', abort, { once: true });
                    const usable = () => !disposed && !aborted(signal) && ownsPreparation() && owns() && host.current();
                    const pending: Promise<void>[] = [];
                    try {
                        // Cleanup uses captured builtin closures so overrides cannot inject validation after adoption.
                        const beforeReset = builtins.map(handler => handler.revision());
                        for (const handler of builtins) {
                            handler.reset();
                            if (!usable() || host.admission() !== admission) return 'stale';
                        }
                        if (builtins.some((handler, index) => handler.revision() !== beforeReset[index] + 1)) return 'stale';
                        const afterReset = builtins.map(handler => handler.revision());
                        host.stop();
                        if (!usable() || host.admission() !== admission || builtins.some((handler, index) => !handler.current() || !handler.ready() || handler.revision() !== afterReset[index])) return 'stale';
                        let expectedAdmission = admission;
                        for (const plan of plans) {
                            if (!usable()) { abort(); await Promise.allSettled(pending); return 'stale'; }
                            const handler = plan.channel === 'bgm' ? bgm.handler : sfx.handler;
                            const playback = host.restart(plan.sound, plan.entry, plan.channel, handler.signal(plan.entry, plan.sound.url));
                            stops.push(() => playback.stop());
                            pending.push(playback.pending);
                            expectedAdmission++;
                            if (!usable() || host.admission() !== expectedAdmission) { abort(); await Promise.allSettled(pending); return 'stale'; }
                        }
                        await Promise.all(pending);
                        if (!usable() || host.admission() !== expectedAdmission) { abort(); return 'stale'; }
                        notificationReady = true;
                        return 'applied';
                    } catch { abort(); await Promise.allSettled(pending); notificationReady = true; return 'presentation-failed'; }
                    finally {
                        signal.removeEventListener('abort', abort);
                        for (const sound of staged.values()) sound.dispose();
                        staged.clear(); sheets.clear(); plans.length = 0; cancelApply = undefined;
                    }
                },
                dispose: () => {
                    disposed = true; notificationReady = false; notificationOwner = undefined;
                    signal.removeEventListener('abort', dispose); dispose(); cancelApply?.();
                    if (!cancelApply) { staged.clear(); sheets.clear(); plans.length = 0; }
                },
                isCurrent: pureCurrent,
                notify: (save, emit) => {
                    if (!notificationReady || !notificationOwner?.() || !ownsPreparation() || aborted(signal) || !host.current() || !bgm.handler.current()) return false;
                    bgm.handler.notify(save, emit); return true;
                },
            };
            preparedProofs.set(prepared, { audio, current: pureCurrent });
            return prepared;
        },
    };
}
export function isPreparedStoryAudioCurrent(capsule: object, expectedAudio?: object): boolean {
    const proof = preparedProofs.get(capsule);
    try { return !!proof && (expectedAudio === undefined || proof.audio === expectedAudio) && proof.current(); } catch { return false; }
}

export function registerStoryAudioHandler(instance: object, audio: object, channel: 'bgm' | 'sfx', handler: StoryAudioHandler): void { handlers.set(instance, { audio, channel, handler }); }

export function registerStoryAudioHost(audio: object, host: StoryAudioHost): void { managers.set(audio, host); }

function aborted(signal: AbortSignal): boolean { return !abortState || abortState.call(signal) !== false; }

async function resolveSource(
    entry: StoryAudioEntry, assets: IAssetManager,
    sheets: Map<string, { descriptor: AudiosheetDescriptor; proof: () => boolean }>, budget: { bytes: number; nodes: number },
): Promise<string> {
    if (entry.source.kind === 'url') return entry.source.url;
    const source = entry.source;
    let sheet = sheets.get(source.sheet);
    if (!sheet) {
        const raw = await assets.load<unknown>(source.sheet);
        const snapshot = snapshotBoundedJsonData(raw, { bytes: 1024 * 1024, depth: 16, nodes: 100_000 });
        budget.bytes += snapshot.logicalBytes; budget.nodes += snapshot.nodes;
        if (budget.bytes > 1024 * 1024 || budget.nodes > 100_000) throw new Error('Audio descriptors exceed checkpoint limits.');
        const expected = cloneBoundedJsonData(snapshot.data, { bytes: 1024 * 1024, depth: 16, nodes: 100_000 });
        const result = parseAudiosheetDescriptor(snapshot.data);
        if (!result.success) throw new Error('Invalid checkpoint audiosheet.');
        sheet = {
            descriptor: result.data,
            proof: () => sameContinuationJson(expected, cloneBoundedJsonData(raw, { bytes: 1024 * 1024, depth: 16, nodes: 100_000 }), { spent: 0 }),
        };
        sheets.set(source.sheet, sheet);
    }
    const descriptor = sheet.descriptor;
    const cue = Object.hasOwn(descriptor.cues, source.cue) ? descriptor.cues[source.cue] : undefined;
    const path = /^(?:https?:\/\/|\/)/iu.test(descriptor.source) ? descriptor.source
        : source.sheet.slice(0, Math.max(0, source.sheet.lastIndexOf('/') + 1)) + descriptor.source;
    if (!cue || path !== source.source || cue.start !== entry.start || cue.duration !== entry.duration || (cue.volume ?? 1) !== entry.cueGain) throw new Error('The authored audio cue changed.');
    return path;
}
