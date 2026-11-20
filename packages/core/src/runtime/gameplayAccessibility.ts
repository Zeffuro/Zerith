import type { Engine } from '../Engine';

import { observeAccessibleChoice, readAccessibleChoice } from './choiceAccessibility';

type GameplayAccessibilityOptions = {
    canActivate?: () => boolean;
    container: HTMLElement;
    focusTarget: HTMLElement;
    openMenu?: () => void;
};

const visibilityEvents = [
    'flow:execution',
    'flow:paused',
    'flow:resumed',
    'flow:scene_entered',
    'presentation:cleared',
    'state:loaded',
] as const;

const focusStyles = `
.zerith-story-controls { position: absolute; inset: 8px 8px auto auto; z-index: 5; pointer-events: none; }
.zerith-story-controls button {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
}
.zerith-story-controls button:focus {
    position: static;
    width: auto;
    height: auto;
    max-width: min(75vw, 26rem);
    overflow: visible;
    clip-path: none;
    white-space: normal;
    border: 2px solid white;
    border-radius: 4px;
    outline: 2px solid black;
    background: #121212;
    color: white;
    padding: 6px 10px;
    font: 1rem system-ui;
    pointer-events: auto;
}
`;

export function installGameplayAccessibility(engine: Engine, options: GameplayAccessibilityOptions) {
    const { canActivate, container, focusTarget, openMenu } = options;
    const document = container.ownerDocument;
    const root = document.createElement('div');
    const style = document.createElement('style');
    const choices = document.createElement('div');
    let choice: ReturnType<typeof readAccessibleChoice>;
    let suspended = false;
    let resumeTarget: HTMLElement | undefined;
    let disposed = false;

    root.className = 'zerith-story-controls';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', 'Story controls');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Choose an option');
    choices.hidden = true;
    style.textContent = focusStyles;
    const button = (label: string, activate: () => void) => {
        const target = document.createElement('button');
        target.type = 'button';
        target.textContent = label;
        target.addEventListener('click', () => { if (available() && !root.hidden) activate(); });
        return target;
    };
    const available = () => !disposed && !suspended && engine.isStarted && !engine.overlay.isOpen && canActivate?.() !== false;
    const currentChoice = () => {
        const handler = engine.getHandler('choice');
        return handler && readAccessibleChoice(handler);
    };
    const advance = button('Continue story', () => {
        if (engine.isPaused || engine.flow.isRestoringPresentation || currentChoice()) return;
        engine.events.emit('input:skip');
        if (available()) engine.events.emit('input:next');
    });

    root.append(style, advance, choices);
    if (openMenu) {
        const menu = button('Game menu', openMenu);
        menu.classList.add('zerith-story-menu');
        menu.setAttribute('aria-label', 'Game menu');
        root.append(menu);
    }
    container.append(root);

    function sync() {
        if (disposed) return;
        const current = currentChoice();
        const active = document.activeElement;
        const actionFocused = active === advance || choices.contains(active);
        root.hidden = suspended || !engine.isStarted;
        advance.inert = engine.isPaused;
        choices.inert = engine.isPaused;
        if (choice !== current) {
            choice = current;
            const previous = [...choices.children];
            const targets = current?.labels.map((label, index) => {
                const target = button(label, () => { if (currentChoice() === current && !engine.isPaused) current.select(index); });
                target.addEventListener('focus', () => { if (available() && currentChoice() === current) current.focus(index); });
                return target;
            }) ?? [];
            if (current) {
                advance.setAttribute('aria-disabled', 'true');
                advance.tabIndex = -1;
                choices.append(...targets);
                choices.hidden = false;
            } else {
                advance.removeAttribute('aria-disabled');
                advance.tabIndex = 0;
            }
            if (actionFocused && !root.hidden && !engine.isPaused) {
                // Move focus while its old control is still in the accessibility tree.
                (targets[0] ?? advance).focus({ preventScroll: true });
            }
            for (const target of previous) target.remove();
            choices.hidden = !current;
        }
    }

    const detach = observeAccessibleChoice(engine.flow, sync);
    const scheduleSync = () => queueMicrotask(sync);
    for (const event of visibilityEvents) engine.events.on(event, scheduleSync);
    sync();
    return {
        dispose() {
            disposed = true;
            detach();
            for (const event of visibilityEvents) engine.events.off(event, scheduleSync);
            root.remove();
        },
        root,
        setSuspended(this: void, value: boolean): boolean {
            if (value === suspended || disposed) return false;
            suspended = value;
            if (value) {
                const active = document.activeElement;
                if (active === focusTarget || root.contains(active)) resumeTarget = active as HTMLElement;
                sync();
                return false;
            }
            sync();
            const next = resumeTarget;
            resumeTarget = undefined;
            if (!next) return false;
            const target = next.isConnected && !root.hidden ? next : focusTarget;
            target.focus({ preventScroll: true });
            return document.activeElement === target;
        },
    };
}
