import type { LocaleSelection, RuntimeLocalization } from '@zeffuro/zerith-core';

export function createPlayerLocaleLoader(localization: RuntimeLocalization | undefined, acquireSuspension: () => (() => void) | undefined) {
    let sequence = 0;
    let disposed = false;
    let pendingRelease: (() => void) | undefined;
    const invalidate = () => {
        sequence++;
        const release = pendingRelease;
        pendingRelease = undefined;
        release?.();
    };
    return {
        dispose: () => { disposed = true; invalidate(); },
        invalidate,
        load: async (selection: LocaleSelection | undefined, restore: (owns: () => boolean) => Promise<void>): Promise<boolean> => {
            if (disposed) return false;
            const request = ++sequence;
            const selected = localization?.resolveSelection(selection);
            const suspension = acquireSuspension();
            let released = false;
            let releaseResources: (() => void) | undefined;
            const release = () => { if (!released) { released = true; releaseResources?.(); suspension?.(); } };
            const owns = () => !disposed && request === sequence;
            if (!owns()) { release(); return false; }
            const previous = pendingRelease;
            pendingRelease = release;
            previous?.();
            try {
                if (!owns()) return false;
                releaseResources = localization?.stageResources?.(selected);
                if (!owns()) return false;
                await restore(owns);
                if (!owns()) return false;
                if (selected) localization?.setSelection(selected);
                return true;
            } finally {
                if (pendingRelease === release) pendingRelease = undefined;
                release();
            }
        },
    };
}
