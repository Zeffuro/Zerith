import type { IDisplayManager, IEventBus, IFlowManager, NavigationDirection } from '../interfaces/managers';
import type { NativeChoiceConfirmation, NativeChoiceSelectionControl, NativeChoiceStage } from '../runtime/nativeShownChoice';
import type { PresentationAccessibility } from '../runtime/presentationAccessibility';
import type { PresentationResources, PresentationTextResolver } from '../runtime/presentationLocalization';
import type { BaseCommand, CommandHandler, ExecutionContext } from '../types';
import type { ChoiceBounds } from './choice/ChoiceRenderer';

import { setAccessibleChoice } from '../runtime/choiceAccessibility';
import { injectChildren } from '../runtime/commandProvenance';
import { captureNativeExecutionRunIdentity } from '../runtime/executionRun';
import { captureRestoreFields } from '../runtime/jointRestoreGuards';
import { claimNativeChoiceExecution, publishNativeShownChoice, registerNativeShownChoiceHandler } from '../runtime/nativeShownChoice';
import { presentationExecutionSignal } from '../runtime/presentationExecution';
import { registerPresentationRestoreOwner } from '../runtime/presentationRestoreOwnership';
import { takeReproducerRender } from '../runtime/reproducerRender';
import { captureChoiceRendering, type ChoiceConfig, ChoiceRenderer } from './choice/ChoiceRenderer';

export interface ChoiceCommand extends BaseCommand {
    options: ChoiceOption[];
    type: 'choice';
}

export interface ChoiceOption {
    commands?: BaseCommand[];
    label: string;
    labelId?: string;
}


export class ChoiceHandler implements CommandHandler<ChoiceCommand> {
    static #nativeReset = Object.getOwnPropertyDescriptor(ChoiceHandler.prototype, 'reset')!.value as ChoiceHandler['reset'];
    public autoNext = true;
    public type = 'choice' as const;
    #epoch = 0;
    #retireAuthorChoice?: () => void;
    private activeResolve: (() => void) | undefined;
    private readonly events: IEventBus;
    private readonly flow: IFlowManager;
    private onChoose: ((index: number) => void) | undefined;
    private onConfirm: (() => void) | undefined;
    private onNavigate: ((direction: NavigationDirection) => void) | undefined;
    private readonly presentation: { interpolate?: (text: string) => string; localizeText?: PresentationTextResolver; resources?: PresentationResources };
    private readonly renderer: ChoiceRenderer;

    constructor(
        display: IDisplayManager,
        events: IEventBus,
        flow: IFlowManager,
        config: ChoiceConfig = {},
        presentation: { accessibility?: PresentationAccessibility; interpolate?: (text: string) => string; localizeText?: PresentationTextResolver; onBounds?: (bounds?: ChoiceBounds) => void; resources?: PresentationResources } = {},
    ) {
        this.events = events;
        this.flow = flow;
        this.presentation = presentation;
        const resolvedConfig: Required<ChoiceConfig> = {
            backgroundAlpha: 0.8,
            backgroundColor: 0x00_00_00,
            borderColor: 0xFF_FF_FF,
            borderWidth: 2,
            selectedBackgroundAlpha: 0.95,
            selectedBackgroundColor: 0x33_33_99,
            selectedBorderColor: 0xFF_AA_AA,
            textStyle: {},
            ...config
        };
        this.renderer = new ChoiceRenderer(display, resolvedConfig, presentation.accessibility, presentation.onBounds);
        if (new.target === ChoiceHandler) registerPresentationRestoreOwner(this, { capture: () => {
            const epoch = this.#epoch;
            const fields = captureRestoreFields(this, ['activeResolve', 'events', 'execute', 'flow', 'renderer', 'onChoose', 'onConfirm', 'onNavigate']);
            return { current: () => fields() && this.#epoch === epoch, retire: () => { this.#epoch++; this.#releaseAuthorChoice(); setAccessibleChoice(this.flow, this); } };
        } });
        if (new.target === ChoiceHandler) {
            const fields = captureRestoreFields(this, ['events', 'execute', 'flow', 'renderer']);
            registerNativeShownChoiceHandler(this, this.flow, this.events, () => fields() && Object.getPrototypeOf(this) === ChoiceHandler.prototype
                && !Object.hasOwn(this, 'reset') && Object.getOwnPropertyDescriptor(ChoiceHandler.prototype, 'reset')?.value === ChoiceHandler.#nativeReset);
        }
    }

    public destroy(): void {
        this.reset();
    }

    execute = (command: ChoiceCommand, context?: ExecutionContext): Promise<void> => {
        const authorClaim = claimNativeChoiceExecution(this, command, context);
        const render = takeReproducerRender(context);
        const signal = presentationExecutionSignal(context);
        const runCurrent = captureNativeExecutionRunIdentity(this.flow);
        return new Promise((resolve) => {
            this.reset();
            this.activeResolve = resolve;
            const epoch = this.#epoch;
            const current = () => this.#epoch === epoch && this.activeResolve === resolve;

            const displayedOptions = command.options.map((option, index) => {
                if (!current()) return { label: option.label };
                if (render?.kind === 'choice') return { label: render.labels[index] };
                const localized = this.presentation.localizeText?.({ kind: 'choice-option', lineId: option.labelId, optionIndex: index, source: option.label }, context) ?? option.label;
                if (!current()) return { label: option.label };
                return { label: this.presentation.interpolate?.(localized) ?? localized };
            });
            if (!current()) { resolve(); return; }
            let selectedIndex = render?.kind === 'choice' ? render.selected : 0;

            const updateSelection = (newIndex: number) => {
                if (!current()) return;
                if (newIndex < 0) newIndex = command.options.length - 1;
                if (newIndex >= command.options.length) newIndex = 0;
                if (newIndex === selectedIndex) return;
                selectedIndex = newIndex;
                this.renderer.setSelected(selectedIndex);
            };

            let confirmed = false;
            const accessibleCurrent = () => current() && !signal?.aborted && runCurrent?.() !== false;
            const confirmSelection = (index = selectedIndex, control?: NativeChoiceSelectionControl, accessible = false): NativeChoiceConfirmation => {
                const ready = accessible ? accessibleCurrent : current;
                const valid = (phase: Parameters<NativeChoiceSelectionControl['current']>[0]) => ready() && (!control || control.current(phase)) && ready();
                const abort = (stage: NativeChoiceStage): NativeChoiceConfirmation => {
                    const stopped = control?.stop() === true;
                    if (current()) this.activeResolve = undefined;
                    resolve();
                    return { outcome: 'aborted', stage, stopped };
                };
                if (confirmed || !valid('attached') || confirmed) return { outcome: 'refused', stage: 'before-confirm', stopped: false };
                confirmed = true;
                this.#releaseAuthorChoice();
                setAccessibleChoice(this.flow, this);
                this.clearChoiceBindings();
                if ((control || accessible) && !valid('attached')) return abort('bindings');
                this.renderer.destroy();
                if (!valid('shown')) return abort('renderer');

                const option = command.options[index];
                this.flow.completePresentation?.('choice');
                if (!valid('cleared')) return abort('presentation');
                this.events.emit('choice:selected', index, displayedOptions[index].label);
                if (!valid('cleared')) return abort('selected-event');
                if (option.commands) {
                    injectChildren(this.flow, option.commands, context, ['options', index, 'commands']);
                }
                if (control && !control.nativeCurrent()) return abort('injected');
                requestAnimationFrame(() => {
                    if (ready() && (!control || control.nativeCurrent())) {
                        this.flow.consumeSkip();
                    } else control?.cancel();
                    if (current()) this.activeResolve = undefined;
                    resolve();
                });
                return { outcome: 'selected', stage: 'injected', stopped: false };
            };

            if (this.presentation.resources) this.renderer.setFontFamily(this.presentation.resources.font()?.renderFamily);
            const container = this.renderer.create(
                displayedOptions,
                (index) => updateSelection(index),
                (index) => { confirmSelection(index); },
            );
            if (!current()) { resolve(); return; }
            this.renderer.setSelected(selectedIndex);

            // Subscribe to InputManager events
            this.onNavigate = (direction: NavigationDirection) => {
                if (direction === 'up') updateSelection(selectedIndex - 1);
                if (direction === 'down') updateSelection(selectedIndex + 1);
            };

            this.onConfirm = () => {
                confirmSelection();
            };

            this.events.on('input:navigate', this.onNavigate);
            this.events.on('input:confirm', this.onConfirm);
            this.onChoose = (index) => {
                if (!current()) return;
                if (!Number.isInteger(index) || index < 0 || index >= command.options.length) return;
                confirmSelection(index);
            };
            this.events.on('input:choose', this.onChoose);
            const rendered = authorClaim && captureChoiceRendering(container);
            if (rendered) {
                const sourceOptions = command.options;
                this.#retireAuthorChoice = publishNativeShownChoice(authorClaim, sourceOptions, displayedOptions, current, () => current() && !confirmed && command.options === sourceOptions, rendered, () => selectedIndex,
                (index, control) => {
                    try {
                        return confirmSelection(index, control);
                    } catch {
                        if (!confirmed) return { outcome: 'refused', stage: 'before-confirm', stopped: false };
                        const stopped = control.stop();
                        if (current()) this.activeResolve = undefined;
                        resolve();
                        return { outcome: 'aborted', stage: 'callback-error', stopped };
                    }
                });
            }
            const choiceCurrent = () => accessibleCurrent() && !confirmed && (rendered || captureChoiceRendering(container))?.() === true;
            setAccessibleChoice(this.flow, this, {
                current: choiceCurrent,
                focus: index => { if (choiceCurrent()) updateSelection(index); },
                labels: displayedOptions.map(({ label }) => label),
                select: index => { if (choiceCurrent()) confirmSelection(index, undefined, true); },
            }, signal);
            this.events.emit('choice:shown', command.options.length);
        });
    };

    public reset(): void {
        this.#epoch++;
        this.#releaseAuthorChoice();
        setAccessibleChoice(this.flow, this);
        const resolve = this.activeResolve;
        this.activeResolve = undefined;
        this.clearChoiceBindings();
        this.renderer.destroy();
        resolve?.();
    }

    #releaseAuthorChoice(): void {
        this.#retireAuthorChoice?.();
        this.#retireAuthorChoice = undefined;
    }

    private clearChoiceBindings(): void {
        if (this.onChoose) {
            this.events.off('input:choose', this.onChoose);
            this.onChoose = undefined;
        }
        if (this.onNavigate) {
            this.events.off('input:navigate', this.onNavigate);
            this.onNavigate = undefined;
        }
        if (this.onConfirm) {
            this.events.off('input:confirm', this.onConfirm);
            this.onConfirm = undefined;
        }
    }
}
