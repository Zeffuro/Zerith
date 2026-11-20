import type { ExecutionContext } from '../types';

import { isNativeExecutionEntryHoldCurrent } from './executionEntryHold';

export type NativeExecutionRun = Readonly<object>;

type Capture = () => Guard;
type Flow = { capture: Capture; run?: Run; source: object; start: () => NativeExecutionRun | undefined; stop: () => void };
type Guard = () => boolean;
type Record = { active: boolean; guard: Guard; owner: object; run: Run };
type Run = { active: boolean; flow: Flow };

const flows = new WeakMap<object, Flow>();
const sources = new WeakMap<object, Capture>();
const entries = new WeakMap<ExecutionContext, Run>();
const capabilities = new WeakMap<NativeExecutionRun, Record>();
const catalogs = new WeakMap<object, object>();

export function beginExecutionRun(owner: object): NativeExecutionRun | undefined {
    const flow = flows.get(owner);
    if (!flow) return;
    if (flow.run) flow.run.active = false;
    flow.run = { active: true, flow };
    return issue(owner, flow.run);
}

export function captureExecutionRunCatalog(catalog: object): Guard {
    if (!catalogs.has(catalog)) catalogs.set(catalog, Object.freeze({}));
    const epoch = catalogs.get(catalog);
    return () => catalogs.get(catalog) === epoch;
}

/** Capture before releasing the native entry lease; normal entry consumption preserves the run. */
export function captureNativeExecutionRun(lease: object, owner: object, context: ExecutionContext): NativeExecutionRun | undefined {
    if (!isNativeExecutionEntryHoldCurrent(lease, owner, context)) return;
    const flow = flows.get(owner), run = entries.get(context);
    if (!flow || !run || !run.active || flow.run !== run || run.flow !== flow) return;
    return issue(owner, run);
}

/** Observes native start identity, including stopped state; grants no playback authority. */
export function captureNativeExecutionRunIdentity(owner: object): Guard | undefined {
    const flow = flows.get(owner);
    if (!flow) return;
    const run = flow.run;
    return () => flow.run === run;
}

export function captureNativeExecutionRunLifetime(owner: object): Guard | undefined {
    const run = flows.get(owner)?.run;
    const capability = run?.active ? issue(owner, run) : undefined;
    return capability ? () => isNativeExecutionRunCurrent(capability, owner) : undefined;
}

export function isExecutionRunEntryCurrent(owner: object, context: ExecutionContext): boolean {
    const currentRun = flows.get(owner)?.run, run = entries.get(context);
    return run === currentRun && (!run || run.active);
}

export function isNativeExecutionRunCurrent(capability: NativeExecutionRun, owner: object): boolean {
    const record = capabilities.get(capability);
    return !!record && record.owner === owner && current(record);
}

export function registerExecutionRunFlow(owner: object, source: object, capture: Capture, start: () => NativeExecutionRun | undefined, stop: () => void): void {
    if (!flows.has(owner)) flows.set(owner, { capture, source, start, stop });
}

export function registerExecutionRunSource(source: object, capture: Capture): void {
    if (!sources.has(source)) sources.set(source, capture);
}

export function retireExecutionRun(owner: object): void {
    const run = flows.get(owner)?.run;
    if (run) run.active = false;
}

export function retireExecutionRunCatalog(catalog: object): void { catalogs.set(catalog, Object.freeze({})); }

export function stampExecutionRunEntry(owner: object, context: ExecutionContext): void {
    const run = flows.get(owner)?.run;
    if (run?.active) entries.set(context, run);
}

export function startNativeExecutionRun(owner: object): NativeExecutionRun | undefined {
    const flow = flows.get(owner);
    if (!flow) return;
    try {
        const captureSource = sources.get(flow.source);
        if (!captureSource || !captureSource()()) return;
        return flow.start();
    } catch { return; }
}

export function stopNativeExecutionRun(capability: NativeExecutionRun, owner: object): boolean {
    const record = capabilities.get(capability);
    if (!record || record.owner !== owner || !current(record)) return false;
    record.active = false;
    record.run.active = false;
    record.run.flow.stop();
    return true;
}

function current(record: Record): boolean {
    if (!record.active || !record.run.active || record.run.flow.run !== record.run) return false;
    try { if (record.guard()) return true; } catch { /* Changed native bindings retire this proof. */ }
    record.active = false;
    return false;
}

function issue(owner: object, run: Run): NativeExecutionRun | undefined {
    const flow = run.flow;
    try {
        const captureSource = sources.get(flow.source);
        if (!captureSource) return;
        const flowCurrent = flow.capture(), sourceCurrent = captureSource();
        const record: Record = { active: true, guard: () => flowCurrent() && sourceCurrent(), owner, run };
        if (!current(record)) return;
        const capability = Object.freeze({});
        capabilities.set(capability, record);
        return capability;
    } catch { return; }
}
