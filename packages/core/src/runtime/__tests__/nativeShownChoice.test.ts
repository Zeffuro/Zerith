import { Container, Text } from 'pixi.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { IDisplayManager } from '../../interfaces/managers';
import type { Script } from '../../types';

import { CallHandler } from '../../handlers/CallHandler';
import { ChoiceRenderer } from '../../handlers/choice/ChoiceRenderer';
import { ChoiceHandler } from '../../handlers/ChoiceHandler';
import { ForHandler } from '../../handlers/ForHandler';
import { SetHandler } from '../../handlers/SetHandler';
import { EventBus } from '../../managers/EventBus';
import { FlowManager } from '../../managers/FlowManager';
import { SceneManager } from '../../managers/SceneManager';
import { StateManager } from '../../managers/StateManager';
import { readAccessibleChoice } from '../choiceAccessibility';
import { isNativeExecutionRunCurrent, startNativeExecutionRun } from '../executionRun';
import { commitJointModelRestore, prepareJointCheckpointRestore } from '../jointModelRestore';
import { captureNativeShownChoice, chooseNativeShownChoiceOption, isNativeShownChoiceCurrent } from '../nativeShownChoice';

const render = { destroy: undefined as (() => void) | undefined };
const destroyRenderer = Reflect.get<ChoiceRenderer, 'destroy'>(ChoiceRenderer.prototype, 'destroy');

const cleanups: (() => void)[] = [];
let frames: FrameRequestCallback[] = [];
async function fixture(input: { injectUnknown?: boolean; legacy?: boolean; localizeText?: () => string; mode?: 'for' | 'macro' | 'nested'; onMount?: (container: Container) => void } = {}) {
    const events = new EventBus(), logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() }, state = new StateManager(events);
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    const script: Script = [{ options: [
        { commands: [{ key: 'route', type: 'set', value: 'left' }], label: 'Left', labelId: 'left' },
        { commands: [{ key: 'route', type: 'set', value: 'right' }], label: 'Right', labelId: 'right' },
    ], type: 'choice' }, { key: 'tail', type: 'set', value: true }];
    const wrapper: Record<string, Script[number]> = {
        for: { body: [script[0]], from: 0, iterator: 'i', to: 1, type: 'for' },
        macro: { name: 'M', type: 'call' },
        nested: { options: [{ commands: [script[0]], label: 'Enter nested choice' }], type: 'choice' },
    };
    const authored = input.mode ? [wrapper[input.mode], script[1]] : script;
    if (input.legacy) scenes.loadScenes({ A: authored });
    else scenes.loadOwnedContent({ A: authored }, input.mode === 'macro' ? { M: [script[0]] } : {});
    await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const layer = new Container();
    if (input.onMount) layer.on('childAdded', input.onMount);
    const display: IDisplayManager = { canvas: undefined, getLayer: () => layer, height: 600, init: async () => {}, width: 800 };
    const choice = new ChoiceHandler(display, events, flow, {}, { localizeText: input.localizeText });
    flow.registerHandlers([choice, new CallHandler(logger as never, scenes, flow), new ForHandler(flow), new SetHandler(state)]);
    if (input.injectUnknown) flow.injectCommands([script[0]]);
    let run: ReturnType<typeof startNativeExecutionRun>;
    if (input.legacy) flow.start(); else run = startNativeExecutionRun(flow);
    await settle(); cleanups.push(() => { choice.reset(); flow.destroy(); layer.destroy({ children: true }); });
    const labels = () => layer.children[0]?.children.map(button => (button.children[1] as Text).text);
    return { choice, events, flow, labels, layer, logger, run, scenes, state };
}
async function frame() { for (const callback of frames.splice(0)) callback(0); await settle(); }
async function settle() { for (let index = 0; index < 100; index++) await Promise.resolve(); }
beforeEach(() => {
    frames = []; render.destroy = undefined;
    vi.spyOn(ChoiceRenderer.prototype, 'destroy').mockImplementation(function (this: ChoiceRenderer) {
        const callback = render.destroy;
        render.destroy = undefined;
        // eslint-disable-next-line unicorn/no-this-outside-of-class -- Preserve the real renderer receiver.
        destroyRenderer.call(this);
        callback?.();
    });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
});
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('captures cached readonly native shown options and selects the exact second capability once', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    expect(shown).toBeDefined(); expect(shown).toBe(captureNativeShownChoice(h.flow)); expect(Object.isFrozen(shown)).toBe(true); expect(Object.isFrozen(shown.options)).toBe(true);
    expect(shown.options.map(option => option.label)).toEqual(h.labels());
    const result = chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true);
    expect(result).toMatchObject({ option: shown.options[1], outcome: 'selected' });
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)).toBeUndefined(); await frame();
    expect(h.state.get('route')).toBe('right'); expect(h.state.get('tail')).toBe(true);
});

it.each(['stop', 'start', 'replace'] as const)('retires semantic choice actions when the flow changes via %s', async (operation) => {
    const h = await fixture({ localizeText: () => 'Localized route' });
    const choice = readAccessibleChoice(h.choice)!;
    expect(choice.labels).toEqual(['Localized route', 'Localized route']);
    const selected = vi.fn();
    h.events.on('choice:selected', selected);
    if (operation === 'replace') h.flow.registerHandler({ execute: () => {}, type: 'choice' });
    else h.flow[operation]();
    expect(readAccessibleChoice(h.choice)).toBeUndefined();
    choice.select(0);
    expect(selected).not.toHaveBeenCalled();
});

it('rechecks semantic choice ownership after rendering calls retire the flow', async () => {
    const h = await fixture({ legacy: true });
    const selected = vi.fn();
    h.events.on('choice:selected', selected);
    h.layer.once('childRemoved', () => h.flow.stop());
    readAccessibleChoice(h.choice)!.select(0);
    await frame();
    expect(selected).not.toHaveBeenCalled();
    expect(h.state.get('route')).toBeUndefined();
});

it('rejects direct handler execute with another command and the same Flow presentation context', async () => {
    const h = await fixture(), context = h.flow.currentPresentationContext, old = captureNativeShownChoice(h.flow)!;
    void h.choice.execute({ options: [{ label: 'Foreign same-context option' }], type: 'choice' }, context);
    expect(h.flow.currentPresentationContext).toBe(context); expect(h.labels()).toEqual(['Foreign same-context option']);
    expect(captureNativeShownChoice(h.flow)).toBeUndefined(); expect(isNativeShownChoiceCurrent(old, h.flow)).toBe(false);
    expect(chooseNativeShownChoiceOption(old.options[0], h.flow, () => true)).toBeUndefined();
});

it('rejects a direct same-command execution outside the native Flow invocation window', async () => {
    const h = await fixture(), original = h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })![0];
    void h.choice.execute(original as Parameters<ChoiceHandler['execute']>[0], h.flow.currentPresentationContext);
    expect(captureNativeShownChoice(h.flow)).toBeUndefined();
});

it('does not infer authority from fake shown events or structural option copies', async () => {
    const foreign = await fixture(), h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    expect(chooseNativeShownChoiceOption({ ...shown.options[0] }, h.flow, () => true)).toBeUndefined();
    expect(chooseNativeShownChoiceOption(shown.options[0], foreign.flow, () => true)).toBeUndefined();
    h.choice.reset(); h.events.emit('choice:shown', 2); expect(captureNativeShownChoice(h.flow)).toBeUndefined();
});

it('refuses a previously issued option after the mounted choice has been destroyed', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    h.layer.children[0].destroy({ children: true });
    expect(captureNativeShownChoice(h.flow)).toBeUndefined();
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)).toBeUndefined();
    expect(h.state.get('route')).toBeUndefined();
});

it('refuses options when the UI layer is hidden', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    h.layer.visible = false;
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)).toBeUndefined();
    expect(h.state.get('route')).toBeUndefined();
});

it('does not certify a same-count button replacement during synchronous renderer attachment', async () => {
    const h = await fixture({ onMount: container => {
        container.removeChildAt(1).destroy({ children: true });
        container.addChild(new Container({ eventMode: 'none' }));
    } });
    expect(h.layer.children[0].children).toHaveLength(2);
    expect(captureNativeShownChoice(h.flow)).toBeUndefined();
});

it('retires authority when the text of the rendered option has changed', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    (h.layer.children[0].children[1].children[1] as Text).text = 'Replacement option';
    expect(captureNativeShownChoice(h.flow)).toBeUndefined();
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)).toBeUndefined();
});

it.each(['reset', 'source', 'navigate', 'new-run', 'normal-confirm'] as const)('%s retires a formerly shown option capability', async operation => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    if (operation === 'reset') h.choice.reset();
    if (operation === 'source') h.scenes.addScene('A', []);
    if (operation === 'navigate') await h.scenes.jumpToScene('A');
    if (operation === 'new-run') startNativeExecutionRun(h.flow);
    if (operation === 'normal-confirm') h.events.emit('input:choose', 0);
    expect(isNativeShownChoiceCurrent(shown, h.flow)).toBe(false);
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)).toBeUndefined();
});

it('preserves ordinary input behavior without acquiring an author capability', async () => {
    const h = await fixture(); h.events.emit('input:choose', 1); await frame();
    expect(h.state.get('route')).toBe('right'); expect(h.state.get('tail')).toBe(true);
});

it('a false caller guard causes no confirmation or choice event', async () => {
    const h = await fixture(), selected = vi.fn(), shown = captureNativeShownChoice(h.flow)!; h.events.on('choice:selected', selected);
    expect(chooseNativeShownChoiceOption(shown.options[0], h.flow, () => false)).toBeUndefined();
    expect(isNativeShownChoiceCurrent(shown, h.flow)).toBe(true); expect(selected).not.toHaveBeenCalled(); expect(h.state.get('tail')).toBeUndefined();
});

it('a synchronous normal confirmation in the owner guard cannot be attributed to the forced option', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    let checks = 0;
    const result = chooseNativeShownChoiceOption(shown.options[1], h.flow, () => {
        if (++checks === 2) h.events.emit('input:confirm');
        return true;
    });
    expect(result).toBeUndefined();
    await frame();
    expect(h.state.get('route')).toBe('left');
});

it.each(['cursor', 'presentation'] as const)('refuses before confirming when the owner guard changes the %s', async cause => {
    const h = await fixture(), selected = vi.fn(), shown = captureNativeShownChoice(h.flow)!;
    h.events.on('choice:selected', selected);
    let checks = 0;
    const result = chooseNativeShownChoiceOption(shown.options[1], h.flow, () => {
        if (++checks === 2) {
            if (cause === 'cursor') h.scenes.currentIndex = 0;
            else h.flow.completePresentation('choice');
        }
        return true;
    });
    expect(result).toBeUndefined();
    await frame();
    expect(selected).not.toHaveBeenCalled();
    expect(h.state.get('route')).toBeUndefined();
});

it('keeps a suspended presentation unavailable until the suspension is released', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    const release = h.flow.acquireSuspension();
    expect(captureNativeShownChoice(h.flow)).toBeUndefined();
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)).toBeUndefined();
    release();
    expect(captureNativeShownChoice(h.flow)).toBe(shown);
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)?.outcome).toBe('selected');
    await frame();
    expect(h.state.get('route')).toBe('right');
});

it('issues fresh capabilities for the quiet replay of an owned choice', async () => {
    const h = await fixture(), first = captureNativeShownChoice(h.flow)!;
    const checkpoint = h.flow.captureContinuationCheckpoint();
    h.events.emit('input:choose', 0);
    await frame();
    const plan = await prepareJointCheckpointRestore(h.scenes, h.flow, checkpoint);
    commitJointModelRestore(h.scenes, h.flow, plan);
    startNativeExecutionRun(h.flow);
    await settle();
    expect(h.flow.isRestoringPresentation).toBe(true);
    const restored = captureNativeShownChoice(h.flow)!;
    expect(restored).toBeDefined();
    expect(restored).not.toBe(first);
    expect(chooseNativeShownChoiceOption(first.options[1], h.flow, () => true)).toBeUndefined();
    expect(chooseNativeShownChoiceOption(restored.options[1], h.flow, () => true)?.outcome).toBe('selected');
    await frame();
    expect(h.state.get('route')).toBe('right');
});

it('losing caller ownership during renderer cleanup stops only the captured old run and records the partial outcome', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!; let owner = true;
    render.destroy = () => { owner = false; };
    const result = chooseNativeShownChoiceOption(shown.options[0], h.flow, () => owner); await frame();
    expect(result).toMatchObject({ outcome: 'aborted', stage: 'renderer', stopped: true });
    expect(h.flow.isStarted).toBe(false); expect(h.state.get('route')).toBeUndefined(); expect(h.state.get('tail')).toBeUndefined();
});

it('renderer cleanup starting a newer native run cannot inject the old branch or stop/resume the newer run', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    let newer: ReturnType<typeof startNativeExecutionRun>;
    render.destroy = () => { newer = startNativeExecutionRun(h.flow); };
    const result = chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true); await frame();
    expect(result).toMatchObject({ outcome: 'aborted', stage: 'renderer', stopped: false });
    expect(isNativeExecutionRunCurrent(newer!, h.flow)).toBe(true);
    expect(h.state.get('route')).toBeUndefined(); expect(h.state.get('tail')).toBeUndefined();
});

it('does not allow an aborted choice pump to advance after the handler lifetime is retired', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    h.events.on('choice:selected', () => h.flow.resetHandlers());
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)).toMatchObject({ outcome: 'aborted', stage: 'selected-event', stopped: false });
    await frame();
    expect(h.state.get('route')).toBeUndefined(); expect(h.state.get('tail')).toBeUndefined();
});

it('refuses to call a source reader installed during confirmation before old branch injection', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    const original = h.scenes.getOwnedContent.bind(h.scenes);
    const read = vi.fn(() => { startNativeExecutionRun(h.flow); return original(); });
    h.events.on('choice:selected', () => { h.scenes.getOwnedContent = read; });
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)).toMatchObject({ outcome: 'aborted', stage: 'selected-event', stopped: true });
    await frame();
    expect(read).not.toHaveBeenCalled();
    expect(h.state.get('route')).toBeUndefined(); expect(h.state.get('tail')).toBeUndefined();
});

it('a selected-event owner change returns an explicit partial outcome before injecting option commands', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!; let owner = true;
    h.events.on('choice:selected', () => { owner = false; });
    const result = chooseNativeShownChoiceOption(shown.options[0], h.flow, () => owner); await frame();
    expect(result).toMatchObject({ outcome: 'aborted', stage: 'selected-event', stopped: true });
    expect(h.state.get('route')).toBeUndefined(); expect(h.state.get('tail')).toBeUndefined();
});

it('selected-event source replacement stops the exact old run without injecting the obsolete branch', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    h.events.on('choice:selected', () => h.scenes.addScene('A', [{ key: 'replacement', type: 'set', value: true }]));
    const result = chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true); await frame();
    expect(result).toMatchObject({ outcome: 'aborted', stage: 'selected-event', stopped: true });
    expect(h.flow.isStarted).toBe(false); expect(h.state.get('route')).toBeUndefined(); expect(h.state.get('tail')).toBeUndefined();
    expect(h.scenes.readAuthoredUnit({ kind: 'scene', name: 'A' })).toEqual([{ key: 'replacement', type: 'set', value: true }]);
});

it('metadata bounds refuse author capabilities without changing ordinary native choice input', async () => {
    const h = await fixture({ localizeText: () => 'x'.repeat(4097) });
    expect(captureNativeShownChoice(h.flow)).toBeUndefined(); h.events.emit('input:choose', 1); await frame();
    expect(h.state.get('route')).toBe('right'); expect(h.state.get('tail')).toBe(true);
});

it('a native Flow with a replaced injection method does not grant author choice authority', async () => {
    const h = await fixture(), shown = captureNativeShownChoice(h.flow)!;
    const replacement = vi.spyOn(h.flow, 'injectCommands').mockImplementation(() => {});
    expect(isNativeShownChoiceCurrent(shown, h.flow)).toBe(false);
    expect(chooseNativeShownChoiceOption(shown.options[0], h.flow, () => true)).toBeUndefined(); expect(replacement).not.toHaveBeenCalled();
    replacement.mockRestore();
});

it('an earlier loop occurrence cannot choose a later identical shown choice', async () => {
    const h = await fixture({ mode: 'for' }), first = captureNativeShownChoice(h.flow)!;
    expect(first.execution.provenance.iterations.at(-1)?.value).toBe(0);
    expect(chooseNativeShownChoiceOption(first.options[1], h.flow, () => true)?.outcome).toBe('selected'); await frame();
    const second = captureNativeShownChoice(h.flow)!; expect(second).toBeDefined(); expect(second).not.toBe(first);
    expect(second.execution.provenance.iterations.at(-1)?.value).toBe(1);
    expect(second.options.map(option => option.label)).toEqual(first.options.map(option => option.label));
    expect(chooseNativeShownChoiceOption(first.options[0], h.flow, () => true)).toBeUndefined();
    expect(chooseNativeShownChoiceOption(second.options[0], h.flow, () => true)?.outcome).toBe('selected'); await frame();
    expect(h.state.get('route')).toBe('left'); expect(h.state.get('tail')).toBe(true);
});

it('unknown injected choices retain ordinary input without receiving authored choice authority', async () => {
    const h = await fixture({ injectUnknown: true }); expect(captureNativeShownChoice(h.flow)).toBeUndefined();
    h.events.emit('input:choose', 1); await frame(); expect(h.state.get('route')).toBe('right');
    expect(captureNativeShownChoice(h.flow)?.execution.provenance.origin.kind).toBe('authored');
});

it.each(['macro', 'nested'] as const)('authenticates the actual owned child command in a %s choice', async mode => {
    const h = await fixture({ mode });
    if (mode === 'nested') {
        const outer = captureNativeShownChoice(h.flow)!;
        expect(chooseNativeShownChoiceOption(outer.options[0], h.flow, () => true)?.outcome).toBe('selected'); await frame();
    }
    const shown = captureNativeShownChoice(h.flow)!; expect(shown).toBeDefined();
    expect(shown.execution.provenance.origin).toMatchObject({ address: { path: mode === 'macro' ? [0] : [0, 'options', 0, 'commands', 0], unit: { kind: mode === 'macro' ? 'macro' : 'scene', name: mode === 'macro' ? 'M' : 'A' } }, kind: 'authored' });
    expect(chooseNativeShownChoiceOption(shown.options[1], h.flow, () => true)?.outcome).toBe('selected'); await frame();
    expect(h.state.get('route')).toBe('right'); expect(h.state.get('tail')).toBe(true);
});

it('legacy mutable choices explicitly lack author authority while retaining ordinary choice input', async () => {
    const h = await fixture({ legacy: true }); expect(h.labels()).toEqual(['Left', 'Right']);
    expect(captureNativeShownChoice(h.flow)).toBeUndefined(); h.events.emit('input:choose', 1); await frame();
    expect(h.state.get('route')).toBe('right'); expect(h.state.get('tail')).toBe(true);
});
