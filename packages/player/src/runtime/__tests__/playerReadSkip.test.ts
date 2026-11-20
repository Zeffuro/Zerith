import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installPlayerReadSkip } from '../playerReadSkip';

class FormElement {
    closest() { return this; }
}

function key(type: string, value: string, extra: Record<string, unknown> = {}) {
    const event = new Event(type, { cancelable: true });
    for (const [name, property] of Object.entries({ key: value, repeat: false, ...extra })) Object.defineProperty(event, name, { value: property });
    globalThis.dispatchEvent(event);
    return event;
}

describe('player read-skip shortcut lifetime', () => {
    let documentEvents: EventTarget;
    beforeEach(() => {
        const events = new EventTarget();
        documentEvents = new EventTarget();
        vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
        vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events));
        vi.stubGlobal('dispatchEvent', events.dispatchEvent.bind(events));
        vi.stubGlobal('document', documentEvents);
        vi.stubGlobal('Element', FormElement);
    });
    afterEach(() => vi.unstubAllGlobals());

    it('captures the selected policy once per press and stops on release/disposal', () => {
        const setSkipping = vi.fn();
        const dispose = installPlayerReadSkip({ getMode: () => 'read', isEnabled: () => true, setSkipping });
        expect(key('keydown', 'Control').defaultPrevented).toBe(true);
        key('keydown', 'Control', { repeat: true });
        expect(setSkipping.mock.calls).toEqual([['read']]);
        key('keyup', 'Control');
        expect(setSkipping.mock.calls).toEqual([['read'], [undefined]]);
        key('keydown', 'Control');
        key('keydown', 'Escape', { ctrlKey: true });
        expect(setSkipping.mock.calls.at(-1)).toEqual([undefined]);
        dispose();
        const count = setSkipping.mock.calls.length;
        key('keydown', 'Control');
        expect(setSkipping).toHaveBeenCalledTimes(count);
    });

    it('ignores menus, form targets and prevented or modified shortcuts', () => {
        const setSkipping = vi.fn();
        let enabled = false;
        const dispose = installPlayerReadSkip({ getMode: () => 'all', isEnabled: () => enabled, setSkipping });
        key('keydown', 'Control');
        enabled = true;
        key('keydown', 'Control', { target: new FormElement() });
        key('keydown', 'Control', { altKey: true });
        key('keydown', 'Control', { metaKey: true });
        key('keydown', 'x');
        expect(setSkipping).not.toHaveBeenCalled();
        dispose();
    });

    it('stops held skipping when focus enters a form, the page hides or loses focus', () => {
        const setSkipping = vi.fn();
        const dispose = installPlayerReadSkip({ getMode: () => 'all', isEnabled: () => true, setSkipping });
        key('keydown', 'Control');
        const focus = new Event('focusin');
        Object.defineProperty(focus, 'target', { value: new FormElement() });
        documentEvents.dispatchEvent(focus);
        expect(setSkipping.mock.calls.at(-1)).toEqual([undefined]);
        key('keydown', 'Control');
        globalThis.dispatchEvent(new Event('blur'));
        expect(setSkipping.mock.calls.at(-1)).toEqual([undefined]);
        key('keydown', 'Control');
        Object.defineProperty(documentEvents, 'hidden', { value: true });
        documentEvents.dispatchEvent(new Event('visibilitychange'));
        expect(setSkipping.mock.calls.at(-1)).toEqual([undefined]);
        dispose();
    });
});
