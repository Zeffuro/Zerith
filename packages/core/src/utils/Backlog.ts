import type { BaseCommand, DialogueBacklogEntry } from '../types';

import { normalizeDialogueVoiceAttachment } from './DialogueVoice';

export interface CollectDialogueBacklogOptions {
    includeHidden?: boolean;
    namespace?: string;
    sceneName?: string;
}

type BacklogDialogueCommand = {
    backlogVisibility?: 'hide' | 'show';
    expressionRef?: string;
    lineId?: string;
    speaker?: string;
    tags?: string[];
    text?: string;
    voice?: unknown;
} & CommandWithNestedScripts;

type CommandWithNestedScripts = {
    body?: BaseCommand[];
    commands?: BaseCommand[];
    onFalse?: BaseCommand[];
    onTrue?: BaseCommand[];
    options?: Array<{
        commands?: BaseCommand[];
    }>;
} & BaseCommand;

export function collectDialogueBacklogEntries(
    commands: BaseCommand[],
    options: CollectDialogueBacklogOptions = {},
): DialogueBacklogEntry[] {
    const entries: DialogueBacklogEntry[] = [];
    const includeHidden = options.includeHidden ?? false;

    visitCommands(commands, [], (command, path) => {
        if (command.type !== 'dialogue') return;

        const dialogue = command as BacklogDialogueCommand;
        const backlogVisibility = dialogue.backlogVisibility ?? 'show';
        if (backlogVisibility === 'hide' && !includeHidden) return;
        if (typeof dialogue.speaker !== 'string' || typeof dialogue.text !== 'string') return;
        const voice = normalizeDialogueVoiceAttachment(dialogue.voice);

        entries.push({
            backlogVisibility,
            expressionRef: dialogue.expressionRef,
            lineId: dialogue.lineId,
            namespace: options.namespace,
            path,
            sceneName: options.sceneName,
            speaker: dialogue.speaker,
            tags: dialogue.tags ?? [],
            text: dialogue.text,
            ...(voice ? { voice } : {}),
        });
    });

    return entries;
}

function visitCommands(
    commands: BaseCommand[],
    basePath: (number | string)[],
    visitor: (command: BaseCommand, path: (number | string)[]) => void,
): void {
    for (const [index, command] of commands.entries()) {
        const path = [...basePath, index];
        visitor(command, path);

        const nested = command as CommandWithNestedScripts;
        if (command.type === 'block') visitNestedCommands(nested.commands, [...path, 'commands'], visitor);
        if (command.type === 'if') {
            visitNestedCommands(nested.onFalse, [...path, 'onFalse'], visitor);
            visitNestedCommands(nested.onTrue, [...path, 'onTrue'], visitor);
        }
        if (command.type === 'for' || command.type === 'while') visitNestedCommands(nested.body, [...path, 'body'], visitor);

        if (command.type === 'choice' && Array.isArray(nested.options)) {
            for (const [optionIndex, option] of nested.options.entries()) {
                visitNestedCommands(option.commands, [...path, 'options', optionIndex, 'commands'], visitor);
            }
        }
    }
}

function visitNestedCommands(
    commands: BaseCommand[] | undefined,
    path: (number | string)[],
    visitor: (command: BaseCommand, path: (number | string)[]) => void,
): void {
    if (!commands) return;
    visitCommands(commands, path, visitor);
}
