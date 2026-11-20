import type { CameraCommand } from '../handlers/CameraHandler';
import type { FlashCommand } from '../handlers/FlashHandler';
import type { SfxCommand } from '../handlers/SfxHandler';
import type { ShakeCommand } from '../handlers/ShakeHandler';

export const MAX_DIALOGUE_CUES = 16;
export const MAX_DIALOGUE_CUE_OFFSET_MS = 60_000;

export interface DialoguePresentation {
    cues?: DialoguePresentationCue[];
    endPose?: string;
    startPose?: string;
    talkAnimation?: false | string;
}

export interface DialoguePresentationCue {
    at: number;
    effect: DialoguePresentationEffect;
}

export type DialoguePresentationEffect = CameraCommand | FlashCommand | SfxCommand | ShakeCommand;
