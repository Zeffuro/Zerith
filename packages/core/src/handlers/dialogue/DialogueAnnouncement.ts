import type { DialogueAnnouncement } from '../../types';
import type { TextMarkupMode } from '../../utils/TextParser';
import type { DialogueConfig } from '../DialogueHandler';

import { parseTextTags, transformShorthands } from '../../utils/TextParser';

export function createDialogueAnnouncement(input: { markupMode?: TextMarkupMode } & DialogueAnnouncement): DialogueAnnouncement {
    const lineId = typeof input.lineId === 'string' && input.lineId.trim()
        ? input.lineId.trim()
        : undefined;

    return {
        captions: input.captions === true,
        ...(lineId === undefined ? {} : { lineId }),
        selfVoicing: input.selfVoicing === true,
        speaker: coerceSpeaker(input.speaker) || 'Narrator',
        text: toDialogueAnnouncementText(input.text, input.markupMode),
    };
}

export function shouldAnnounceDialogue(config: Pick<DialogueConfig, 'announceDialogue' | 'captions' | 'selfVoicing'>): boolean {
    return typeof config.announceDialogue === 'function'
        && (config.captions === true || config.selfVoicing === true);
}

export function toDialogueAnnouncementText(text: string, markupMode: TextMarkupMode = 'zerith'): string {
    const transformed = markupMode === 'zerith' ? transformShorthands(text) : text;
    const tokens = parseTextTags(transformed);
    const textWithMarkup = tokens
        .filter((token): token is { type: 'text'; val: string } => token.type === 'text')
        .map((token) => token.val)
        .join('');
    return markupMode === 'plain' ? textWithMarkup : stripHtmlForAnnouncement(textWithMarkup);
}


function coerceSpeaker(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }

function stripHtmlForAnnouncement(text: string): string {
    return text
        .replaceAll(/<\s*br\s*\/?\s*>/giu, '\n')
        .replaceAll(/<[^>]*>/gu, '');
}
