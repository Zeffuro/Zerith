import type { FlowContinuation } from '../managers/flowContinuation';
import type { AuthoredAddress, BaseCommand, CommandProvenance, RuntimeEntry, Script } from '../types';

import { commandChildKeys } from '../source/commandStructure';
import { planForLoop } from '../utils/forLoopPlan';

type Context = { frame?: Frame; iteration?: Iteration };
type Cursor = { index: number; pending?: Pending; scene: string };
type Frame = { call: Site; id: number; parent?: Frame };
type GeneratedControl = 'for-iterator' | 'while-continuation';
type Iteration = { id: number; index: number; parent?: Iteration };
type Occurrence = { generated?: GeneratedControl; site: Site } & Context;
type Pending = { id: number; next?: Pending } & Occurrence;
type Site = { command: BaseCommand; id: number; path: AuthoredAddress['path']; unit: Sites };
type Sites = Map<string, Site>;

const ordinary = new Set([
    'bgm', 'camera', 'dialogue', 'flash', 'item', 'label', 'screen_text', 'set', 'sfx', 'shake',
    'sprite', 'transition', 'wait', 'weather',
]);
const exhausted = new Error('Background carry route budget exceeded.');
const maximumWork = 200_000;

export function createBackgroundCarryRoute(scenes: ReadonlyMap<string, Script>, scene: string, commandIndex: number, templates: ReadonlyMap<string, Script>): (target: string, point: FlowContinuation) => boolean {
    if (scenes.get(scene)?.[commandIndex]?.type !== 'background') return () => false;

    const roots = new Map<string, { labels: Map<string, number>; script: Site[]; sites: Sites; }>();
    const macroSites = new Map<string, Sites>();
    const frames = new Map<string, Frame>();
    const loops = new Map<string, Iteration>();
    const queued = new Map<string, Pending>();
    const savedPoints = new Set<string>();
    let remaining = maximumWork;
    let siteId = 0;
    const spend = (steps = 1) => { if ((remaining -= steps) < 0) throw exhausted; };
    const locate = (unit: Sites, path: Site['path'], command: BaseCommand): Site => {
        spend(path.length);
        const key = JSON.stringify(path);
        const existing = unit.get(key);
        if (existing) return existing;
        const site = { command, id: ++siteId, path, unit };
        unit.set(key, site);
        return site;
    };
    const loopIteration = (site: Site, context: Context, index: number, value?: number): Iteration => {
        spend();
        const key = iterationKey(site, context, index, value);
        let iteration = loops.get(key);
        if (!iteration) {
            iteration = { id: loops.size + 1, index, parent: context.iteration };
            loops.set(key, iteration);
        }
        return iteration;
    };
    const queue = (occurrence: Occurrence, next?: Pending): Pending => {
        spend();
        const key = pendingKey(occurrence, next);
        let entry = queued.get(key);
        if (!entry) {
            entry = { ...occurrence, id: queued.size + 1, next };
            queued.set(key, entry);
        }
        return entry;
    };
    const prepend = (commands: unknown, unit: Sites, path: Site['path'], next: Pending | undefined, context: Context): Pending | undefined => {
        if (!Array.isArray(commands)) return next;
        for (let index = commands.length - 1; index >= 0; index--) {
            const site = locate(unit, [...path, index], commands[index] as BaseCommand);
            next = queue({ ...context, site }, next);
        }
        return next;
    };
    const prependFor = (site: Site, context: Context, tail: Pending | undefined): Pending | undefined => {
        const { body, from, step, to } = site.command;
        const bodyLength = Array.isArray(body) ? body.length : 0;
        const plan = planForLoop({ from, step, to }, bodyLength, () => { spend(); return true; });
        if (stateOnlyBody(body)) return tail;
        const values: number[] = [];
        let value = plan.from;
        for (let index = 0; index < plan.iterations; index++) {
            spend();
            values.push(value);
            value += plan.step;
        }
        let next = tail;
        for (let index = values.length - 1; index >= 0; index--) {
            const iteration = loopIteration(site, context, index, values[index]);
            const part = { frame: context.frame, iteration };
            next = prepend(body, site.unit, [...site.path, 'body'], next, part);
            next = queue({ ...part, generated: 'for-iterator', site }, next);
        }
        return next;
    };

    try {
        const getRoot = (name: string) => {
            const existing = roots.get(name);
            if (existing) return existing;
            const sites: Sites = new Map();
            const labels = new Map<string, number>();
            const script = scenes.get(name)!.map((command, index) => {
                spend();
                if (command.type === 'label' && typeof command.name === 'string' && !labels.has(command.name)) labels.set(command.name, index);
                return locate(sites, [index], command);
            });
            const root = { labels, script, sites };
            roots.set(name, root);
            return root;
        };
        const pendingCursors: Cursor[] = [];
        const loopExpansions: ((() => void) | undefined)[] = [];
        let nextLoop = 0;
        const visited = new Set<string>();
        const visit = (name: string, index: number, pending?: Pending) => {
            spend();
            if (index >= getRoot(name).script.length && !pending) return;
            const key = cursorKey(name, index, pending);
            if (visited.has(key)) return;
            visited.add(key);
            pendingCursors.push({ index, pending, scene: name });
        };
        visit(scene, commandIndex + 1);
        while (pendingCursors.length > 0 || nextLoop < loopExpansions.length) {
            const cursor = pendingCursors.pop();
            if (!cursor) {
                const expand = loopExpansions[nextLoop];
                loopExpansions[nextLoop++] = undefined;
                expand!();
                continue;
            }
            const { index, pending, scene: name } = cursor;
            const { labels, script } = getRoot(name);
            const advance = (index: number, pending?: Pending) => visit(name, index, pending);
            const site = pending?.site ?? script[index];
            const { frame, generated, iteration } = pending ?? {};
            const context = { frame, iteration };
            const next = pending?.next;
            const nextIndex = pending ? index : index + 1;
            const { command, path, unit } = site;
            const { type } = command;
            if ((type === 'dialogue' || type === 'choice') && (name !== scene || nextIndex <= commandIndex)) {
                savedPoints.add(pointKey(name, nextIndex, { ...context, site }, next));
            }
            switch (type) {
                case 'block':
                case 'if': {
                    // The save does not supply the state at a historical conditional.
                    const constant = type === 'if' ? constantCondition(command) : undefined;
                    for (const key of commandChildKeys(type)) {
                        if (constant !== undefined && key !== (constant ? 'onTrue' : 'onFalse')) continue;
                        advance(nextIndex, prepend(command[key], unit, [...path, key], next, context));
                    }
                    break;
                }
                case 'call': {
                    if (typeof command.name !== 'string') break;
                    const macro = templates.get(command.name);
                    if (!macro?.length) { advance(nextIndex, next); break; }
                    if (recursiveCall(command.name, frame)) break;
                    const key = frameKey(site, context);
                    let called = frames.get(key);
                    if (!called) {
                        called = { call: site, id: frames.size + 1, parent: frame };
                        frames.set(key, called);
                    }
                    let sites = macroSites.get(command.name);
                    if (!sites) {
                        sites = new Map();
                        macroSites.set(command.name, sites);
                    }
                    advance(nextIndex, prepend(macro, sites, [], next, { frame: called, iteration }));
                    break;
                }
                case 'choice': {
                    if (!Array.isArray(command.options)) break;
                    for (const [optionIndex, option] of command.options.entries()) {
                        const body = option as { commands?: Script };
                        advance(nextIndex, prepend(body.commands, unit, [...path, 'options', optionIndex, 'commands'], next, context));
                    }
                    break;
                }
                case 'for': {
                    if (generated === 'for-iterator') advance(nextIndex, next);
                    else loopExpansions.push(() => advance(nextIndex, prependFor(site, context, next)));
                    break;
                }
                case 'goto': {
                    if (typeof command.label === 'string') advance(labels.get(command.label) ?? nextIndex, next);
                    break;
                }
                case 'jump': {
                    if (typeof command.to === 'string' && scenes.has(command.to)) visit(command.to, 0, next);
                    break;
                }
                case 'while': {
                    if (stateOnlyBody(command.body)) { advance(nextIndex, next); break; }
                    const constant = constantCondition(command);
                    if (constant !== true) advance(nextIndex, next);
                    if (constant === false || (!command.key && !Array.isArray(command.all) && !Array.isArray(command.any))) break;
                    // A queued continuation advances the same loop and replaces its last iteration descriptor.
                    const index = generated === 'while-continuation' && iteration ? iteration.index + 1 : 0;
                    const parent = generated === 'while-continuation' ? iteration?.parent : iteration;
                    const maximum = Number.isFinite(command.maxIterations) ? Math.max(1, Number(command.maxIterations)) : 10_000;
                    if (index >= maximum) break;
                    loopExpansions.push(() => {
                        const part = { frame, iteration: loopIteration(site, { frame, iteration: parent }, index) };
                        const tail = index + 1 < maximum ? queue({ ...part, generated: 'while-continuation', site }, next) : next;
                        advance(nextIndex, prepend(command.body, unit, [...path, 'body'], tail, part));
                    });
                    break;
                }
                default: {
                    if (ordinary.has(type)) advance(nextIndex, next);
                    break;
                }
            }
        }
    } catch (error) {
        if (error !== exhausted) throw error;
    }

    const findSite = ({ path, unit }: AuthoredAddress): Site | undefined => {
        const sites = unit.kind === 'scene' ? roots.get(unit.name)?.sites : macroSites.get(unit.name);
        return sites?.get(JSON.stringify(path));
    };
    return (target, point) => {
        const provenance = point.provenance;
        if (!point.replay || !provenance?.replay || savedPoints.size === 0
            || (target === scene && point.nextIndex > commandIndex) || !isAuthoredLayout(scenes.get(target), point.runtimeScript)) return false;
        const invocationIds = new Map<Frame, number>();
        const claimedIds = new Map<number, Frame>();
        let proofWork = 0;
        const findOccurrence = ({ frames: calls, iterations, origin }: CommandProvenance): Occurrence | undefined => {
            if (origin.kind === 'unknown') return;
            const address = origin.kind === 'authored' ? origin.address : origin.owner;
            if (!address) return;
            const generated = origin.kind === 'generated' ? origin.reason : undefined;
            if (generated !== undefined && generated !== 'for-iterator' && generated !== 'while-continuation') return;
            proofWork += address.path.length;
            if (proofWork > maximumWork) return;
            const site = findSite(address);
            if (!site) return;
            let frame: Frame | undefined;
            let iteration: Iteration | undefined;
            let index = 0;
            const readIterations = (frameId?: number): boolean => {
                while (index < iterations.length && iterations[index].frame === frameId) {
                    const saved = iterations[index++];
                    if (!saved.owner) return false;
                    proofWork += saved.owner.path.length;
                    if (proofWork > maximumWork) return false;
                    const owner = findSite(saved.owner);
                    if (!owner) return false;
                    iteration = loops.get(iterationKey(owner, { frame, iteration }, saved.index, saved.value));
                    if (!iteration) return false;
                }
                return true;
            };
            if (!readIterations()) return;
            for (const { callsite, id, macro } of calls) {
                if (!callsite) return;
                proofWork += callsite.path.length;
                if (proofWork > maximumWork) return;
                const call = findSite(callsite);
                if (!call || call.command.name !== macro) return;
                const invoked = frames.get(frameKey(call, { frame, iteration }));
                if (!invoked || (invocationIds.has(invoked) && invocationIds.get(invoked) !== id)
                    || (claimedIds.has(id) && claimedIds.get(id) !== invoked)) return;
                invocationIds.set(invoked, id);
                claimedIds.set(id, invoked);
                frame = invoked;
                if (!readIterations(id)) return;
            }
            if (index !== iterations.length) return;
            return { frame, generated, iteration, site };
        };
        const replay = findOccurrence(provenance.replay);
        if (!replay || replay.generated || replay.site.command.type !== point.replay.kind) return false;
        let pending: Pending | undefined;
        for (let index = provenance.injected.length - 1; index >= 0; index--) {
            const occurrence = findOccurrence(provenance.injected[index]);
            if (!occurrence) return false;
            pending = queued.get(pendingKey(occurrence, pending));
            if (!pending) return false;
        }
        return savedPoints.has(pointKey(target, point.nextIndex, replay, pending));
    };
}

function constantCondition(command: BaseCommand): boolean | undefined {
    if (Array.isArray(command.all) && command.all.length === 0) return true;
    if (!Array.isArray(command.all) && Array.isArray(command.any) && command.any.length === 0) return false;
    return undefined;
}

function cursorKey(scene: string, index: number, pending?: Pending): string {
    return `${index}/${pending?.id ?? 0}/${scene}`;
}

function frameKey(call: Site, context: Context): string {
    return `${call.id}/${context.frame?.id ?? 0}/${context.iteration?.id ?? 0}`;
}

function isAuthoredLayout(script: Script | undefined, runtime: readonly RuntimeEntry[]): boolean {
    // Built-in navigation and child dispatch cannot produce an inserted scene layout.
    return script?.length === runtime.length && runtime.every((entry, index) => entry.kind === 'original' && entry.originalIndex === index);
}

function iterationKey(owner: Site, context: Context, index: number, value?: number): string {
    return `${frameKey(owner, context)}/${index}/${value ?? ''}`;
}

function pendingKey(occurrence: Occurrence, next?: Pending): string {
    return `${frameKey(occurrence.site, occurrence)}/${occurrence.generated ?? ''}/${next?.id ?? 0}`;
}

function pointKey(scene: string, index: number, occurrence: Occurrence, pending?: Pending): string {
    return `${index}/${pendingKey(occurrence, pending)}/${scene}`;
}

function recursiveCall(name: string, frame?: Frame): boolean {
    let depth = 0;
    for (let entry = frame; entry; entry = entry.parent) {
        if (entry.call.command.name === name || ++depth >= 64) return true;
    }
    return false;
}

// Set-only loops cannot expose a presentation or change navigation or the background.
function stateOnlyBody(body: unknown): boolean {
    return !Array.isArray(body) || body.every((command: BaseCommand) => command.type === 'set');
}
