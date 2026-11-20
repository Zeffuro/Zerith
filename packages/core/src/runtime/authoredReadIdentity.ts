import type { BaseCommand, ExecutionContext } from '../types';
import type { AuthoredReadReference } from './authoredReadReference';

import { SceneManager } from '../managers/SceneManager';
import { SchemaRegistry } from '../schemas';
import { readIndexedAuthoredIdentity } from './authoredReadIndex';
import { bindAuthoredVoiceOwner } from './authoredVoiceOwner';
import { captureRestoreFields } from './jointRestoreGuards';
import { jointRestoreParticipants } from './jointRestoreRegistry';
import { OwnedContentCatalog } from './ownedContent';
import { ownedEntryRecord } from './ownedEntry';
import { OwnedFlowState } from './ownedFlowState';

export type AuthoredReadFlowState = { destroyed: boolean; generation: number; owned: OwnedFlowState; presentation: object | undefined; scenes: object };
export type AuthoredReadOwner = Readonly<{ current: () => boolean; reference?: AuthoredReadReference }>;
type Reader = { bindings: (owner: object) => boolean; presentations: WeakMap<ExecutionContext, { command: BaseCommand; owner: AuthoredReadOwner }>; read: () => AuthoredReadFlowState };
const readers = new WeakMap<object, Reader>();
const hasReader = Reflect.get(WeakMap.prototype, 'has');
const sceneBindings = prototypeGuard(SceneManager.prototype);
const catalogBindings = prototypeGuard(OwnedContentCatalog.prototype);
const stateBindings = prototypeGuard(OwnedFlowState.prototype);
const readHandler = Reflect.get(Map.prototype, 'get');
const readContextEntry = Reflect.get(OwnedFlowState.prototype, 'entry');
const ownsVersion = Reflect.get(OwnedContentCatalog.prototype, 'ownsCurrent');
// eslint-disable-next-line @typescript-eslint/unbound-method -- Invoke only with the native catalog receiver.
const catalogEpoch = Object.getOwnPropertyDescriptor(OwnedContentCatalog.prototype, 'epoch')!.get! as (this: OwnedContentCatalog) => number;

export function captureAuthoredReadOwner(flow: object, command: BaseCommand, context?: ExecutionContext): AuthoredReadOwner | undefined {
    const presentation = context && readers.get(flow)?.presentations.get(context);
    return presentation?.command === command && presentation.owner.current() ? presentation.owner : undefined;
}

export function createAuthoredReadFlowRegistrar(prototype: object): (owner: object, read: () => AuthoredReadFlowState) => void {
    const bindings = prototypeGuard(prototype);
    return (owner, read) => {
        if (readers.has(owner)) return;
        readers.set(owner, { bindings, presentations: new WeakMap(), read });
    };
}

export function hasAuthoredReadFlow(flow: object): boolean { return hasReader.call(readers, flow); }

export function registerAuthoredReadPresentation(flow: object, command: BaseCommand, context: ExecutionContext): void {
    const reader = readers.get(flow);
    if (!reader || reader.presentations.has(context)) return;
    const owner = createOwner(flow, command, context);
    if (owner) reader.presentations.set(context, { command, owner });
}

function createOwner(flow: object, command: BaseCommand, context: ExecutionContext): AuthoredReadOwner | undefined {
    try {
        const reader = readers.get(flow);
        if (!reader || !context || !reader.bindings(flow)) return;
        const flowCurrent = captureRestoreFields(flow, ['destroyed', 'executionGeneration', 'handlerRevision', 'handlers', 'ownedState', 'presentation', 'scenes']);
        const state = reader.read();
        if (state.destroyed || !state.presentation || !sceneBindings(state.scenes) || !stateBindings(state.owned)
            || Object.getOwnPropertyDescriptor(context, 'generation')?.value !== state.generation
            || Object.getOwnPropertyDescriptor(context, 'executionScene')?.value !== own(state.scenes, 'currentSceneName')) return;
        const sceneCurrent = captureRestoreFields(state.scenes, ['contentOwner', 'ownedCatalog', 'currentSceneName', 'currentIndex', 'loadGeneration', 'navigationOwner', 'runtimeScript']);
        const models = jointRestoreParticipants(state.scenes, flow);
        const catalog = models.scene.catalog();
        if ((catalog && (!catalogBindings(catalog) || Reflect.ownKeys(catalog).length > 0)) || Reflect.ownKeys(state.owned).length > 0) return;
        if (own(state.presentation, 'execution') !== context || own(state.presentation, 'command') !== command || own(state.presentation, 'kind') !== 'dialogue') return;
        const entry = catalog ? readContextEntry.call(state.owned, context, catalog) : undefined;
        if (own(command, 'type') !== 'dialogue' || (entry && (entry.command !== command || own(context, 'provenance') !== entry.provenance
            || own(state.presentation, 'provenance') !== entry.provenance))) return;
        if (entry && catalog) ownedEntryRecord(entry, catalog);
        const presentationCurrent = captureRestoreFields(state.presentation, ['command', 'execution', 'kind', 'provenance']);
        const handlers = own(flow, 'handlers') as Map<string, unknown>;
        const handler: unknown = readHandler.call(handlers, 'dialogue');
        const epoch = catalog ? catalogEpoch.call(catalog) : undefined, revision = SchemaRegistry.revision;
        let retired = false;
        const current = () => {
            if (retired) return false;
            try {
                retired = !(reader.bindings(flow) && sceneBindings(state.scenes) && stateBindings(state.owned) && (!catalog || (catalogBindings(catalog) && Reflect.ownKeys(catalog).length === 0))
                     && Reflect.ownKeys(state.owned).length === 0 && flowCurrent() && sceneCurrent() && presentationCurrent()
                    && models.scene.catalog() === catalog && (!catalog || catalogEpoch.call(catalog) === epoch) && SchemaRegistry.revision === revision
                    && readHandler.call(handlers, 'dialogue') === handler && (!catalog || readContextEntry.call(state.owned, context, catalog) === entry)
                    && (!entry || (catalog && entry.dependencies.every(version => ownsVersion.call(catalog, version)))));
            } catch { retired = true; }
            return !retired;
        };
        if (!current()) return;
        const reference = entry && catalog ? readIndexedAuthoredIdentity(catalog, entry) : undefined;
        if (!current()) return;
        const owner = Object.freeze({ current, ...(reference ? { reference } : {}) });
        if (reference && entry?.provenance.origin.kind === 'authored') bindAuthoredVoiceOwner(owner, context, entry.provenance.origin.address, command);
        return owner;
    } catch { return; }
}

function own(value: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error('Read ownership requires own data fields.');
    return descriptor.value;
}
function prototypeGuard(prototype: object): (owner: object) => boolean {
    const keys = Reflect.ownKeys(prototype), descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)!] as const);
    return owner => Object.getPrototypeOf(owner) === prototype && Reflect.ownKeys(prototype).length === keys.length && descriptors.every(([key, before]) => {
        const after = Object.getOwnPropertyDescriptor(prototype, key);
        return !Object.hasOwn(owner, key) && after && after.value === before.value && after.get === before.get && after.set === before.set
            && after.writable === before.writable && after.enumerable === before.enumerable && after.configurable === before.configurable;
    });
}
