import type { DesktopAnnouncementQueue, DialogueAnnouncement, IEventBus } from '@zeffuro/zerith-core';

export function createPreviewAnnouncements(events: IEventBus, container: HTMLDivElement, captions: boolean, native?: DesktopAnnouncementQueue): () => void {
    const region = container.ownerDocument.createElement('div');
    const dialogue = container.ownerDocument.createElement('div');
    region.setAttribute('aria-label', 'Visual descriptions');
    region.setAttribute('aria-live', native ? 'off' : 'polite');
    region.setAttribute('aria-relevant', 'additions');
    region.setAttribute('role', 'log');
    dialogue.setAttribute('aria-live', native ? 'off' : 'polite');
    dialogue.setAttribute('aria-atomic', 'true');
    dialogue.setAttribute('role', 'status');
    const hiddenStyle = { clipPath: 'inset(50%)', height: '1px', overflow: 'hidden', position: 'absolute', width: '1px' };
    Object.assign(region.style, hiddenStyle);
    Object.assign(dialogue.style, hiddenStyle);
    container.append(region, dialogue);
    native?.onUnavailable(() => {
        dialogue.setAttribute('aria-live', 'polite');
        region.setAttribute('aria-live', 'polite');
    });

    const add = (text: string, current: () => boolean) => {
        if (!current()) return;
        if (region.childElementCount >= 16) region.firstElementChild?.remove();
        const entry = region.ownerDocument.createElement('div');
        entry.textContent = text;
        region.append(entry);
        native?.announce(text);
    };
    const announce = ({ speaker, text }: DialogueAnnouncement, current: () => boolean) => {
        if (!captions || !current()) return;
        const line = speaker ? `${speaker}: ${text}` : text;
        dialogue.textContent = line;
        native?.announce(line);
    };
    const clear = () => { native?.clear(); region.replaceChildren(); dialogue.replaceChildren(); };
    events.on('presentation:dialogue', announce);
    events.on('presentation:description', add);
    events.on('presentation:cleared', clear);
    events.on('state:loaded', clear);
    return () => {
        native?.dispose();
        events.off('presentation:dialogue', announce);
        events.off('presentation:description', add);
        events.off('presentation:cleared', clear);
        events.off('state:loaded', clear);
        region.remove();
        dialogue.remove();
    };
}
