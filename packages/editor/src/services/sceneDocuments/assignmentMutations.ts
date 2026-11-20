import type { SetCommand } from '@zeffuro/zerith-core';
import type { SourceAssignmentEdit } from '@zeffuro/zerith-core/source';

import { editSceneSource } from '@zeffuro/zerith-core/source';

import { executeInspectorFieldPatchAction } from '../../store/actions/inspectorFieldActions';
import { useProjectStore, useScriptStore } from '../../store/storeBootstrap';
import { useEditorStore } from '../../store/useEditorStore';
import { useWorkbenchStore } from '../../store/useWorkbenchStore';
import { getAtPath } from '../../utils/scriptPathUtilities';
import { transactSceneDocument } from './authority';
import { flushSceneDocument } from './compilation';
import { closeSceneDocumentHistoryGroup } from './history';
import { formatSceneDocumentErrors, isWriterScenePath } from './reader';

type AssignmentChange =
    | { op: 'add' | 'set' | 'sub'; value: unknown }
    | { op: 'toggle' };

export function executeAssignmentMutation(change: AssignmentChange, node: SetCommand, index?: null | number): boolean {
    try {
        if (change.op !== 'toggle' && (!Object.hasOwn(change, 'value') || change.value === undefined)) {
            throw new Error('Choose an explicit value before leaving toggle.');
        }
        const activeFile = useProjectStore.getState().activeFile;
        const writer = isWriterScenePath(activeFile) || isWriterScenePath(useWorkbenchStore.getState().activeTab()?.path);
        if (writer && activeFile) closeSceneDocumentHistoryGroup(activeFile);
        const record = writer && activeFile ? flushSceneDocument(activeFile, 'pending') : undefined;
        if (writer) {
            if (record?.status !== 'settled' || useWorkbenchStore.getState().activeTab()?.path !== record.path) throw new Error('Wait for the selected source document to finish opening.');
            if (!record.result.success) throw new Error(formatSceneDocumentErrors(record.result));
        }
        const project = useProjectStore.getState();
        const script = useScriptStore.getState();
        const path = project.editingAllMacrosFile || index === null || index === undefined ? script.selectedNodePath : [...script.scopePath, index];
        if (!path) throw new Error('Select the assignment before editing it.');
        const current = project.editingAllMacrosFile
            ? getAtPath(project.macroEntries[Number(path[0])]?.commands, path.slice(2))
            : getAtPath(script.rootScript, path);
        if (current !== node || node.type !== 'set') throw new Error('The selected assignment changed. Retry the edit.');
        if (writer) {
            if (record?.status !== 'settled') throw new Error('The writer source is not available. Retry the edit.');
            if (!record.result.success) throw new Error(formatSceneDocumentErrors(record.result));
            const initial = record.result;
            const edit: SourceAssignmentEdit = change.op === 'toggle'
                ? { kind: 'set-assignment', op: 'toggle', path }
                : { kind: 'set-assignment', op: change.op, path, value: change.value };
            transactSceneDocument(record, () => {
                const result = editSceneSource(initial.document, [edit], record.text);
                if (!result.success) throw new Error(result.error);
                return result;
            });
        } else {
            executeInspectorFieldPatchAction({ index, patch: { op: change.op, value: change.op === 'toggle' ? undefined : change.value } });
        }
        return true;
    } catch (error) {
        useEditorStore.getState().announceOperationStatus(error instanceof Error ? error.message : 'The assignment could not be edited.', 'error');
        return false;
    }
}
