import type { DialogueSkipMode } from '@zeffuro/zerith-core';

export function installPlayerReadSkip(options: {
    getMode: () => DialogueSkipMode;
    isEnabled: () => boolean;
    setSkipping: (mode: DialogueSkipMode | undefined) => void;
}): () => void {
    let held = false;
    const stop = () => { held = false; options.setSkipping(undefined); };
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && held) { stop(); return; }
        if (event.key !== 'Control' || event.repeat || event.altKey || event.metaKey || event.defaultPrevented
            || !options.isEnabled() || isFormTarget(event.target) || isFormTarget(document.activeElement)) return;
        event.preventDefault();
        held = true;
        options.setSkipping(options.getMode());
    };
    const onKeyUp = (event: KeyboardEvent) => {
        if (event.key === 'Control' && held) stop();
    };
    const onVisibility = () => { if (document.hidden) stop(); };
    const onFocus = (event: FocusEvent) => { if (held && isFormTarget(event.target)) stop(); };
    globalThis.addEventListener('keydown', onKeyDown);
    globalThis.addEventListener('keyup', onKeyUp);
    globalThis.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('focusin', onFocus);
    return () => {
        stop();
        globalThis.removeEventListener('keydown', onKeyDown);
        globalThis.removeEventListener('keyup', onKeyUp);
        globalThis.removeEventListener('blur', stop);
        document.removeEventListener('visibilitychange', onVisibility);
        document.removeEventListener('focusin', onFocus);
    };
}

function isFormTarget(target: EventTarget | null | undefined): boolean {
    return target instanceof Element && !!target.closest('input,textarea,select,button,[contenteditable]:not([contenteditable="false"])');
}
