import { captureAssetResourceBindings } from './assetResourceBindings';
import { captureEngineEnvironmentData } from './engineEnvironmentData';
import { captureRestoreFields } from './jointRestoreGuards';
import { captureJointFlowHandlers } from './jointRestoreRegistry';
import { capturePresentationRestoreOwners, isPresentationRestoreCurrent, retirePresentationRestoreOwners } from './presentationRestoreOwnership';

type Owner = { presentations: object; root: () => boolean };
type Registration = { current: () => boolean; fields: readonly string[] };
const engines = new WeakMap<object, Registration>();
const captures = new WeakMap<object, Owner>();

export function captureEngineCheckpointEnvironment(engine: object): Readonly<{ current: () => boolean }> {
    const registration = engines.get(engine);
    if (!registration) throw new Error('This Engine does not support owned narrative restoration.');
    if (!registration.current()) throw new Error('Engine implementation bindings changed.');
    if (Object.getOwnPropertyDescriptor(engine, 'destroyed')?.value !== false) throw new Error('A destroyed Engine cannot capture checkpoint state.');
    const fields = captureRestoreFields(engine, registration.fields.filter(key => key !== 'saveLoadSequence' && key !== 'checkpointHistory'));
    const flow = Object.getOwnPropertyDescriptor(engine, 'flow')?.value as object | undefined;
    const flowFields = flow ? captureRestoreFields(flow, ['handlers', 'handlerRevision']) : () => true;
    const handlers = flow ? captureJointFlowHandlers(flow) : [];
    const handlerBindings = () => {
        if (!flowFields()) return false;
        const actual = flow ? captureJointFlowHandlers(flow) : [];
        return actual.length === handlers.length && handlers.every(([type, handler], index) => actual[index][0] === type && actual[index][1] === handler);
    };
    const data = captureEngineEnvironmentData(engine);
    return Object.freeze({ current: () => registration.current() && fields() && handlerBindings() && data() && fields() && handlerBindings() && registration.current() });
}

export function captureEngineRestoreOwner(engine: object): object {
    const registration = engines.get(engine);
    if (!registration) throw new Error('This Engine does not support owned narrative restoration.');
    if (!registration.current()) throw new Error('Engine implementation bindings changed.');
    if (Object.getOwnPropertyDescriptor(engine, 'destroyed')?.value !== false) throw new Error('A destroyed Engine cannot restore narrative state.');
    const fields = captureRestoreFields(engine, registration.fields);
    const flow = Object.getOwnPropertyDescriptor(engine, 'flow')?.value as unknown;
    const audio = Object.getOwnPropertyDescriptor(engine, 'audio')?.value as unknown;
    const assets = Object.getOwnPropertyDescriptor(engine, 'assets')?.value as unknown;
    const sheets = Object.getOwnPropertyDescriptor(engine, 'spritesheets')?.value as unknown;
    const resources = assets && typeof assets === 'object' && sheets && typeof sheets === 'object' ? captureAssetResourceBindings(assets, sheets) : () => true;
    const participants = flow && typeof flow === 'object' ? captureJointFlowHandlers(flow).map(([, handler]) => handler) : [];
    const presentations = capturePresentationRestoreOwners([...participants, ...(audio && typeof audio === 'object' ? [audio] : [])]);
    const data = captureEngineEnvironmentData(engine);
    const token = Object.freeze({});
    captures.set(token, { presentations, root: () => {
        try { return registration.current() && fields() && resources() && data() && fields() && resources() && registration.current(); }
        catch { return false; }
    } });
    return token;
}

export function captureNativeRestoreIdentity(engine: object): (() => boolean) | undefined {
    const registration = engines.get(engine);
    if (!registration?.current() || Object.getOwnPropertyDescriptor(engine, 'destroyed')?.value !== false) return;
    const fields = captureRestoreFields(engine, ['destroyed', 'saveLoadSequence']);
    return () => registration.current() && fields();
}

export function isEngineRestoreOwnerCurrent(token: object): boolean {
    const owner = captures.get(token);
    return !!owner && owner.root() && isPresentationRestoreCurrent(owner.presentations) && owner.root();
}

export function isEngineRestoreRootCurrent(token: object): boolean { return captures.get(token)?.root() === true; }

export function registerEngineRestoreOwner(engine: object, fields: readonly string[]): void {
    if (engines.has(engine)) throw new Error('Engine restore ownership already exists.');
    const prototype = Object.getPrototypeOf(engine) as object;
    const keys = Reflect.ownKeys(prototype);
    const descriptors = keys.map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)!] as const);
    const current = () => Object.getPrototypeOf(engine) === prototype && Reflect.ownKeys(prototype).length === keys.length
        && descriptors.every(([key, before]) => {
            const after = Object.getOwnPropertyDescriptor(prototype, key);
            return !Object.hasOwn(engine, key) && after && after.value === before.value && after.get === before.get && after.set === before.set;
        });
    engines.set(engine, { current, fields: Object.freeze([...fields]) });
}

export function retireEngineRestorePresentations(token: object): void {
    const owner = captures.get(token);
    if (!owner) throw new Error('Engine restore owner is foreign.');
    retirePresentationRestoreOwners(owner.presentations);
}

