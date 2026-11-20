import type { ExecutionContext } from '../types';
import type { OwnedContentCatalog } from './ownedContent';

import { FlowCommandQueue } from './flowCommandQueue';
import { ownedEntryRecord } from './ownedEntry';
import { OwnedFlowState } from './ownedFlowState';

const readContextEntry = Reflect.get(OwnedFlowState.prototype, 'entry');
const hasOwnedModel = Reflect.get(FlowCommandQueue.prototype, 'hasOwnedModel');

export function captureNativeFlowContent(queue: FlowCommandQueue, catalog: OwnedContentCatalog | undefined, state: OwnedFlowState, slots: readonly (object | undefined)[]): (() => boolean) | undefined {
    if (!catalog || !hasOwnedModel.call(queue, catalog)) return;
    const guards: (() => boolean)[] = [];
    for (const slot of slots) {
        if (!slot) continue;
        const descriptors = Object.getOwnPropertyDescriptors(slot);
        if (Reflect.ownKeys(slot).length !== Object.keys(descriptors).length || Object.values(descriptors).some(value => !Object.hasOwn(value, 'value'))) return;
        const execution = descriptors.execution?.value as ExecutionContext | undefined;
        const entry = (descriptors.owned?.value ?? (execution ? readContextEntry.call(state, execution, catalog) : undefined)) as import('./ownedQueue').OwnedQueueEntry | undefined;
        if (!entry || descriptors.command?.value !== entry.command) return;
        if (descriptors.provenance?.value !== entry.provenance && (!execution || readContextEntry.call(state, execution, catalog) !== entry || Object.getOwnPropertyDescriptor(execution, 'provenance')?.value !== descriptors.provenance?.value)) return;
        ownedEntryRecord(entry, catalog);
        guards.push(() => Reflect.ownKeys(slot).length === Object.keys(descriptors).length && Object.entries(descriptors).every(([key, expected]) => {
            const current = Object.getOwnPropertyDescriptor(slot, key);
            return current && Object.hasOwn(current, 'value') && current.value === expected.value && current.writable === expected.writable && current.enumerable === expected.enumerable && current.configurable === expected.configurable;
        }));
    }
    return () => guards.every(guard => guard());
}
