import type { SystemState } from '../types';

type Restorer = { current?: () => boolean; restore: (system: SystemState, owns: () => boolean) => Promise<void> | void };
const restorers = new WeakMap<object, Restorer>();
const notifications = new WeakMap<object, ReadonlySet<object>>();

export function capturePresentationRestorers(owners: readonly object[]) {
    const entries = [...new Set(owners)].flatMap(owner => {
        const restorer = restorers.get(owner);
        if (restorer?.current?.() === false) throw new Error('Native presentation bindings changed.');
        return restorer ? [{ owner, restorer }] : [];
    });
    return Object.freeze({
        notify: (save: object, emit: () => void): void => {
            const previous = notifications.get(save);
            notifications.set(save, new Set([...(previous ?? []), ...entries.map(entry => entry.owner)]));
            try { emit(); } finally { if (previous) notifications.set(save, previous); else notifications.delete(save); }
        },
        restore: async (system: SystemState, owns: () => boolean): Promise<void> => {
            let phase: 'accepted' | 'pending' | 'retired' = 'pending';
            const current = () => phase === 'accepted' || (phase === 'pending' && owns() && entries.every(({ restorer }) => restorer.current?.() !== false));
            try {
                for (const { restorer } of entries) {
                    if (!current()) throw new Error('The restored presentation was cancelled by a newer operation.');
                    await restorer.restore(system, current);
                    if (!current()) throw new Error('The restored presentation was cancelled by a newer operation.');
                }
                if (!current()) throw new Error('The restored presentation was cancelled by a newer operation.');
                phase = 'accepted';
            } catch (error) { phase = 'retired'; throw error; }
        },
    });
}

export function isPresentationRestoreBindingCurrent(owner: object): boolean { return restorers.get(owner)?.current?.() !== false; }

export function registerPresentationRestorer(owner: object, restorer: Restorer, dependencies: readonly object[] = []): void {
    if (restorers.has(owner)) throw new Error('Presentation restorer already exists.');
    const bindings = [owner, ...dependencies].map(dependency => captureMethodBindings(dependency));
    restorers.set(owner, Object.freeze({ ...restorer, current: () => bindings.every(current => current()) && restorer.current?.() !== false }));
}

export function skipRestoredPresentationNotification(owner: object, save: object): boolean {
    return notifications.get(save)?.has(owner) === true;
}

function captureMethodBindings(owner: object): () => boolean {
    const prototype = Object.getPrototypeOf(owner) as object;
    const methods = [owner, prototype].flatMap(target => Reflect.ownKeys(target).flatMap(key => {
        const descriptor = Object.getOwnPropertyDescriptor(target, key);
        return typeof descriptor?.value === 'function' ? [{ descriptor, key, target }] : [];
    }));
    return () => Object.getPrototypeOf(owner) === prototype
        && methods.every(({ descriptor, key, target }) => Object.getOwnPropertyDescriptor(target, key)?.value === descriptor.value
            && (target === owner || !Object.hasOwn(owner, key)));
}
