import type { IEventBus, IStateManager } from '../interfaces/managers';
import type { Serializable, SystemState } from '../types';

import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { narrativeDataCurrent, snapshotNarrativeData } from '../runtime/narrativeRestoreData';
import { registerNarrativeState } from '../runtime/narrativeRestoreRegistry';
import { createDefaultSystemState } from '../types';
import { deepClone } from '../utils/deepClone';

export class StateManager implements IStateManager {
    public get persistentState(): Record<string, Serializable> {
        return this._persistentState;
    }

    public get state(): Record<string, Serializable> {
        return this._state;
    }

    public get system(): SystemState {
        return this._system;
    }

    private _persistentState: Record<string, Serializable> = {};
    private _state: Record<string, Serializable> = {};
    private _system: SystemState = createDefaultSystemState();
    private readonly events: IEventBus;

    constructor(events: IEventBus) {
        this.events = events;
        if (new.target === StateManager) registerNarrativeState(this, {
            adopt: stage => { this._state = stage.state; this._system = stage.system; },
            capture: (includeSystem = true) => {
                const read = () => ({ state: this._state, system: includeSystem ? this._system : { history: this._system.history, items: this._system.items } });
                const identity = captureRestoreFields(this, ['_state', '_system', 'events']);
                const snapshot = snapshotNarrativeData(read());
                return { current: () => identity() && narrativeDataCurrent(snapshot, read()), identity };
            },
            read: () => snapshotNarrativeData({ state: this._state, system: this._system }),
        });
    }

    public clear(): void {
        this._state = {};
        this._system = createDefaultSystemState();
    }

    public get<T = Serializable>(key: string): T | undefined {
        return Object.hasOwn(this._state, key) ? this._state[key] as T : undefined;
    }

    public getPersistent<T = Serializable>(key: string): T | undefined {
        return Object.hasOwn(this._persistentState, key) ? this._persistentState[key] as T : undefined;
    }

    public loadPersistentState(state: Record<string, Serializable>): void {
        const nextState = deepClone(state);
        this.validateFiniteNumbers(nextState, 'persistentState');
        this._persistentState = nextState;
    }

    public replaceState(state: Record<string, Serializable>, system?: SystemState): void {
        const nextState = deepClone(state);
        const nextSystem = system
            ? deepClone(system)
            : createDefaultSystemState();

        this.validateFiniteNumbers(nextState, 'state');
        this.validateFiniteNumbers(nextSystem, 'system');
        nextSystem.sprites ??= {};
        nextSystem.items ??= [];
        nextSystem.weather ??= {};
        this._state = nextState;
        this._system = nextSystem;
    }

    public set(key: string, value: unknown): void {
        const serializable = this.toSerializable(value, `state.${key}`);
        if (serializable === undefined) {
            delete this._state[key];
            return;
        }

        this.setOwnValue(this._state, key, serializable);
    }

    public setPersistent(key: string, value: unknown): void {
        const serializable = this.toSerializable(value, `persistentState.${key}`);
        if (serializable === undefined) {
            delete this._persistentState[key];
            this.events.emit('state:persistent_changed', this._persistentState);
            return;
        }

        this.setOwnValue(this._persistentState, key, serializable);
        this.events.emit('state:persistent_changed', this._persistentState);
    }

    private isRecord(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
    }

    private setOwnValue(target: Record<string, Serializable>, key: string, value: Serializable): void {
        Object.defineProperty(target, key, { configurable: true, enumerable: true, value, writable: true });
    }

    private toSerializable(value: unknown, path: string): Serializable | undefined {
        if (value === undefined) return undefined;
        if (value === null) return value;

        if (typeof value === 'number') {
            this.validateFiniteNumbers(value, path);
            return value;
        }
        if (typeof value === 'string' || typeof value === 'boolean') {
            return value;
        }

        if (Array.isArray(value)) {
            const serializableArray: Serializable[] = [];
            for (let index = 0; index < value.length; index++) {
                if (!Object.hasOwn(value, index)) continue;
                const item = this.toSerializable(value[index], `${path}.${index}`);
                if (item !== undefined) serializableArray.push(item);
            }
            return serializableArray;
        }

        if (this.isRecord(value)) {
            const serializableObject: Record<string, Serializable> = {};
            for (const [key, item] of Object.entries(value)) {
                const serializableItem = this.toSerializable(item, `${path}.${key}`);
                if (serializableItem === undefined) continue;
                this.setOwnValue(serializableObject, key, serializableItem);
            }
            return serializableObject;
        }

        return undefined;
    }

    private validateFiniteNumbers(value: unknown, path: string): void {
        if (typeof value === 'number' && !Number.isFinite(value)) {
            throw new TypeError(`State numbers must be finite at ${path}.`);
        }
        if (this.isRecord(value)) {
            for (const [key, item] of Object.entries(value)) {
                this.validateFiniteNumbers(item, `${path}.${key}`);
            }
        }
    }
}

