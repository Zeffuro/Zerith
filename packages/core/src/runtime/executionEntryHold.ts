import type { ExecutionContext } from '../types';

import { isExecutionRunEntryCurrent, retireExecutionRunCatalog } from './executionRun';

export type ExecutionEntryHold = Readonly<{ current: () => boolean; release: () => void }>;

type Capture = () => Guard;

type Dispatch = { cancelled: boolean; flow?: Flow; pumps: Pump[] };

type Entry = {
    accepting: boolean;
    active: boolean;
    catalog?: Source;
    dispatch: Dispatch;
    flow?: Flow;
    guard?: Guard;
    held: boolean;
    issued: number;
    scene?: Source;
    tokens: Set<Token>;
    waiters: Set<() => void>;
};

type Flow = {
    capture: Capture;
    closed: boolean;
    dispatch?: Dispatch;
    entry?: Entry;
    paused: boolean;
    pumps: Set<Pump>;
    scene: SceneSource;
};

type Guard = () => boolean;

type Pump = { cancelled: boolean; flow?: Flow };

type SceneSource = Source & { catalog: () => object | undefined };

type Source = { capture: Capture; entries: Set<Entry> };

type Token = { active: boolean };

const flows = new WeakMap<object, Flow>();

const scenes = new WeakMap<object, SceneSource>();

const catalogs = new WeakMap<object, Source>();

const contexts = new WeakMap<ExecutionContext, Entry>();

const leases = new WeakMap<object, { entry: Entry; token: Token }>();

const values = Reflect.get<Set<unknown>, 'values'>(Set.prototype, 'values');

const clear = Reflect.get<Set<unknown>, 'clear'>(Set.prototype, 'clear');

const remove = Reflect.get<Set<unknown>, 'delete'>(Set.prototype, 'delete');

const EntryPromise = Promise;

export function beginExecutionEntryDispatch(owner: object): Dispatch | undefined {
    const flow = flows.get(owner);
    if (!flow || flow.closed) return;
    if (flow.entry) retire(flow.entry, true);
    const dispatch: Dispatch = { cancelled: false, flow, pumps: members(flow.pumps) };
    flow.dispatch = dispatch;
    return dispatch;
}

export function beginExecutionEntryPump(owner: object): Pump | undefined {
    const flow = flows.get(owner);
    if (!flow || flow.closed) return;
    const pump: Pump = { cancelled: false, flow };
    flow.pumps.add(pump);
    return pump;
}

export function cancelExecutionEntryDispatch(dispatch: Dispatch | undefined): void {
    if (!dispatch) return;
    dispatch.cancelled = true;
    for (const pump of dispatch.pumps) pump.cancelled = true;
}

export function closeExecutionEntryWindow(dispatch: Dispatch | undefined): void {
    const entry = dispatch?.flow?.entry;
    if (dispatch && entry?.dispatch === dispatch) entry.accepting = false;
}

export function consumeExecutionEntry(dispatch: Dispatch | undefined): void {
    const entry = dispatch?.flow?.entry;
    if (dispatch && entry?.dispatch === dispatch) retire(entry, false);
}

export function executionEntryCancelled(dispatch: Dispatch | undefined): boolean { return dispatch?.cancelled === true; }

export function finishExecutionEntryDispatch(dispatch: Dispatch | undefined): void {
    const flow = dispatch?.flow;
    if (!dispatch || !flow) return;
    if (flow.entry?.dispatch === dispatch) retire(flow.entry, true);
    if (flow.dispatch === dispatch) flow.dispatch = undefined;
    dispatch.flow = undefined; dispatch.pumps = [];
}

export function finishExecutionEntryPump(pump: Pump | undefined): boolean {
    if (!pump) return false;
    if (pump.flow) remove.call(pump.flow.pumps, pump);
    pump.flow = undefined;
    return pump.cancelled;
}

export function holdNativeExecutionEntry(owner: object, context: ExecutionContext): ExecutionEntryHold | undefined {
    const entry = contexts.get(context), flow = flows.get(owner);
    if (!flow || flow.closed || !entry || entry.flow !== flow || flow.entry !== entry || !entry.accepting || entry.issued >= 64 || !valid(entry)) return;
    const token: Token = { active: true };
    entry.issued++; entry.held = true; entry.tokens.add(token);
    const lease = Object.freeze({ current: () => token.active && valid(entry), release: () => {
        if (!token.active) return;
        token.active = false;
        remove.call(entry.tokens, token);
        wake(entry);
    } });
    leases.set(lease, { entry, token });
    return lease;
}

export function isNativeExecutionEntryHoldCurrent(lease: object, owner: object, context: ExecutionContext): boolean {
    const record = leases.get(lease);
    return !!record && record.token.active && record.entry.flow === flows.get(owner) && contexts.get(context) === record.entry
        && isExecutionRunEntryCurrent(owner, context) && valid(record.entry);
}

export function openExecutionEntry(dispatch: Dispatch | undefined, context: ExecutionContext, catalog?: object): void {
    const flow = dispatch?.flow;
    if (!dispatch || !flow || flow.closed || dispatch.cancelled || flow.dispatch !== dispatch) return;
    if (flow.entry) retire(flow.entry, true);
    const content = catalog && catalogs.get(catalog);
    if (catalog && !content) return;
    try {
        const flowCurrent = flow.capture();
        const sceneCurrent = flow.scene.capture();
        const contentCurrent = content?.capture();
        if (!sceneCurrent() || flow.scene.catalog() !== catalog) return;
        const entry: Entry = { accepting: true, active: true, catalog: content || undefined, dispatch, flow,
            guard: () => flowCurrent() && sceneCurrent() && (!contentCurrent || contentCurrent()), held: false, issued: 0,
            scene: flow.scene, tokens: new Set(), waiters: new Set() };
        if (!valid(entry)) return;
        flow.entry = entry;
        flow.scene.entries.add(entry);
        content?.entries.add(entry);
        contexts.set(context, entry);
    } catch { /* Unsupported source bindings cannot issue native holds. */ }
}

export function registerExecutionEntryCatalog(catalog: object, capture: Capture): void {
    if (!catalogs.has(catalog)) catalogs.set(catalog, { capture, entries: new Set() });
}

export function registerExecutionEntryFlow(flow: object, scene: object, capture: Capture): void {
    const source = scenes.get(scene);
    if (source && !flows.has(flow)) flows.set(flow, { capture, closed: false, paused: false, pumps: new Set(), scene: source });
}

export function registerExecutionEntryScene(scene: object, capture: Capture, catalog: () => object | undefined): void {
    if (!scenes.has(scene)) scenes.set(scene, { capture, catalog, entries: new Set() });
}

export function retireExecutionEntryCatalog(catalog: object): void { retireExecutionRunCatalog(catalog); retireSource(catalogs.get(catalog)); }

export function retireExecutionEntryFlow(owner: object, close = false): void {
    const flow = flows.get(owner);
    if (!flow) return;
    if (close) flow.closed = true;
    if (flow.entry) retire(flow.entry, true);
}

export function retireExecutionEntryScene(scene: object): void { retireSource(scenes.get(scene)); }

export function setExecutionEntryPaused(owner: object, paused: boolean): void {
    const flow = flows.get(owner);
    if (!flow || flow.closed) return;
    flow.paused = paused;
    if (flow.entry) wake(flow.entry);
}

export function waitForExecutionEntry(dispatch: Dispatch | undefined, suspended: boolean): Promise<void> | undefined {
    const entry = dispatch?.flow?.entry;
    if (!dispatch || !entry || entry.dispatch !== dispatch || !valid(entry) || !entry.held || (entry.tokens.size === 0 && !entry.flow?.paused && !suspended)) return;
    return new EntryPromise<void>(resolve => {
        if (!entry.active || (entry.tokens.size === 0 && !entry.flow?.paused && !suspended)) resolve();
        else entry.waiters.add(resolve);
    });
}

export function wakeExecutionEntry(owner: object): void {
    const entry = flows.get(owner)?.entry;
    if (entry) wake(entry);
}

function members<T>(set: Set<T>): T[] { return [...values.call(set)] as T[]; }

function retire(entry: Entry, cancel: boolean): void {
    if (!entry.active) return;
    entry.active = false; entry.accepting = false;
    if (cancel && entry.held) cancelExecutionEntryDispatch(entry.dispatch);
    const flow = entry.flow;
    if (flow?.entry === entry) flow.entry = undefined;
    if (entry.scene) remove.call(entry.scene.entries, entry);
    if (entry.catalog) remove.call(entry.catalog.entries, entry);
    for (const token of members(entry.tokens)) token.active = false;
    clear.call(entry.tokens);
    entry.flow = undefined; entry.scene = undefined; entry.catalog = undefined; entry.guard = undefined;
    wake(entry);
}

function retireSource(source: Source | undefined): void {
    if (source) for (const entry of members(source.entries)) retire(entry, true);
}

function valid(entry: Entry): boolean {
    if (!entry.active || !entry.flow || entry.flow.closed || entry.dispatch.cancelled) return false;
    try { if (entry.guard?.()) return true; } catch { /* Own-data proof only; never read accessors. */ }
    retire(entry, true);
    return false;
}

function wake(entry: Entry): void {
    const pending = members(entry.waiters);
    clear.call(entry.waiters);
    for (const resolve of pending) resolve();
}
