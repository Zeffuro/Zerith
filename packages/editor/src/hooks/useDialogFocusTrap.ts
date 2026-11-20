import { type RefObject, useLayoutEffect, useRef } from 'react';

const activeDialogsByDocument = new WeakMap<Document, HTMLElement[]>();

export const FOCUSABLE_DIALOG_SELECTOR = [
    'a[href]',
    'area[href]',
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'iframe',
    'object',
    'embed',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

export type DialogFocusDirection = 'backward' | 'forward';

export type ResolveNextDialogFocusIndexInput = {
    currentIndex: number;
    direction: DialogFocusDirection;
    focusableCount: number;
};

export type UseDialogFocusTrapOptions = {
    active?: boolean;
    containerReference: RefObject<HTMLElement | null>;
    initialFocusSelector?: string;
    onEscape?: () => void;
    restoreFocus?: boolean;
};

export function collectFocusableDialogElements(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_DIALOG_SELECTOR)]
        .filter((element) => isFocusableDialogElement(element));
}

export function resolveNextDialogFocusIndex({ currentIndex, direction, focusableCount }: ResolveNextDialogFocusIndexInput): number | undefined {
    if (focusableCount <= 0) return undefined;
    if (currentIndex < 0) return direction === 'backward' ? focusableCount - 1 : 0;

    return direction === 'backward'
        ? (currentIndex - 1 + focusableCount) % focusableCount
        : (currentIndex + 1) % focusableCount;
}

export function useDialogFocusTrap({
    active = true,
    containerReference,
    initialFocusSelector,
    onEscape,
    restoreFocus = true,
}: UseDialogFocusTrapOptions): void {
    const escapeReference = useRef(onEscape);
    useLayoutEffect(() => {
        escapeReference.current = onEscape;
    }, [onEscape]);

    useLayoutEffect(() => {
        if (!active) return;

        const container = containerReference.current;
        if (!container) return;

        const ownerDocument = container.ownerDocument;
        const activeDialogs = activeDialogsByDocument.get(ownerDocument) ?? [];
        activeDialogsByDocument.set(ownerDocument, activeDialogs);
        activeDialogs.push(container);
        const isTopDialog = () => activeDialogs.at(-1) === container;
        const previousFocus = ownerDocument.activeElement instanceof HTMLElement
            ? ownerDocument.activeElement
            : undefined;

        const focusInitialElement = () => {
            if (!isTopDialog()) return;
            if (ownerDocument.activeElement instanceof HTMLElement && container.contains(ownerDocument.activeElement)) {
                return;
            }

            const preferredElement = initialFocusSelector
                ? container.querySelector<HTMLElement>(initialFocusSelector)
                : undefined;
            const nextElement = preferredElement && isFocusableDialogElement(preferredElement)
                ? preferredElement
                : collectFocusableDialogElements(container)[0] ?? container;

            nextElement.focus({ preventScroll: true });
        };

        focusInitialElement();
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || !isTopDialog()) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) escapeReference.current?.();
                return;
            }
            if (event.key !== 'Tab') return;

            const focusableElements = collectFocusableDialogElements(container);
            if (focusableElements.length === 0) {
                event.preventDefault();
                container.focus({ preventScroll: true });
                return;
            }

            const direction: DialogFocusDirection = event.shiftKey ? 'backward' : 'forward';
            const currentIndex = ownerDocument.activeElement instanceof HTMLElement
                ? focusableElements.indexOf(ownerDocument.activeElement)
                : -1;
            const nextIndex = resolveNextDialogFocusIndex({
                currentIndex,
                direction,
                focusableCount: focusableElements.length,
            });

            if (nextIndex === undefined) return;

            event.preventDefault();
            focusableElements[nextIndex]?.focus();
        };

        ownerDocument.addEventListener('keydown', onKeyDown, true);

        return () => {
            ownerDocument.removeEventListener('keydown', onKeyDown, true);
            const wasTopDialog = isTopDialog();
            activeDialogs.splice(activeDialogs.lastIndexOf(container), 1);

            const parentDialog = activeDialogs.at(-1);
            if (wasTopDialog && restoreFocus && previousFocus?.isConnected && (!parentDialog || parentDialog.contains(previousFocus))) {
                previousFocus.focus({ preventScroll: true });
            } else if (wasTopDialog && parentDialog) {
                (collectFocusableDialogElements(parentDialog)[0] ?? parentDialog).focus();
            }
        };
    }, [active, containerReference, initialFocusSelector, restoreFocus]);
}

function hasDisabledProperty(element: HTMLElement): element is { disabled: boolean } & HTMLElement {
    return 'disabled' in element;
}

function hasHiddenOrInertAncestor(element: HTMLElement): boolean {
    let current: HTMLElement | null = element;

    while (current) {
        if (current.hidden) return true;
        if (current.hasAttribute('inert') || current.getAttribute('aria-hidden') === 'true') return true;
        current = current.parentElement;
    }

    return false;
}

function isFocusableDialogElement(element: HTMLElement): boolean {
    if (element.hidden) return false;
    if (element.getAttribute('aria-disabled') === 'true') return false;
    if (element.getAttribute('aria-hidden') === 'true') return false;
    if (element.tabIndex < 0) return false;
    if (hasDisabledProperty(element) && element.disabled) return false;
    if (hasHiddenOrInertAncestor(element)) return false;
    if (element.matches(':disabled') || element.checkVisibility?.({ visibilityProperty: true }) === false) return false;

    return true;
}
