const operations = new WeakMap<object, AbortController>();

export function beginEngineRestore(engine: object): AbortController {
    const previous = operations.get(engine);
    const controller = new AbortController();
    operations.set(engine, controller);
    previous?.abort();
    return controller;
}

export function cancelEngineRestore(engine: object): void {
    const previous = operations.get(engine);
    operations.delete(engine);
    previous?.abort();
}

export function finishEngineRestore(engine: object, controller: AbortController): void {
    if (operations.get(engine) === controller) operations.delete(engine);
}

export function hasActiveEngineRestore(engine: object): boolean { return operations.has(engine); }
