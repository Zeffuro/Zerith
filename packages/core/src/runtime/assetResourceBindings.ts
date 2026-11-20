type Capture = () => () => boolean;
const owners = new WeakMap<object, Capture>();

export function captureAssetResourceBindings(assets: object, sheets: object): () => boolean {
    const captures = [...new Set([assets, sheets])].flatMap(owner => {
        const capture = owners.get(owner);
        return capture ? [capture()] : [];
    });
    return () => captures.every(current => current());
}

export function captureResourceFields(owner: object, functions: readonly string[]): () => boolean {
    const fields = functions.map(key => [key, Object.getOwnPropertyDescriptor(owner, key)] as const);
    const destroyed = Object.getOwnPropertyDescriptor(owner, 'destroyed');
    const valid = destroyed && Object.hasOwn(destroyed, 'value') && destroyed.value === false && destroyed.writable
        && fields.every(([, descriptor]) => descriptor && Object.hasOwn(descriptor, 'value') && typeof descriptor.value === 'function' && descriptor.writable);
    return () => !!valid && Object.getOwnPropertyDescriptor(owner, 'destroyed')?.value === false && Object.getOwnPropertyDescriptor(owner, 'destroyed')?.writable === destroyed.writable && fields.every(([key, before]) => {
        const after = Object.getOwnPropertyDescriptor(owner, key);
        return after && Object.hasOwn(after, 'value') && after.value === before!.value && after.writable === before!.writable && after.enumerable === before!.enumerable && after.configurable === before!.configurable;
    });
}

export function nativeResourceMethods(prototype: object): (owner: object) => boolean {
    const keys = Reflect.ownKeys(prototype);
    const methods = keys.map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)!] as const);
    return owner => Object.getPrototypeOf(owner) === prototype && Reflect.ownKeys(prototype).length === keys.length && methods.every(([key, expected]) => {
        const current = Object.getOwnPropertyDescriptor(prototype, key);
        return !Object.hasOwn(owner, key) && current && current.value === expected.value && current.get === expected.get && current.set === expected.set
            && current.writable === expected.writable && current.enumerable === expected.enumerable && current.configurable === expected.configurable;
    });
}

export function registerAssetResourceBindings(owner: object, capture: Capture): void {
    if (owners.has(owner)) throw new Error('Asset resource bindings already registered.');
    owners.set(owner, capture);
}
