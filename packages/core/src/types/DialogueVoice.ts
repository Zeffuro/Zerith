export interface DialogueVoiceAttachment {
    assetUrl: string;
    cue?: string;
    onAdvance?: 'continue' | 'stop';
    volume?: number;
}

export type DialogueVoiceReference = DialogueVoiceAttachment | string;
