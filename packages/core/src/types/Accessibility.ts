export const MAX_VISUAL_DESCRIPTION_LENGTH = 500;

export interface DialogueAnnouncement {
    captions: boolean;
    kind?: 'visual-description';
    lineId?: string;
    selfVoicing: boolean;
    speaker: string;
    text: string;
}

export type DialogueAnnouncementHandler = (announcement: DialogueAnnouncement) => Promise<void> | void;
