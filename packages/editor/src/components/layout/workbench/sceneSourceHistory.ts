import type * as Monaco from 'monaco-editor';

export type SceneSourceHistoryDirection = 'redo' | 'undo';
type HistoryDependencies = {
    canTravel: (direction: SceneSourceHistoryDirection) => boolean;
    owns: () => boolean;
    sync: () => void;
    travel: (direction: SceneSourceHistoryDirection) => Promise<void> | void;
};
type HistoryMethods = Pick<HistoryModel, 'canRedo' | 'canUndo' | 'redo' | 'undo'>;
type HistoryModel = Pick<Monaco.editor.ITextModel, 'canRedo' | 'canUndo' | 'isDisposed' | 'redo' | 'undo'>;
type HistoryOwner = { leases: Lease[]; methods: HistoryMethods; original: HistoryMethods; revoked: boolean };
type Lease = { active: boolean; dependencies: HistoryDependencies };

const owners = new WeakMap<HistoryModel, HistoryOwner>();
const methodNames = ['undo', 'redo', 'canUndo', 'canRedo'] as const;

export function acquireSceneSourceHistory(model: HistoryModel, dependencies: HistoryDependencies): Monaco.IDisposable {
    let owner = owners.get(model);
    if (owner && !ownsMethods(model, owner)) {
        owner.revoked = true;
        const original = readMethods(model);
        for (const name of methodNames) {
            if (original[name] === owner.methods[name]) assignMethod(original, name, owner.original[name]);
        }
        owner = createOwner(model, original);
        owners.set(model, owner);
    } else if (!owner) {
        owner = createOwner(model, readMethods(model));
        owners.set(model, owner);
    }
    const lease: Lease = { active: true, dependencies };
    owner.leases.push(lease);
    const acquired = owner;
    return { dispose: () => {
        if (!lease.active) return;
        lease.active = false;
        acquired.leases = acquired.leases.filter(candidate => candidate !== lease);
        if (acquired.revoked || acquired.leases.length > 0) return;
        acquired.revoked = true;
        for (const name of methodNames) {
            if (model[name] === acquired.methods[name]) assignMethod(model, name, acquired.original[name]);
        }
        if (owners.get(model) === acquired) owners.delete(model);
    } };
}

export function mapSceneSourceHistoryOffset(before: string, after: string, offset: number): number {
    let prefix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
    let suffix = 0;
    while (suffix < before.length - prefix && suffix < after.length - prefix
        && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
    const position = Number.isNaN(offset) ? 0 : Math.trunc(offset);
    const mapped = position < prefix ? position
        : (position >= before.length - suffix ? position + after.length - before.length : after.length - suffix);
    return Math.max(0, Math.min(after.length, mapped));
}

function assignMethod<K extends keyof HistoryMethods>(target: HistoryMethods, name: K, method: HistoryMethods[K]): void {
    target[name] = method;
}

function createOwner(model: HistoryModel, original: HistoryMethods): HistoryOwner {
    const owner: HistoryOwner = { leases: [], methods: {} as HistoryMethods, original, revoked: false };
    const current = () => {
        const lease = owner.leases.at(-1);
        return !owner.revoked && !model.isDisposed() && ownsMethods(model, owner) && lease?.active && lease.dependencies.owns() ? lease : undefined;
    };
    const run = (direction: SceneSourceHistoryDirection): Promise<void> | void => {
        const lease = current();
        if (!lease) return;
        const sync = () => { if (current() === lease) lease.dependencies.sync(); };
        let asynchronous = false;
        try {
            const result = lease.dependencies.travel(direction);
            if (result !== undefined) {
                asynchronous = true;
                return Promise.resolve(result).finally(sync);
            }
        } finally { if (!asynchronous) sync(); }
    };
    owner.methods = {
        canRedo: () => current()?.dependencies.canTravel('redo') ?? false,
        canUndo: () => current()?.dependencies.canTravel('undo') ?? false,
        redo: () => run('redo'),
        undo: () => run('undo'),
    };
    // Native command routes converge on model methods; source history has one authority.
    for (const name of methodNames) assignMethod(model, name, owner.methods[name]);
    return owner;
}

function ownsMethods(model: HistoryModel, owner: HistoryOwner): boolean {
    return methodNames.every(name => model[name] === owner.methods[name]);
}

function readMethods(model: HistoryModel): HistoryMethods {
    return { canRedo: model.canRedo, canUndo: model.canUndo, redo: model.redo, undo: model.undo };
}
