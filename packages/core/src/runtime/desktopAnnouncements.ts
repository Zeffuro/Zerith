export interface DesktopAnnouncementQueue {
    announce(text: string): void;
    clear(): void;
    dispose(): void;
    onUnavailable(callback: () => void): void;
}

type DesktopRuntime = {
    invoke?: (command: string, arguments_: { text?: string }) => Promise<unknown>;
};

export async function createDesktopAnnouncementQueue(window?: null | Window): Promise<DesktopAnnouncementQueue | undefined> {
    if (!window) return;
    const runtime = Reflect.get(window, '__TAURI_INTERNALS__') as DesktopRuntime | undefined;
    if (typeof runtime?.invoke !== 'function') return;
    const invoke = runtime.invoke.bind(runtime);
    const send = (text?: string) => invoke('accessibility_announce', text === undefined ? {} : { text });
    try {
        if (await send() !== true) return;
    } catch {
        return;
    }

    const pending: string[] = [];
    let frame: number | undefined;
    let sending = false;
    let active = true;
    let unavailable: (() => void) | undefined;
    const clear = () => {
        pending.length = 0;
        if (frame !== undefined) window.cancelAnimationFrame(frame);
        frame = undefined;
    };
    const dispose = () => {
        active = false;
        clear();
        window.removeEventListener('blur', clear);
        unavailable = undefined;
    };
    window.addEventListener('blur', clear);
    const schedule = () => {
        if (!active || sending || frame !== undefined || pending.length === 0) return;
        frame = window.requestAnimationFrame(() => {
            frame = undefined;
            const text = pending.splice(0).join('\n');
            if (!text || !window.document.hasFocus()) return;
            sending = true;
            // One notification keeps adjacent dialogue and descriptions from interrupting one another.
            void (async () => {
                try { await send(text); }
                catch {
                    const fallback = unavailable;
                    dispose();
                    fallback?.();
                }
                finally { sending = false; schedule(); }
            })().catch(() => {});
        });
    };

    return {
        announce(text) {
            if (!active || !window.document.hasFocus()) return;
            const message = text.replaceAll('\0', '');
            if (!message.trim()) return;
            pending.push(message);
            schedule();
        },
        clear,
        dispose,
        onUnavailable(callback) { if (active) unavailable = callback; },
    };
}
