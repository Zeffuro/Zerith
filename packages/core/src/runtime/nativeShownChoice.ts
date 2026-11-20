import type { BaseCommand, ExecutionContext } from '../types';

export type NativeChoiceConfirmation = Readonly<{ outcome: 'aborted' | 'refused' | 'selected'; stage: NativeChoiceStage; stopped: boolean }>;
export type NativeChoiceSelectionControl = Readonly<{ cancel: () => void; current: (phase: ChoicePhase) => boolean; nativeCurrent: () => boolean; stop: () => boolean }>;
export type NativeChoiceStage = 'before-confirm' | 'bindings' | 'callback-error' | 'injected' | 'presentation' | 'renderer' | 'selected-event';
export type NativeShownChoice = Readonly<{ execution: ExecutionContext; options: readonly NativeShownChoiceOption[] }>;
export type NativeShownChoiceOption = Readonly<{ index: number; label: string; labelId?: string }>;
export type NativeShownChoiceSelection = Readonly<{ execution: ExecutionContext; option: NativeShownChoiceOption; outcome: 'aborted' | 'selected'; stage: NativeChoiceStage; stopped: boolean }>;

type ChoicePhase = 'attached' | 'cleared' | 'shown';
type Dispatch = { claimed: boolean; command: BaseCommand; context: ExecutionContext; flow: Flow; handler: Handler; owner: object; proof: FlowProof; source: Guard };
type Flow = { capture: (handler: object, command: BaseCommand, context: ExecutionContext, events: object, cancel: () => void) => FlowProof; source: object };
type FlowProof = { available: Guard; cancel: () => void; cleared: Guard; lifetime: Guard; presentation: Guard; shown: Guard; stop: () => boolean };
type Guard = () => boolean;
type Handler = { current: Guard; events: object; flow: object };
type Shown = {
    announced: boolean; choose: (index: number, control: NativeChoiceSelectionControl) => NativeChoiceConfirmation;
    claimed: boolean;
    dispatch: Dispatch; dto: NativeShownChoice; live: Guard; ready: Guard; rendered: Guard;
    selected: () => number;
};
const flows = new WeakMap<object, Flow>(), handlers = new WeakMap<object, Handler>();
const sources = new WeakMap<object, (command: BaseCommand, context: ExecutionContext) => Guard>(), windows = new WeakMap<object, Dispatch>();
const claims = new WeakMap<object, Dispatch>(), shown = new WeakMap<object, Shown>();
const options = new WeakMap<object, { choice: NativeShownChoice; index: number }>();

export function captureNativeShownChoice(owner: object): NativeShownChoice | undefined {
    const record = shown.get(owner);
    return record && available(record) ? record.dto : undefined;
}

/** owns guards the external session; native choice currentness is checked internally during confirmation. */
export function chooseNativeShownChoiceOption(option: object, owner: object, owns: () => boolean): NativeShownChoiceSelection | undefined {
    const record = shown.get(owner), selected = options.get(option);
    if (!record || !selected || selected.choice !== record.dto || typeof owns !== 'function' || !available(record)) return;
    const ownerCurrent = () => {
        try { return owns(); }
        catch { return false; }
    };
    try {
        if (!ownerCurrent() || !available(record)) return;
        record.claimed = true;
        const { proof } = record.dispatch;
        const nativeCurrent = () => lifetime(record) && proof.cleared();
        const phaseCurrent = (phase: ChoicePhase) => lifetime(record) && proof.available()
            && (phase === 'cleared' ? proof.cleared() : proof.shown() && (phase === 'shown' || record.rendered()));
        const control = {
            cancel: proof.cancel,
            current: (phase: ChoicePhase) => phaseCurrent(phase) && ownerCurrent() && phaseCurrent(phase),
            nativeCurrent,
            stop: () => {
                proof.cancel();
                try { return record.live() && record.dispatch.proof.stop(); }
                catch { return false; }
            },
        };
        const result = record.choose(selected.index, control);
        if (result.outcome === 'refused') { record.claimed = false; return; }
        return Object.freeze({ ...result, execution: record.dto.execution, option: record.dto.options[selected.index], outcome: result.outcome });
    } catch {
        retire(record);
        return;
    }
}

export function claimNativeChoiceExecution(handler: object, command: BaseCommand, context?: ExecutionContext): object | undefined {
    const binding = handlers.get(handler), dispatch = binding && windows.get(binding.flow);
    if (!binding || !dispatch || dispatch.claimed || dispatch.handler !== binding || dispatch.command !== command || dispatch.context !== context
        || !binding.current() || !dispatch.proof.presentation() || !dispatch.source()) return;
    dispatch.claimed = true;
    const claim = Object.freeze({}); claims.set(claim, dispatch);
    return claim;
}

export function dispatchNativeChoice<T>(owner: object, handler: object, command: BaseCommand, context: ExecutionContext, cancel: () => void, invoke: () => T): T {
    const binding = handlers.get(handler), flow = flows.get(owner), previous = windows.get(owner);
    let dispatch: Dispatch | undefined;
    try {
        if (flow && binding?.flow === owner && binding.current()) {
            const source = sources.get(flow.source)?.(command, context);
            if (source?.()) {
                const proof = flow.capture(handler, command, context, binding.events, cancel);
                if (proof.presentation()) dispatch = { claimed: false, command, context, flow, handler: binding, owner, proof, source };
            }
        }
    } catch { /* Unsupported participants keep normal input without author authority. */ }
    if (dispatch) windows.set(owner, dispatch);
    try { return invoke(); }
    finally { if (dispatch && windows.get(owner) === dispatch) { if (previous) windows.set(owner, previous); else windows.delete(owner); } }
}

export function isNativeShownChoiceCurrent(choice: object, owner: object): boolean {
    const record = shown.get(owner);
    return !!record && record.dto === choice && available(record);
}

export function markNativeChoiceShown(owner: object, command: BaseCommand, context: ExecutionContext): void {
    const record = shown.get(owner);
    try {
        if (record && record.dispatch.command === command && record.dispatch.context === context && record.ready() && lifetime(record)
            && record.dispatch.proof.shown()) record.announced = true;
    } catch { if (record) retire(record); }
}

export function publishNativeShownChoice(claim: object | undefined, sourceOptions: readonly { label: string; labelId?: string }[], displayed: readonly { label: string }[], live: Guard, ready: Guard, rendered: Guard,
    selected: () => number, choose: Shown['choose']): (() => void) | undefined {
    const dispatch = claim && claims.get(claim);
    if (!dispatch || !dispatch.proof.presentation() || !dispatch.source() || !dispatch.handler.current() || !ready() || !rendered()) return;
    claims.delete(claim);
    if (sourceOptions.length === 0 || sourceOptions.length > 1024 || displayed.length !== sourceOptions.length) return;
    let characters = 0;
    const original = [...sourceOptions];
    const descriptors: NativeShownChoiceOption[] = [];
    for (const [index, option] of sourceOptions.entries()) {
        const label = displayed[index].label, labelId = option.labelId;
        if (typeof label !== 'string' || label.length > 4096 || (labelId !== undefined && (typeof labelId !== 'string' || labelId.length > 512))
            || (characters += label.length + (labelId?.length ?? 0)) > 64 * 1024) return;
        descriptors.push(Object.freeze({ index, label, ...(labelId === undefined ? {} : { labelId }) }));
    }
    const dto = Object.freeze({ execution: dispatch.context, options: Object.freeze(descriptors) });
    const record: Shown = { announced: false, choose, claimed: false, dispatch, dto, live, ready: () => ready() && rendered() && original.length === sourceOptions.length && original.every((option, index) => sourceOptions[index] === option),
        rendered, selected };
    shown.set(dispatch.owner, record);
    for (const [index, option] of descriptors.entries()) options.set(option, { choice: dto, index });
    return () => retire(record);
}

export function readNativeChoicePresentation(owner: object, context: ExecutionContext): Readonly<{ options: readonly NativeShownChoiceOption[]; selected: number }> | undefined {
    const record = shown.get(owner);
    if (record?.dto.execution !== context || !valid(record, false)) return;
    const selected = record.selected();
    if (Number.isInteger(selected) && selected >= 0 && selected < record.dto.options.length) return { options: record.dto.options, selected };
}

export function registerNativeShownChoiceFlow(owner: object, source: object, capture: Flow['capture']): void {
    if (!flows.has(owner)) flows.set(owner, { capture, source });
}

export function registerNativeShownChoiceHandler(handler: object, flow: object, events: object, current: Guard): void {
    if (!handlers.has(handler)) handlers.set(handler, { current, events, flow });
}

export function registerNativeShownChoiceSource(source: object, capture: (command: BaseCommand, context: ExecutionContext) => Guard): void {
    if (!sources.has(source)) sources.set(source, capture);
}

function available(record: Shown): boolean {
    return valid(record) && record.dispatch.proof.available();
}

function lifetime(record: Shown): boolean {
    try { return record.dispatch.handler.current() && record.live() && record.dispatch.proof.lifetime() && record.dispatch.source(); }
    catch { return false; }
}

function retire(record: Shown): void {
    const { owner } = record.dispatch;
    if (shown.get(owner) === record) shown.delete(owner);
}

function valid(record: Shown, retireStale = true): boolean {
    if (shown.get(record.dispatch.owner) !== record || record.claimed || !record.announced) return false;
    try { if (record.ready() && lifetime(record) && record.dispatch.proof.shown()) return true; } catch { /* A retired native presentation cannot revive. */ }
    if (retireStale) retire(record);
    return false;
}
