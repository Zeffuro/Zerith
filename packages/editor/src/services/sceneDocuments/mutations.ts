import type { BaseCommand } from '@zeffuro/zerith-core';
import type { SourceEdit } from '@zeffuro/zerith-core/source';

import { editSceneSource, materializeSceneSourceIds } from '@zeffuro/zerith-core/source';

import type { EditorNode } from '../../types/EditorNode';
import type { ScriptPath } from '../../utils/scriptPathUtilities';
import type { SceneDocumentRecord } from './types';

import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { getAtPath, getNodeIndex, getParentArrayPath } from '../../utils/scriptPathUtilities';
import { isRecord } from '../../utils/typeGuards';
import { activeSceneDocument, transactSceneDocument } from './authority';
import { flushSceneDocument } from './compilation';
import { closeSceneDocumentHistoryGroup } from './history';
import { formatSceneDocumentErrors, isWriterScenePath, sceneDocumentKey } from './reader';

const commandChildren = new Map<string, readonly string[]>([
    ['block', ['commands']], ['for', ['body']], ['if', ['onFalse', 'onTrue']], ['while', ['body']],
]);

export type SceneMutation =
    | { index: number; kind: 'move'; parentPath: ScriptPath; paths: ScriptPath[] }
    | { index?: number; kind: 'insert'; node: EditorNode; parentPath: ScriptPath }
    | { kind: 'delete' | 'duplicate'; paths: ScriptPath[] }
    | { kind: 'patch'; patch: Record<string, unknown>; path: ScriptPath }
    | { kind: 'unsupported'; operation: string };

export function commitSceneMutation(mutation: SceneMutation): boolean {
    const writer = isWriterScenePath(useProjectStore.getState().activeFile) || isWriterScenePath(useWorkbenchStore.getState().activeTab()?.path);
    if (!writer) return false;
    try {
        const project = useProjectStore.getState();
        const path = project.activeFile;
        if (!path) throw new Error('The writer source is not loaded. Reopen it before editing.');
        const tabId = useWorkbenchStore.getState().activeTab()?.id;
        const epoch = project.sceneDocuments?.[sceneDocumentKey(path)]?.epoch;
        const before = useScriptStore.getState().rootScript;
        closeSceneDocumentHistoryGroup(path);
        const record = flushSceneDocument(path, 'pending');
        if (record?.status !== 'settled') throw new Error('The writer source is not available. Reopen it before editing.');
        const currentProject = useProjectStore.getState();
        const activeTab = useWorkbenchStore.getState().activeTab();
        if (currentProject.projectGeneration !== project.projectGeneration || currentProject.activeFile !== path
            || activeTab?.id !== tabId || activeTab?.path !== record.path || (epoch !== undefined && record.epoch !== epoch)) {
            throw new Error('Wait for the selected source document to finish opening.');
        }
        if (!record.result.success) throw new Error(formatSceneDocumentErrors(record.result));
        const current = useScriptStore.getState().rootScript;
        if (before !== current && (mutation.kind !== 'patch' || !samePatchTarget(before, current, mutation))) {
            throw new Error('The source changed before this visual edit. Select the current command and retry.');
        }
        if (mutation.kind === 'unsupported') throw new Error(`${mutation.operation} is unavailable for writer source. Edit the source directly.`);
        const initial = record.result;
        transactSceneDocument(record, () => {
            const edits = mutationEdits(mutation, initial.scene.commands);
            const result = editSceneSource(initial.document, edits, record.text);
            if (!result.success) throw new Error(result.error);
            const needsIds = (mutation.kind === 'insert' || mutation.kind === 'duplicate') && missingStableIds(result.scene.commands);
            const identified = needsIds ? materializeSceneSourceIds(result.document, allocateId, result.sourceText) : result;
            if (!identified.success) throw new Error(identified.error);
            return identified;
        });
        if (mutation.kind !== 'patch') useScriptStore.setState({ scopePath: [], selectedNodeIndex: undefined, selectedNodePath: undefined });
    } catch (error) {
        useEditorStore.getState().announceOperationStatus(error instanceof Error ? error.message : 'The source edit could not be applied.', 'error');
    }
    return true;
}

export function materializeActiveSceneIds(): void {
    const record = activeSceneDocument();
    if (!record) return;
    materializeSceneIds(record.path);
}

export function materializeSceneIds(path: string, settled?: SceneDocumentRecord): void {
    closeSceneDocumentHistoryGroup(path);
    const record = settled ?? flushSceneDocument(path, 'pending');
    if (record?.status !== 'settled') return;
    if (!record.result.success) return;
    transactSceneDocument(record, () => {
        const result = materializeSceneSourceIds(record.result.document, allocateId, record.text);
        if (!result.success) throw new Error(result.error);
        return result;
    });
}

function allocateId(request: { type: string }): string {
    return `${request.type}.${crypto.randomUUID()}`;
}

function fieldEdits(path: ScriptPath, previous: unknown, value: unknown): SourceEdit[] {
    if (Object.is(previous, value)) return [];
    if (value === undefined) return previous === undefined ? [] : [{ kind: 'unset-field', path }];
    if (isRecord(previous) && isRecord(value)) {
        const omitted = Object.keys(previous).find(field => !Object.hasOwn(value, field));
        if (omitted) throw new Error(`Removing nested field ${[...path, omitted].join('.')} requires an explicit unset. Edit the source directly.`);
        return Object.entries(value).flatMap(([field, child]) => fieldEdits([...path, field], previous[field], child));
    }
    if (Array.isArray(previous) && Array.isArray(value)) {
        if (previous.length !== value.length) throw new Error('Changing this collection shape requires a source edit.');
        return value.flatMap((child, index) => fieldEdits([...path, index], previous[index], child));
    }
    return [{ kind: 'set-field', path, value }];
}

function missingStableIds(commands: BaseCommand[]): boolean {
    let missing = false;
    for (const command of commands) visitStableIds(command, (owner, field) => {
        if (typeof owner[field] !== 'string' || !owner[field].trim()) missing = true;
    });
    return missing;
}

function mutationEdits(mutation: Exclude<SceneMutation, { kind: 'unsupported' }>, commands: BaseCommand[]): SourceEdit[] {
    switch (mutation.kind) {
        case 'delete': {
            return mutation.paths.map(path => ({ kind: 'delete-command', path }));
        }
        case 'duplicate': {
            return mutation.paths.map(path => {
                const command = getAtPath<BaseCommand>(commands, path);
                if (!command) throw new Error('The command to duplicate is no longer available.');
                return { command: withStableIds(command, true), index: getNodeIndex(path) + 1, kind: 'insert-command', parentPath: getParentArrayPath(path) };
            });
        }
        case 'insert': {
            const parent = getAtPath<unknown[]>(commands, mutation.parentPath);
            if (!Array.isArray(parent)) throw new Error('The insertion target is no longer available.');
            return [{ command: withStableIds(mutation.node), index: mutation.index ?? parent.length, kind: 'insert-command', parentPath: mutation.parentPath }];
        }
        case 'move': {
            return mutation.paths.map(path => ({ index: mutation.index, kind: 'move-command', parentPath: mutation.parentPath, path }));
        }
        case 'patch': {
            const command = getAtPath<BaseCommand>(commands, mutation.path);
            return Object.entries(mutation.patch).flatMap(([field, value]): SourceEdit[] => {
                const path = [...mutation.path, field];
                if (command?.type === 'dialogue' && field === 'presentation' && value !== undefined) return [{ kind: 'set-field', path, value }];
                return fieldEdits(path, getAtPath(commands, path), value);
            });
        }
    }
}

function samePatchTarget(before: EditorNode[], current: EditorNode[], { patch, path }: Extract<SceneMutation, { kind: 'patch' }>): boolean {
    const previous = getAtPath<Record<string, unknown>>(before, path);
    const next = getAtPath<Record<string, unknown>>(current, path);
    if (!previous || !next || previous.type !== next.type) return false;
    if (next.type === 'dialogue' && Object.hasOwn(patch, 'presentation')
        && JSON.stringify(previous.presentation) !== JSON.stringify(next.presentation)) return false;
    const field = previous.type === 'dialogue' ? 'lineId' : (previous.type === 'choice' ? 'id' : undefined);
    const identity = field && previous[field];
    if (!field || typeof identity !== 'string' || !identity.trim()) return JSON.stringify(previous) === JSON.stringify(next);
    if (next[field] !== identity) return false;
    const count = (commands: EditorNode[]) => {
        let matches = 0;
        for (const command of commands) visitStableIds(command, (owner, key) => {
            if (owner.type === previous.type && key === field && owner[key] === identity) matches++;
        });
        return matches;
    };
    return count(before) === 1 && count(current) === 1;
}

function visitStableIds(command: BaseCommand, visit: (owner: Record<string, unknown>, field: 'id' | 'labelId' | 'lineId', type: string) => void): void {
    if (command.type === 'dialogue') visit(command, 'lineId', 'dialogue');
    if (command.type === 'choice') {
        visit(command, 'id', 'choice');
        if (Array.isArray(command.options)) {
            for (const option of command.options as Record<string, unknown>[]) {
                visit(option, 'id', 'option');
                visit(option, 'labelId', 'option');
                if (Array.isArray(option.commands)) for (const child of option.commands as BaseCommand[]) visitStableIds(child, visit);
            }
        }
    }
    const fields = commandChildren.get(command.type) ?? [];
    for (const field of fields) {
        if (Array.isArray(command[field])) for (const child of command[field] as BaseCommand[]) visitStableIds(child, visit);
    }
}

function withStableIds(command: BaseCommand, fresh = false): BaseCommand {
    const copy = structuredClone(command);
    visitStableIds(copy, (owner, field, type) => {
        if (fresh || typeof owner[field] !== 'string' || !owner[field].trim()) owner[field] = allocateId({ type });
    });
    return copy;
}
