import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    configurePlayerAccessibilityShell,
    createPlayerDialogueAnnouncer,
    formatPlayerDialogueAnnouncement,
    type PlayerAccessibilityCanvas,
    type PlayerAccessibilityLiveRegion,
} from '../playerAccessibility';

class FakeElement implements PlayerAccessibilityLiveRegion {
    public readonly attributes = new Map<string, string>();
    public readonly children: FakeElement[] = [];
    public hidden?: boolean;
    public open?: boolean;
    public parentElement?: FakeElement;
    public removed = false;
    public style: Partial<CSSStyleDeclaration> = {};
    public textContent?: null | string;

    public append(child: PlayerAccessibilityLiveRegion) {
        const element = child as FakeElement;
        element.parentElement = this;
        this.children.push(element);
        return child;
    }

    public getAttribute(name: string): string | undefined {
        return this.attributes.get(name);
    }

    public remove() {
        this.removed = true;
        if (this.parentElement) {
            this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
            this.parentElement = undefined;
        }
    }

    public setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
    }
}

const dialogue = { captions: true, selfVoicing: false, speaker: 'Ari', text: 'Line ready.' };
const visual = { captions: true, kind: 'visual-description' as const, selfVoicing: false, speaker: '', text: ' <lantern> glows. ' };

function fakeSpeech() {
    class Utterance extends EventTarget {
        public readonly text: string;
        constructor(text: string) { super(); this.text = text; }
    }
    const spoken: Utterance[] = [];
    const speech = { cancel: vi.fn(), speak: vi.fn((utterance: Utterance) => spoken.push(utterance)) };
    vi.stubGlobal('speechSynthesis', speech);
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    return { speech, spoken };
}

describe('playerAccessibility', () => {
    afterEach(() => vi.unstubAllGlobals());
    it('speaks only self-voiced lines and stops its speech on disposal', () => {
        const { speech } = fakeSpeech();
        const announce = createPlayerDialogueAnnouncer(new FakeElement());
        announce({ captions: true, selfVoicing: false, speaker: 'Ari', text: 'The last train.' });
        expect(speech.speak).not.toHaveBeenCalled();
        announce({ captions: false, selfVoicing: true, speaker: 'Ari', text: 'The last train.' });
        expect(speech.speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'Ari: The last train.' }));
        announce.dispose();
        expect(speech.cancel).toHaveBeenCalledOnce();
    });
    it('marks the player canvas as a focusable named region in the document', () => {
        const canvas = new FakeElement() as FakeElement & PlayerAccessibilityCanvas;
        canvas.tabIndex = -1;

        const shell = configurePlayerAccessibilityShell(canvas, {});

        expect(canvas.getAttribute('role')).toBe('region');
        expect(canvas.getAttribute('aria-label')).toBe('Zerith visual novel player');
        expect(canvas.tabIndex).toBe(0);
        expect(shell.config).toEqual({});
    });

    it('adds a live region announcer when captions or self-voicing need a default host', () => {
        const parent = new FakeElement();
        const canvas = new FakeElement() as FakeElement & PlayerAccessibilityCanvas;
        canvas.parentElement = parent;
        const document = {
            body: new FakeElement(),
            createElement: vi.fn(() => new FakeElement()),
        };

        const shell = configurePlayerAccessibilityShell(canvas, {
            accessibility: {
                captions: true,
            },
        }, { document });

        expect(document.createElement).toHaveBeenCalledWith('div');
        expect(parent.children).toHaveLength(2);
        const liveRegion = shell.liveRegion as FakeElement | undefined;
        expect(liveRegion?.getAttribute('role')).toBe('status');
        expect(liveRegion?.getAttribute('aria-live')).toBe('polite');
        expect(liveRegion?.style).toMatchObject({
            clip: 'rect(0 0 0 0)',
            clipPath: 'inset(50%)',
            height: '1px',
            overflow: 'hidden',
            position: 'absolute',
            whiteSpace: 'nowrap',
            width: '1px',
        });
        expect(typeof shell.config.accessibility?.announceDialogue).toBe('function');

        void shell.config.accessibility?.announceDialogue?.({
            captions: true,
            selfVoicing: false,
            speaker: 'Ari',
            text: 'Line ready.',
        });

        expect(liveRegion?.textContent).toBe('Ari: Line ready.');
        shell.dispose();
        expect(liveRegion?.removed).toBe(true);
        expect(parent.children).toHaveLength(0);
    });

    it('batches captions in authored order and keeps visual descriptions available for review', () => {
        const body = new FakeElement();
        const frames = new Map<number, FrameRequestCallback>();
        let next = 0;
        const defaultView = {
            cancelAnimationFrame: (frame: number) => { frames.delete(frame); },
            requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++next, callback); return next; },
        };
        const { clearVisualAnnouncements, config, dispose } = configurePlayerAccessibilityShell(new FakeElement(), {}, {
            alwaysCreateLiveRegion: true, document: { body, createElement: () => new FakeElement(), defaultView },
        });
        const announce = config.accessibility?.announceDialogue;
        const [status, archive] = body.children;
        const [summary, log] = archive.children;
        expect(archive.hidden).toBe(true);
        expect(summary.textContent).toBe('Visual descriptions');
        expect(Object.fromEntries(log.attributes)).toEqual({
            'aria-label': 'Visual descriptions', 'aria-live': 'off', role: 'log', tabindex: '0',
        });
        void announce?.(visual);
        void announce?.({ ...visual, text: 'Rain at the window.' });
        void announce?.(visual);
        void announce?.({ ...visual, captions: false, text: 'Captions disabled.' });
        void announce?.(dialogue);
        expect(archive.hidden).toBe(false);
        expect(log.children.map(child => child.textContent)).toEqual(['<lantern> glows.', 'Rain at the window.', '<lantern> glows.']);
        expect(status.textContent).toBe('');
        expect(frames.size).toBe(1);
        frames.get(1)?.(0);
        frames.delete(1);
        const firstBatch = '<lantern> glows.\nRain at the window.\n<lantern> glows.\nAri: Line ready.';
        expect(status.textContent).toBe(firstBatch);

        archive.open = true;
        void announce?.({ ...visual, text: 'Reset before delivery.' });
        clearVisualAnnouncements?.();
        expect(archive.hidden).toBe(true);
        expect(archive.open).toBe(false);
        expect(log.children).toHaveLength(0);
        expect(status.textContent).toBe(firstBatch);
        expect(frames.size).toBe(0);
        for (let index = 0; index < 40; index++) void announce?.({ ...visual, text: `Description ${index}` });
        expect(log.children.map(child => child.textContent)).toEqual(Array.from({ length: 32 }, (_, index) => `Description ${index + 8}`));
        dispose();
        expect(frames.size).toBe(0);
        void announce?.(visual);
        expect(log.children).toHaveLength(0);
        expect(body.children).toHaveLength(0);
    });

    it('keeps native captions readable without enabling a second live delivery path', () => {
        const body = new FakeElement();
        const nativeAnnouncements = {
            announce: vi.fn(), clear: vi.fn(), dispose: vi.fn(), onUnavailable: vi.fn<(_: () => void) => void>(),
        };
        const shell = configurePlayerAccessibilityShell(new FakeElement(), {}, {
            alwaysCreateLiveRegion: true, document: { body, createElement: () => new FakeElement() }, nativeAnnouncements,
        });
        const announce = shell.config.accessibility?.announceDialogue;
        void announce?.(visual);
        void announce?.(dialogue);
        void announce?.({ ...dialogue, captions: false });
        const [status, archive] = body.children;
        const log = archive.children[1];
        expect([status, log].map(child => child.getAttribute('aria-live'))).toEqual(['off', 'off']);
        expect(status.textContent).toBe('Ari: Line ready.');
        expect(log.children[0].textContent).toBe('<lantern> glows.');
        expect(nativeAnnouncements.announce.mock.calls).toEqual([['<lantern> glows.'], ['Ari: Line ready.']]);
        nativeAnnouncements.onUnavailable.mock.calls[0][0]();
        expect([status, log].map(child => child.getAttribute('aria-live'))).toEqual(['polite', 'off']);
        void announce?.({ ...visual, text: 'The sky clears.' });
        expect(status.textContent).toBe('The sky clears.');
        expect(nativeAnnouncements.announce).toHaveBeenCalledTimes(2);
        shell.clearVisualAnnouncements?.();
        shell.stopSpeech?.();
        shell.dispose();
        expect(nativeAnnouncements.clear).toHaveBeenCalledTimes(3);
        expect(nativeAnnouncements.dispose).toHaveBeenCalledOnce();
    });

    it('speaks visual descriptions without captions and delivers following dialogue after them', () => {
        const { speech, spoken } = fakeSpeech();
        const body = new FakeElement();
        const shell = configurePlayerAccessibilityShell(new FakeElement(), { accessibility: { selfVoicing: true } }, {
            document: { body, createElement: () => new FakeElement() },
        });
        const announce = shell.config.accessibility?.announceDialogue;
        void announce?.({ ...dialogue, selfVoicing: true, text: 'Previous line.' });
        void announce?.({ ...visual, captions: false, selfVoicing: true });
        void announce?.({ ...visual, captions: false, selfVoicing: true, text: 'Rain at the window.' });
        void announce?.({ ...dialogue, selfVoicing: true, text: 'Skipped line.' });
        void announce?.({ ...dialogue, selfVoicing: true });

        expect(body.children[1].hidden).toBe(true);
        expect(body.children[1].children[1].children).toHaveLength(0);
        expect(spoken.map(item => item.text)).toEqual(['Ari: Previous line.']);
        expect(speech.cancel).not.toHaveBeenCalled();
        spoken[0].dispatchEvent(new Event('end'));
        spoken[1].dispatchEvent(new Event('error'));
        spoken[2].dispatchEvent(new Event('end'));
        expect(spoken.map(item => item.text)).toEqual(['Ari: Previous line.', '<lantern> glows.', 'Rain at the window.', 'Ari: Line ready.']);

        void announce?.({ ...dialogue, selfVoicing: true, text: 'Next line.' });
        expect(speech.cancel).toHaveBeenCalledOnce();
        expect(spoken.at(-1)?.text).toBe('Ari: Next line.');
    });

    it('discards pending visual speech on reset and ignores completion of the discarded utterance', () => {
        const { speech, spoken } = fakeSpeech();
        const announce = createPlayerDialogueAnnouncer(new FakeElement());
        announce({ ...visual, selfVoicing: true });
        announce({ ...visual, selfVoicing: true, text: 'Discarded visual.' });
        announce({ ...dialogue, selfVoicing: true, text: 'Discarded dialogue.' });
        announce.clearVisualAnnouncements();
        announce({ ...dialogue, selfVoicing: true });
        announce({ ...visual, selfVoicing: true, text: 'Current visual.' });
        spoken[0].dispatchEvent(new Event('end'));
        expect(speech.cancel).toHaveBeenCalledOnce();
        expect(spoken.map(item => item.text)).toEqual(['<lantern> glows.', 'Ari: Line ready.']);
        spoken[1].dispatchEvent(new Event('end'));
        expect(spoken.at(-1)?.text).toBe('Current visual.');
        announce.dispose();
        spoken[2].dispatchEvent(new Event('error'));
        expect(speech.cancel).toHaveBeenCalledTimes(2);
    });

    it('stops owned speech on pause without replaying pending items or clearing the caption log', () => {
        const { speech, spoken } = fakeSpeech();
        const body = new FakeElement();
        const shell = configurePlayerAccessibilityShell(new FakeElement(), {}, {
            alwaysCreateLiveRegion: true, document: { body, createElement: () => new FakeElement() },
        });
        const announce = shell.config.accessibility?.announceDialogue;
        const description = { ...visual, selfVoicing: true };
        void announce?.(description);
        void announce?.({ ...description, text: 'Queued visual.' });
        void announce?.({ ...dialogue, selfVoicing: true });
        speech.cancel.mockImplementation(() => spoken[0].dispatchEvent(new Event('error')));
        shell.stopSpeech?.();
        expect(spoken).toHaveLength(1);
        expect(body.children[1].children).toHaveLength(2);

        void announce?.({ ...dialogue, selfVoicing: true, text: 'After resume.' });
        expect(spoken.map(item => item.text)).toEqual(['<lantern> glows.', 'Ari: After resume.']);
    });

    it('keeps host-provided announcement handlers intact', () => {
        const announceDialogue = vi.fn();
        const document = {
            body: new FakeElement(),
            createElement: vi.fn(() => new FakeElement()),
        };

        const shell = configurePlayerAccessibilityShell(new FakeElement(), {
            accessibility: {
                announceDialogue,
                captions: true,
                selfVoicing: true,
            },
        }, { document });

        expect(shell.config.accessibility?.announceDialogue).toBe(announceDialogue);
        expect(document.createElement).not.toHaveBeenCalled();
    });

    it('formats and writes dialogue announcements for live regions', () => {
        const liveRegion = new FakeElement();
        const announcer = createPlayerDialogueAnnouncer(liveRegion);

        expect(formatPlayerDialogueAnnouncement({ speaker: '  ', text: ' Hello ' })).toBe('Hello');
        announcer({
            captions: true,
            selfVoicing: false,
            speaker: 'Narrator',
            text: 'The door opens.',
        });

        expect(liveRegion.textContent).toBe('Narrator: The door opens.');
    });
});
