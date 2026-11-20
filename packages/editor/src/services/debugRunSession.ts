import type { ExecutionContext } from '@zeffuro/zerith-core';

import type { DebugSourceTarget } from './debugSourceTargets';

export type DebugRunAdapter = {
    acquire: (execution: ExecutionContext) => DebugRunHold | undefined;
    current: (hold: DebugRunHold, execution: ExecutionContext) => boolean;
    owns: () => boolean;
    stop: (hold: DebugRunHold, execution: ExecutionContext) => void;
    subscribe: (listener: (execution: ExecutionContext) => void) => () => void;
};
export type DebugRunBinding = Readonly<{ current: () => boolean; target: DebugSourceTarget }>;
export type DebugRunHold = Readonly<{ current: () => boolean; release: () => void }>;
export type DebugRunSnapshot = Readonly<{
    execution?: ExecutionContext;
    phase: 'armed' | 'continuing' | 'disposed' | 'held' | 'idle' | 'retired' | 'source-stale' | 'unavailable';
    target?: DebugSourceTarget;
}>;


type Held = { binding: DebugRunBinding; execution: ExecutionContext; hold: DebugRunHold; sourceStale: boolean };

export function createDebugRunSession(adapter: DebugRunAdapter) {
    let cancellationEpoch = 0, disposed = false, ownerRetired = false, sequence = 0;
    let bindings = new Map<string, DebugRunBinding>();
    let held: Held | undefined;
    let snapshot: DebugRunSnapshot = Object.freeze({ phase: 'idle' });
    const released = new WeakSet<object>();
    const publish = (phase: DebugRunSnapshot['phase'], entry?: Held) => {
        snapshot = Object.freeze({ ...(entry ? { execution: entry.execution, target: entry.binding.target } : {}), phase });
    };
    const current = (request: number) => !disposed && !ownerRetired && request === sequence;
    const owns = (request: number) => {
        if (!current(request)) return false;
        let valid = false;
        try { valid = adapter.owns(); } catch { /* An unavailable host cannot own execution. */ }
        if (!valid) retireHost();
        return valid && current(request);
    };
    const nativeCurrent = (entry: Held) => { try { return adapter.current(entry.hold, entry.execution); } catch { return false; } };
    const sourceCurrent = (binding: DebugRunBinding) => { try { return binding.current(); } catch { return false; } };
    const release = (hold: DebugRunHold) => {
        if (held?.hold === hold || released.has(hold)) return;
        released.add(hold);
        try { hold.release(); } catch { /* Native cleanup is best effort after retirement. */ }
    };
    const stop = (entry: Held) => {
        try { if (nativeCurrent(entry)) adapter.stop(entry.hold, entry.execution); }
        catch { /* Native retirement may report handler cleanup failures. */ }
        finally { release(entry.hold); }
    };
    const retireHost = () => {
        if (disposed || ownerRetired) return;
        const previous = held;
        ownerRetired = true; cancellationEpoch++; held = undefined; bindings = new Map(); publish('retired');
        if (previous) stop(previous);
    };
    const hostCurrent = (request: number) => owns(request);
    const onExecution = (execution: ExecutionContext) => {
        const acquiredEpoch = cancellationEpoch;
        const request = ++sequence;
        if (!hostCurrent(request)) return;
        const previous = held;
        if (previous) {
            const valid = nativeCurrent(previous);
            if (!current(request) || held !== previous) return;
            if (valid) return;
            held = undefined;
            release(previous.hold);
            if (!hostCurrent(request)) return;
        }
        const key = contextKey(execution), binding = key && bindings.get(key);
        if (!binding || !current(request)) return;
        let acquired: DebugRunHold | undefined;
        try {
            acquired = adapter.acquire(execution);
            if (!acquired) { if (current(request)) publish('unavailable'); return; }
            if (!current(request)) return;
            const entry = { binding, execution, hold: acquired, sourceStale: false };
            const valid = nativeCurrent(entry);
            if (!current(request) || !valid) return;
            if (!hostCurrent(request)) { if (current(request)) stop(entry); return; }
            const source = sourceCurrent(binding);
            if (!current(request)) return;
            if (!hostCurrent(request)) { if (current(request)) { stop(entry); acquired = undefined; } return; }
            if (!current(request) || !nativeCurrent(entry) || !current(request)) return;
            entry.sourceStale = !source;
            held = entry;
            acquired = undefined;
            publish(source ? 'held' : 'source-stale', entry);
        } catch { if (current(request)) publish('unavailable'); }
        finally {
            if (acquired) {
                let owned = false;
                try { owned = adapter.owns(); } catch { /* An unavailable host owner cannot resume old work. */ }
                if (!owned) retireHost();
                if (owned && acquiredEpoch === cancellationEpoch && !disposed && !ownerRetired) release(acquired);
                else stop({ binding, execution, hold: acquired, sourceStale: true });
            }
        }
    };
    const unsubscribe = adapter.subscribe(onExecution);
    const arm = (next: readonly DebugRunBinding[]) => {
        const request = ++sequence;
        if (!hostCurrent(request) || held) return false;
        const table = bindingTable(next);
        if (!table || !hostCurrent(request)) return false;
        bindings = table;
        publish(table.size > 0 ? 'armed' : 'idle');
        return true;
    };
    const refresh = () => {
        const request = ++sequence;
        const entry = held;
        if (disposed) return;
        if (!hostCurrent(request)) {
            if (!current(request)) return;
            held = undefined; bindings = new Map(); publish('retired');
            if (entry) stop(entry);
            return;
        }
        if (!entry) return;
        const native = nativeCurrent(entry);
        if (!current(request) || held !== entry) return;
        if (!native) { held = undefined; release(entry.hold); if (current(request)) publish('retired'); return; }
        const source = !entry.sourceStale && sourceCurrent(entry.binding);
        if (!current(request) || held !== entry) return;
        if (!hostCurrent(request)) {
            if (!current(request)) return;
            held = undefined; bindings = new Map(); publish('retired'); stop(entry); return;
        }
        const stillNative = nativeCurrent(entry);
        if (!current(request) || held !== entry) return;
        if (!stillNative) { held = undefined; release(entry.hold); if (current(request)) publish('retired'); return; }
        entry.sourceStale ||= !source;
        publish(entry.sourceStale ? 'source-stale' : 'held', entry);
    };
    return {
        arm,
        cancel: () => {
            cancellationEpoch++;
            const request = ++sequence;
            const entry = held;
            if (disposed || ownerRetired) return;
            held = undefined; bindings = new Map(); publish('idle');
            if (entry) stop(entry);
            if (current(request) && !held) publish('idle');
        },
        continue: () => {
            const request = ++sequence;
            const entry = held;
            if (!entry) return false;
            if (!hostCurrent(request)) { if (current(request)) { held = undefined; bindings = new Map(); publish('retired'); stop(entry); } return false; }
            const native = nativeCurrent(entry);
            if (!current(request) || held !== entry) return false;
            if (!native) { held = undefined; release(entry.hold); if (current(request)) publish('retired'); return false; }
            const source = !entry.sourceStale && sourceCurrent(entry.binding);
            if (!current(request) || held !== entry) return false;
            if (!source) { entry.sourceStale = true; publish('source-stale', entry); return false; }
            if (!hostCurrent(request) || !nativeCurrent(entry) || !current(request) || held !== entry) return false;
            held = undefined;
            release(entry.hold);
            if (current(request)) publish('continuing', entry);
            return true;
        },
        dispose: () => {
            if (disposed) return;
            disposed = true; sequence++; cancellationEpoch++;
            const entry = held;
            held = undefined; bindings = new Map(); publish('disposed');
            try { unsubscribe(); } catch { /* Observer cleanup cannot retain a native stop. */ }
            finally { if (entry) stop(entry); }
        },
        getSnapshot: () => snapshot,
        rebindHeld: (binding: DebugRunBinding, next?: readonly DebugRunBinding[]) => {
            const request = ++sequence;
            const entry = held;
            if (!entry || !hostCurrent(request) || (entry.sourceStale && binding === entry.binding)) return false;
            const key = targetKey(binding.target);
            if (key !== contextKey(entry.execution)) return false;
            const table = next ? bindingTable(next) : new Map(bindings).set(key, binding);
            if (table?.get(key) !== binding) return false;
            if (!current(request) || held !== entry) return false;
            const native = nativeCurrent(entry);
            if (!current(request) || held !== entry || !native) return false;
            const source = sourceCurrent(binding);
            if (!current(request) || held !== entry || !native || !source || !hostCurrent(request) || !nativeCurrent(entry) || !current(request)) return false;
            bindings = table;
            held = { ...entry, binding, sourceStale: false };
            publish('held', held);
            return true;
        },
        refresh,
    };
}

function addressKey(kind: string, name: string, type: string, path: readonly (number | string)[]): string {
    return `${JSON.stringify(kind)},${JSON.stringify(name)},${JSON.stringify(type)},${path.map(value => JSON.stringify(value)).join(',')}`;
}

function bindingTable(next: readonly DebugRunBinding[]): Map<string, DebugRunBinding> | undefined {
    const table = new Map<string, DebugRunBinding>();
    try {
        if (next.length > 10_000) return;
        for (const binding of next) {
            const key = targetKey(binding.target);
            if (table.has(key)) return;
            table.set(key, binding);
        }
    } catch { return; }
    return table;
}
function contextKey(context: ExecutionContext): string | undefined {
    const type = own(context, 'commandType');
    const origin = own(own(context, 'provenance'), 'origin');
    if ((type !== 'dialogue' && type !== 'label') || own(origin, 'kind') !== 'authored') return;
    const address = own(origin, 'address'), unit = own(address, 'unit'), kind = own(unit, 'kind'), name = own(unit, 'name'), path = own(address, 'path');
    if ((kind !== 'scene' && kind !== 'macro') || typeof name !== 'string' || name.length > 4096 || !Array.isArray(path)) return;
    const length = own(path, 'length');
    if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > 256) return;
    const parts: (number | string)[] = [];
    for (let index = 0; index < length; index++) {
        const value = own(path, String(index));
        if (!(typeof value === 'string' && value.length <= 4096) && !(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)) return;
        parts.push(value);
    }
    return addressKey(kind, name, type, parts);
}
function own(value: unknown, key: string): unknown { return value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined; }
function targetKey(target: DebugSourceTarget): string { return addressKey(target.unit.kind, target.unit.name, target.selector.kind === 'lineId' ? 'dialogue' : 'label', target.path); }
