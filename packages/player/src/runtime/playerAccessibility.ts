import type { DesktopAnnouncementQueue, DialogueAnnouncement, EngineConfig } from '@zeffuro/zerith-core';

export type PlayerAccessibilityAppendTarget = {
    append: (child: PlayerAccessibilityLiveRegion) => unknown;
};

export type PlayerAccessibilityCanvas = {
    getAttribute?: (name: string) => null | string | undefined;
    parentElement?: unknown;
    setAttribute?: (name: string, value: string) => void;
    tabIndex?: number;
};

export type PlayerAccessibilityDocument = {
    activeElement?: Node | null;
    body?: unknown;
    createElement: (tagName: string) => PlayerAccessibilityLiveRegion;
    defaultView?: null | Pick<Window, 'cancelAnimationFrame' | 'requestAnimationFrame'>;
};

export type PlayerAccessibilityLiveRegion = {
    addEventListener?: (type: 'keydown', listener: (event: KeyboardEvent) => void) => void;
    append?: PlayerAccessibilityAppendTarget['append'];
    contains?: (other: Node | null) => boolean;
    hidden?: boolean;
    open?: boolean;
    remove?: () => void;
    setAttribute: (name: string, value: string) => void;
    style?: Partial<CSSStyleDeclaration>;
    textContent?: null | string;
};

export type PlayerAccessibilityShell = {
    clearVisualAnnouncements?: () => void;
    config: EngineConfig;
    dispose: () => void;
    liveRegion?: PlayerAccessibilityLiveRegion;
    placeVisualDescriptions?: (controls: HTMLElement) => void;
    stopSpeech?: () => void;
};

type PlayerAccessibilityShellOptions = {
    alwaysCreateLiveRegion?: boolean;
    container?: unknown;
    document?: PlayerAccessibilityDocument;
    label?: string;
    nativeAnnouncements?: DesktopAnnouncementQueue;
};

const DEFAULT_PLAYER_LABEL = 'Zerith visual novel player';
const VISUAL_ANNOUNCEMENT_LIMIT = 32;

type SpokenAnnouncement = { text: string; visual: boolean };
type VisualAnnouncementLog = { append: (text: string) => void; clear: () => void };

export function configurePlayerAccessibilityShell(
    canvas: PlayerAccessibilityCanvas,
    config: EngineConfig,
    options: PlayerAccessibilityShellOptions = {},
): PlayerAccessibilityShell {
    configurePlayerCanvas(canvas, options.label ?? DEFAULT_PLAYER_LABEL);

    const native = options.nativeAnnouncements;
    const disposeNative = native ? () => native.dispose() : noop;
    const accessibility = config.accessibility;
    if (
        (!options.alwaysCreateLiveRegion && (!accessibility
        || (accessibility.captions !== true && accessibility.selfVoicing !== true)))
        || typeof accessibility?.announceDialogue === 'function'
    ) {
        return { config, dispose: disposeNative };
    }

    const documentReference = options.document ?? globalThis.document;
    if (!documentReference) {
        return { config, dispose: disposeNative };
    }

    const liveRegion = createPlayerLiveRegion(documentReference, !!native);
    const visualLog = createVisualAnnouncementLog(documentReference);
    const appendTarget = toAppendTarget(options.container)
        ?? toAppendTarget(canvas.parentElement)
        ?? toAppendTarget(documentReference.body);
    appendTarget?.append(liveRegion);
    appendTarget?.append(visualLog.archive);
    const announce = createPlayerDialogueAnnouncer(liveRegion, visualLog, native, documentReference.defaultView);

    return {
        clearVisualAnnouncements: announce.clearVisualAnnouncements,
        config: {
            ...config,
            accessibility: {
                ...accessibility,
                announceDialogue: announce,
            },
        },
        dispose: () => {
            announce.dispose();
            disposeNative();
            liveRegion.remove?.();
            visualLog.archive.remove?.();
        },
        liveRegion,
        placeVisualDescriptions: controls => { toAppendTarget(controls)?.append(visualLog.archive); },
        stopSpeech: announce.stopSpeech,
    };
}

export function createPlayerDialogueAnnouncer(liveRegion: PlayerAccessibilityLiveRegion, visualLog?: VisualAnnouncementLog,
    native?: DesktopAnnouncementQueue, view?: PlayerAccessibilityDocument['defaultView']) {
    const captions = createCaptionRegion(liveRegion, view, native);
    const speech = createPlayerSpeechQueue();
    let disposed = false;
    const clearVisualAnnouncements = () => {
        visualLog?.clear();
        native?.clear();
        captions.clearPending();
        speech.clearVisualAnnouncements();
    };
    const announce = (announcement: DialogueAnnouncement): void => {
        if (disposed) return;
        const visual = announcement.kind === 'visual-description';
        const text = visual ? announcement.text.trim() : formatPlayerDialogueAnnouncement(announcement);
        if (!text) return;
        if (announcement.captions) {
            if (visual) visualLog?.append(text);
            captions.announce(text, visual);
        }
        speech.announce({ text, visual }, announcement.selfVoicing);
    };
    const dispose = () => {
        disposed = true;
        clearVisualAnnouncements();
        speech.stop();
    };
    return Object.assign(announce, { clearVisualAnnouncements, dispose, stopSpeech: () => {
        native?.clear(); captions.clearPending(); speech.stop();
    } });
}

export function formatPlayerDialogueAnnouncement(announcement: Pick<DialogueAnnouncement, 'speaker' | 'text'>): string {
    const speaker = announcement.speaker.trim();
    const text = announcement.text.trim();
    return speaker.length > 0 ? `${speaker}: ${text}` : text;
}

function configurePlayerCanvas(canvas: PlayerAccessibilityCanvas, label: string): void {
    if (typeof canvas.setAttribute === 'function') {
        if (!canvas.getAttribute?.('role')) {
            // Keep the focus transition to story controls inside the document for screen readers.
            canvas.setAttribute('role', 'region');
        }

        if (!canvas.getAttribute?.('aria-label')) {
            canvas.setAttribute('aria-label', label);
        }
    }

    if (typeof canvas.tabIndex === 'number' && canvas.tabIndex < 0) {
        canvas.tabIndex = 0;
    }
}

function createCaptionRegion(region: PlayerAccessibilityLiveRegion, view: PlayerAccessibilityDocument['defaultView'],
    native?: DesktopAnnouncementQueue) {
    let transport = native;
    const pending: string[] = [];
    let frame: number | undefined;
    native?.onUnavailable(() => {
        region.setAttribute('aria-live', 'polite');
        transport = undefined;
    });
    return {
        announce(text: string, visual: boolean) {
            if (transport) {
                if (!visual) region.textContent = text;
                transport.announce(text);
                return;
            }
            if (!view) {
                region.textContent = text;
                return;
            }
            pending.push(text);
            // One atomic update preserves authored order across the accessibility bus.
            frame ??= view.requestAnimationFrame(() => {
                frame = undefined;
                region.textContent = pending.splice(0).join('\n');
            });
        },
        clearPending() {
            if (frame !== undefined) view?.cancelAnimationFrame(frame);
            frame = undefined;
            pending.length = 0;
        },
    };
}

function createPlayerLiveRegion(documentReference: PlayerAccessibilityDocument, native: boolean): PlayerAccessibilityLiveRegion {
    const liveRegion = documentReference.createElement('div');
    liveRegion.setAttribute('aria-atomic', 'true');
    liveRegion.setAttribute('aria-live', native ? 'off' : 'polite');
    liveRegion.setAttribute('role', 'status');
    liveRegion.textContent = '';

    if (liveRegion.style) {
        Object.assign(liveRegion.style, {
            clip: 'rect(0 0 0 0)',
            clipPath: 'inset(50%)',
            height: '1px',
            overflow: 'hidden',
            position: 'absolute',
            whiteSpace: 'nowrap',
            width: '1px',
        });
    }

    return liveRegion;
}

function createPlayerSpeechQueue() {
    const pending: SpokenAnnouncement[] = [];
    let active: { announcement: SpokenAnnouncement; synthesis: SpeechSynthesis } | undefined;
    const hasVisuals = () => active?.announcement.visual || pending.some(item => item.visual);
    const stop = () => {
        const synthesis = active?.synthesis;
        active = undefined;
        pending.length = 0;
        synthesis?.cancel();
    };
    const play = (announcement: SpokenAnnouncement) => {
        const synthesis = globalThis.speechSynthesis;
        if (!synthesis || typeof SpeechSynthesisUtterance === 'undefined') return;
        const playback = { announcement, synthesis };
        const finish = () => {
            if (active !== playback) return;
            active = undefined;
            const next = pending.shift();
            if (next) play(next);
        };
        active = playback;
        try {
            const utterance = new SpeechSynthesisUtterance(announcement.text);
            utterance.addEventListener('end', finish, { once: true });
            utterance.addEventListener('error', finish, { once: true });
            synthesis.speak(utterance);
        } catch (error) {
            console.warn('[player] Accessibility speech could not start:', error);
            finish();
        }
    };
    return {
        announce: (announcement: SpokenAnnouncement, selfVoicing: boolean) => {
            if (!announcement.visual) {
                if (!hasVisuals()) stop();
                const previousDialogue = pending.findIndex(item => !item.visual);
                if (previousDialogue !== -1) pending.splice(previousDialogue, 1);
            }
            if (!selfVoicing) return;
            if (!active) {
                play(announcement);
                return;
            }
            if (pending.length === VISUAL_ANNOUNCEMENT_LIMIT) pending.shift();
            pending.push(announcement);
        },
        clearVisualAnnouncements: () => { if (hasVisuals()) stop(); },
        stop,
    };
}

function createVisualAnnouncementLog(documentReference: PlayerAccessibilityDocument) {
    const archive = documentReference.createElement('details');
    const summary = documentReference.createElement('summary');
    const region = documentReference.createElement('div');
    archive.setAttribute('class', 'zerith-description-archive');
    archive.hidden = true;
    summary.textContent = 'Visual descriptions';
    region.setAttribute('aria-label', summary.textContent);
    region.setAttribute('aria-live', 'off');
    region.setAttribute('role', 'log');
    region.setAttribute('tabindex', '0');
    archive.append?.(summary);
    archive.append?.(region);
    // Keep the disclosure and its scroll area on native keyboard handling.
    archive.addEventListener?.('keydown', event => event.stopPropagation());

    const entries: PlayerAccessibilityLiveRegion[] = [];
    return {
        append: (text: string) => {
            const entry = documentReference.createElement('div');
            entry.textContent = text;
            if (entries.length === VISUAL_ANNOUNCEMENT_LIMIT) entries.shift()?.remove?.();
            entries.push(entry);
            region.append?.(entry);
            archive.hidden = false;
        },
        archive,
        clear: () => {
            for (const entry of entries.splice(0)) entry.remove?.();
            const focused = documentReference.activeElement;
            if (!focused || !archive.contains?.(focused)) {
                archive.open = false;
                archive.hidden = true;
            }
        },
    };
}

function noop(): void {}

function toAppendTarget(value: unknown): PlayerAccessibilityAppendTarget | undefined {
    if (
        value
        && typeof value === 'object'
        && 'append' in value
        && typeof (value as { append?: unknown }).append === 'function'
    ) {
        return value as PlayerAccessibilityAppendTarget;
    }

    return;
}
