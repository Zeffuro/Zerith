import { type EngineConfig, TOUCH_HOLD_MS, trackTouch } from '@zeffuro/zerith-core';

import { focusable, moveFocus } from './playerShellDom';

const RANGE_KEYS = new Set(['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp']);

export function installPlayerShellInput(options: {
    back: () => void;
    canAdvanceTouch: () => boolean;
    canvas: HTMLCanvasElement;
    gameplayControls?: HTMLElement;
    input: EngineConfig['input'];
    isBusy: () => boolean;
    isOpen: () => boolean;
    load: () => void;
    next: () => void;
    open: () => void;
    root: HTMLElement;
    save: () => void;
    touchStage?: HTMLElement | null;
}): () => void {
    const { back, canAdvanceTouch, canvas, gameplayControls, input, isBusy, isOpen, next, open, root, touchStage } = options;
    const consumed = new Set<string>();
    const menuKey = input?.menuKey ?? 'Escape';
    const backKeys = input?.backKeys ?? ['Escape'];
    const confirmKeys = input?.confirmKeys ?? ['Enter', ' '];
    const upKeys = input?.navigateUpKeys ?? ['ArrowUp', 'w', 'W'];
    const downKeys = input?.navigateDownKeys ?? ['ArrowDown', 's', 'S'];
    const onKeyDown = (event: KeyboardEvent) => {
        if (consumed.has(event.key)) { event.preventDefault(); event.stopImmediatePropagation(); return; }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.target as HTMLElement | null;
        if (!isOpen()) {
            if (gameplayControls) {
                if (target !== canvas && !gameplayControls.contains(target)) return;
            } else if (target?.closest('input, textarea, select, button, [contenteditable="true"]')) return;
            if (target?.closest('details') && (RANGE_KEYS.has(event.key) || [' ', 'Enter', 'Tab'].includes(event.key))) return;
            if (event.key === menuKey) {
                event.preventDefault();
                event.stopImmediatePropagation();
                consumed.add(event.key);
                if (!event.repeat) open();
            } else if (event.key.toLowerCase() === (input?.saveKey ?? 's').toLowerCase()
                || event.key.toLowerCase() === (input?.loadKey ?? 'l').toLowerCase()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                consumed.add(event.key);
                if (!event.repeat) {
                    if (event.key.toLowerCase() === (input?.saveKey ?? 's').toLowerCase()) options.save();
                    else options.load();
                }
            }
            return;
        }
        event.stopImmediatePropagation();
        if (isBusy()) { event.preventDefault(); return; }
        if (target instanceof HTMLSelectElement && (RANGE_KEYS.has(event.key) || event.key.length === 1 || event.key === 'Enter')) return;
        if (target instanceof HTMLInputElement
            && ((target.type === 'range' && RANGE_KEYS.has(event.key)) || (target.type === 'checkbox' && event.key === ' '))) return;
        if (event.key === menuKey || backKeys.includes(event.key)) {
            event.preventDefault();
            consumed.add(event.key);
            if (!event.repeat) back();
        } else if (confirmKeys.includes(event.key)) {
            event.preventDefault();
            consumed.add(event.key);
            if (!event.repeat) (document.activeElement as HTMLElement | null)?.click();
        } else if (upKeys.includes(event.key) || downKeys.includes(event.key)) {
            event.preventDefault();
            moveFocus(root, upKeys.includes(event.key) ? -1 : 1);
        } else if (event.key === 'Tab') {
            event.preventDefault();
            moveFocus(root, event.shiftKey ? -1 : 1);
        }
    };
    const onKeyUp = (event: KeyboardEvent) => {
        if (consumed.delete(event.key)) { event.preventDefault(); event.stopImmediatePropagation(); }
    };
    let touchTimer: ReturnType<typeof setTimeout> | undefined;
    let activeTouch: {
        advance: boolean;
        cancelled: boolean;
        gesture: ReturnType<typeof trackTouch>;
        held: boolean;
        menu?: HTMLButtonElement;
    } | undefined;
    let suppressTouchClick = false;
    const cancelTouch = () => {
        if (!activeTouch) return;
        activeTouch.cancelled = true;
        clearTimeout(touchTimer);
    };
    const onFocus = (event: FocusEvent) => {
        if (!isOpen()) return;
        if (touchStage) cancelTouch();
        if (!isBusy() && event.target instanceof Node && !root.contains(event.target)) focusable(root)[0]?.focus();
    };
    const beginPointerGesture = () => { suppressTouchClick = false; };
    const onClick = (event: MouseEvent) => {
        if (!suppressTouchClick || event.detail === 0) return;
        suppressTouchClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    const openFromHold = (menu?: HTMLButtonElement) => {
        suppressTouchClick = true;
        menu?.focus({ preventScroll: true });
        open();
    };
    const beginTouch = (event: PointerEvent, surface: HTMLElement, menu?: HTMLButtonElement) => {
        if (activeTouch || !event.isPrimary) return;
        const touch = { advance: canAdvanceTouch(), cancelled: false, gesture: trackTouch(event), held: false, menu };
        activeTouch = touch;
        if (event.isTrusted) surface.setPointerCapture(event.pointerId);
        touchTimer = setTimeout(() => {
            if (isOpen()) return;
            touch.held = true;
            openFromHold(touch.menu);
        }, TOUCH_HOLD_MS);
    };
    const onPointerDown = (event: PointerEvent) => {
        if (isOpen()) return;
        if (event.button === 2) { event.preventDefault(); event.stopImmediatePropagation(); open(); return; }
        if (event.pointerType !== 'touch') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        beginTouch(event, event.currentTarget as HTMLElement);
    };
    const onStagePointerDown = (event: PointerEvent) => {
        if (isOpen() || event.pointerType !== 'touch') return;
        if (event.target === touchStage) onPointerDown(event);
        else if (event.target instanceof HTMLButtonElement && event.target.classList.contains('zerith-story-menu')
            && gameplayControls?.contains(event.target)) {
            event.preventDefault();
            beginTouch(event, event.target, event.target);
        }
    };
    const onPointerMove = (event: PointerEvent) => {
        if (activeTouch?.gesture.pointerId !== event.pointerId || activeTouch.held) return;
        activeTouch.gesture.move(event);
        if (activeTouch.gesture.moved) clearTimeout(touchTimer);
    };
    const onPointerUp = (event: PointerEvent) => {
        const touch = activeTouch;
        if (touch?.gesture.pointerId !== event.pointerId) return;
        clearTimeout(touchTimer);
        activeTouch = undefined;
        if (event.type !== 'pointerup') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (touch.held) return;
        if (touch.cancelled || isOpen() || !touch.gesture.isStationary(event)) { suppressTouchClick = true; return; }
        if (touch.gesture.isTap(event)) {
            if (touch.menu) {
                suppressTouchClick = true;
                if (document.elementFromPoint(event.clientX, event.clientY) === touch.menu) {
                    touch.menu.focus({ preventScroll: true });
                    touch.menu.click();
                }
            } else if (touch.advance && canAdvanceTouch()) next();
        } else openFromHold(touch.menu);
    };
    let frame = 0;
    let buttons: boolean[] = [];
    let axes: readonly number[] = [];
    let wasOpen = false;
    const poll = () => {
        const gamepad = navigator.getGamepads?.()[0];
        const current = gamepad?.buttons.map(value => value.pressed) ?? [];
        const currentAxes = gamepad?.axes ?? [];
        if (isOpen() && !isBusy() && wasOpen && document.hasFocus()) {
            const pressed = (index: number) => current[index] && !buttons[index];
            if (pressed(input?.gamepadBackButton ?? 1) || pressed(input?.gamepadMenuButton ?? 9)) back();
            else if (pressed(input?.gamepadConfirmButton ?? 0)) (document.activeElement as HTMLElement | null)?.click();
            else {
                if (pressed(input?.gamepadUpButton ?? 12) || ((currentAxes[1] ?? 0) < -0.5 && (axes[1] ?? 0) >= -0.5)) moveFocus(root, -1);
                if (pressed(input?.gamepadDownButton ?? 13) || ((currentAxes[1] ?? 0) > 0.5 && (axes[1] ?? 0) <= 0.5)) moveFocus(root, 1);
                const direction = pressed(input?.gamepadLeftButton ?? 14) ? -1 : (pressed(input?.gamepadRightButton ?? 15) ? 1 : 0);
                const active = document.activeElement;
                if (direction && active instanceof HTMLInputElement && active.type === 'range') {
                    if (direction > 0) active.stepUp(); else active.stepDown();
                    active.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }
        }
        wasOpen = isOpen();
        buttons = current;
        axes = [...currentAxes];
        frame = requestAnimationFrame(poll);
    };
    const clearConsumed = () => consumed.clear();
    globalThis.addEventListener('keydown', onKeyDown, true);
    globalThis.addEventListener('keyup', onKeyUp, true);
    globalThis.addEventListener('blur', clearConsumed);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', beginPointerGesture, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('pointermove', onPointerMove, true);
    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', onPointerUp, true);
    canvas.addEventListener('contextmenu', preventContext);
    canvas.addEventListener('pointerdown', onPointerDown, true);
    if (touchStage) {
        touchStage.addEventListener('pointerdown', onStagePointerDown, true);
        globalThis.addEventListener('resize', cancelTouch);
    }
    frame = requestAnimationFrame(poll);
    return () => {
        cancelAnimationFrame(frame);
        clearTimeout(touchTimer);
        globalThis.removeEventListener('keydown', onKeyDown, true);
        globalThis.removeEventListener('keyup', onKeyUp, true);
        globalThis.removeEventListener('blur', clearConsumed);
        document.removeEventListener('focusin', onFocus);
        document.removeEventListener('pointerdown', beginPointerGesture, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('pointermove', onPointerMove, true);
        document.removeEventListener('pointerup', onPointerUp, true);
        document.removeEventListener('pointercancel', onPointerUp, true);
        canvas.removeEventListener('contextmenu', preventContext);
        canvas.removeEventListener('pointerdown', onPointerDown, true);
        touchStage?.removeEventListener('pointerdown', onStagePointerDown, true);
        if (touchStage) globalThis.removeEventListener('resize', cancelTouch);
    };
}

function preventContext(event: Event): void { event.preventDefault(); }

