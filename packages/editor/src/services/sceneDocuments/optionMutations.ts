import type { BaseCommand } from '@zeffuro/zerith-core';
import type { SourceChoiceOption, SourceOptionEdit } from '@zeffuro/zerith-core/source';

import { editSceneSource } from '@zeffuro/zerith-core/source';

import type { ScriptPath } from '../../utils/scriptPathUtilities';

import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { getAtPath } from '../../utils/scriptPathUtilities';
import { transactSceneDocument } from './authority';
import { flushSceneDocument } from './compilation';
import { closeSceneDocumentHistoryGroup } from './history';
import { formatSceneDocumentErrors, isWriterScenePath } from './reader';

type OptionIntent =
    | { index: number; kind: 'insert-option'; option: SourceChoiceOption }
    | { index: number; kind: 'move-option'; optionIndex: number }
    | { kind: 'delete-option'; optionIndex: number };

const childFields = new Map<string, string[]>([['block', ['commands']], ['for', ['body']], ['if', ['onFalse', 'onTrue']], ['while', ['body']]]);

export function commitSceneOptionMutation({ expectedChoice, index, mutation }: { expectedChoice: BaseCommand; index?: null | number; mutation: OptionIntent }): boolean {
    const writer = isWriterScenePath(useProjectStore.getState().activeFile) || isWriterScenePath(useWorkbenchStore.getState().activeTab()?.path);
    if (!writer) return false;
    try {
        const path = useProjectStore.getState().activeFile;
        if (!path) throw new Error('The writer source is not loaded. Reopen it before editing choice options.');
        closeSceneDocumentHistoryGroup(path);
        const record = flushSceneDocument(path, 'pending');
        if (record?.status !== 'settled') throw new Error('The writer source is not available. Reopen it before editing choice options.');
        if (useWorkbenchStore.getState().activeTab()?.path !== record.path) throw new Error('Wait for the selected source document to finish opening.');
        if (!record.result.success) throw new Error(formatSceneDocumentErrors(record.result));
        const script = useScriptStore.getState();
        const choicePath: ScriptPath | undefined = index === null || index === undefined ? script.selectedNodePath : [...script.scopePath, index];
        if (!choicePath || getAtPath<BaseCommand>(record.result.scene.commands, choicePath)?.type !== 'choice') throw new Error('Select a current choice command before editing its options.');
        if (getAtPath(script.rootScript, choicePath) !== expectedChoice
            || JSON.stringify(script.selectedNodePath) !== JSON.stringify(choicePath)) throw new Error('The selected choice changed. Retry the option edit from the current inspector.');
        const initial = record.result;
        transactSceneDocument(record, () => {
            const edit: SourceOptionEdit = mutation.kind === 'insert-option'
                ? { choicePath, index: mutation.index, kind: mutation.kind, option: withOptionIds(mutation.option) }
                : (mutation.kind === 'delete-option'
                    ? { kind: mutation.kind, path: [...choicePath, 'options', mutation.optionIndex] }
                    : { choicePath, index: mutation.index, kind: mutation.kind, path: [...choicePath, 'options', mutation.optionIndex] });
            const result = editSceneSource(initial.document, [edit], record.text);
            if (!result.success) throw new Error(result.error);
            return result;
        });
    } catch (error) {
        useEditorStore.getState().announceOperationStatus(error instanceof Error ? error.message : 'The choice option edit could not be applied.', 'error');
    }
    return true;
}

function assignId(owner: Record<string, unknown>, field: 'id' | 'labelId' | 'lineId', type: string): void {
    if (typeof owner[field] !== 'string' || !owner[field].trim()) owner[field] = `${type}.${crypto.randomUUID()}`;
}

function identifyCommand(command: BaseCommand): void {
    if (command.type === 'dialogue') assignId(command, 'lineId', 'dialogue');
    if (command.type === 'choice' && Array.isArray(command.options)) {
        assignId(command, 'id', 'choice');
        for (const option of command.options as SourceChoiceOption[]) identifyOption(option);
    }
    for (const field of childFields.get(command.type) ?? []) {
        if (Array.isArray(command[field])) for (const child of command[field] as BaseCommand[]) identifyCommand(child);
    }
}

function identifyOption(option: SourceChoiceOption): void {
    assignId(option, 'id', 'option');
    assignId(option, 'labelId', 'option');
    if (Array.isArray(option.commands)) for (const command of option.commands) identifyCommand(command);
}

function withOptionIds(option: SourceChoiceOption): SourceChoiceOption {
    const copy: SourceChoiceOption = structuredClone({ ...option });
    identifyOption(copy);
    return copy;
}
