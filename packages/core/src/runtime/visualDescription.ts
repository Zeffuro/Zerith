import type { IEventBus } from '../interfaces/managers';

import { MAX_VISUAL_DESCRIPTION_LENGTH } from '../types/Accessibility';

export function emitVisualDescription(events: IEventBus, altText: string | undefined, current: () => boolean): void {
    const description = typeof altText === 'string' && altText.length <= MAX_VISUAL_DESCRIPTION_LENGTH ? altText.trim() : '';
    if (description && current()) events.emit('presentation:description', description, current);
}
