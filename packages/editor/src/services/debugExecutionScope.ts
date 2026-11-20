import type { Engine } from '@zeffuro/zerith-core';

type Scope = { epoch: number; owner?: object };
const scopes = new WeakMap<Engine, Scope>();

export function claimDebugExecution(engine: Engine) {
    const owner = {};
    const scope = { epoch: debugExecutionEpoch(engine) + 1, owner };
    scopes.set(engine, scope);
    return Object.freeze({
        current: () => scopes.get(engine) === scope,
        dispose: () => { if (scopes.get(engine) === scope) invalidateDebugExecution(engine); },
    });
}
export function debugExecutionEpoch(engine: Engine): number { return scopes.get(engine)?.epoch ?? 0; }
export function invalidateDebugExecution(engine: Engine): void {
    scopes.set(engine, { epoch: debugExecutionEpoch(engine) + 1 });
}
export function isDebugExecutionOwned(engine: Engine): boolean { return !!scopes.get(engine)?.owner; }
