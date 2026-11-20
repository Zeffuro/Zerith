import { type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, useLayoutEffect, useRef } from 'react';

export type ContextMenuAnchor = { opener: HTMLElement; x: number; y: number };

export function contextMenuAnchor(event: KeyboardEvent<HTMLElement> | MouseEvent<HTMLElement>): ContextMenuAnchor {
    const opener = event.currentTarget;
    const bounds = opener.getBoundingClientRect();
    const pointer = 'clientX' in event && (event.clientX !== 0 || event.clientY !== 0);
    return { opener, x: pointer ? event.clientX : bounds.left, y: pointer ? event.clientY : bounds.bottom };
}

export function finishContextMenu(menu: ContextMenuAnchor & { onClose: () => void }): void {
    menu.opener.focus({ preventScroll: true });
    menu.onClose();
}

export function isContextMenuKey(event: KeyboardEvent): boolean {
    return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');
}

export function KeyboardContextMenu({ children, label, menu, style }: {
    children: ReactNode;
    label: string;
    menu: ContextMenuAnchor & { onClose: () => void };
    style: CSSProperties;
}) {
    const reference = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const element = reference.current;
        if (!element) return;
        const document = element.ownerDocument;
        const { clientHeight, clientWidth } = document.documentElement;
        element.style.left = `${Math.max(0, Math.min(menu.x, clientWidth - element.offsetWidth))}px`;
        element.style.top = `${Math.max(0, Math.min(menu.y, clientHeight - element.offsetHeight))}px`;
        element.querySelector<HTMLElement>('button:not(:disabled)')?.focus();

        const closeOutside = (event: PointerEvent) => {
            if (!element.contains(event.target as Node)) menu.onClose();
        };
        document.addEventListener('pointerdown', closeOutside);
        return () => document.removeEventListener('pointerdown', closeOutside);
    }, [menu]);

    return (
        <div
            aria-label={label}
            onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) menu.onClose();
            }}
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    finishContextMenu(menu);
                }
            }}
            ref={reference}
            role="group"
            style={{ ...style, maxHeight: '100vh', overflowY: 'auto' }}
        >
            {children}
        </div>
    );
}
