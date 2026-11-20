import type { BaseCommand } from '../types/Commands';
import type { SourceAssignmentEdit } from './assignmentEdits';
import type { SourceOptionEdit } from './optionEdits';
import type { SceneSourceResult, SourcePath } from './types';

export type SourceEdit =
    | { command: BaseCommand; index: number; kind: 'insert-command'; parentPath: SourcePath }
    | { index: number; kind: 'move-command'; parentPath: SourcePath; path: SourcePath }
    | { kind: 'delete-command'; path: SourcePath }
    | { kind: 'set-field'; path: SourcePath; value: unknown }
    | { kind: 'unset-field'; path: SourcePath }
    | SourceAssignmentEdit
    | SourceOptionEdit;

export type SourceEditResult =
    | { error: string; success: false }
    | ({ sourceText: string } & Extract<SceneSourceResult, { success: true }>);

export type SourceIdAllocator = (request: SourceIdRequest) => string;

export interface SourceIdRequest {
    field: 'id' | 'labelId' | 'lineId';
    path: SourcePath;
    type: 'choice' | 'dialogue' | 'option';
}

export interface TextChange {
    end: number;
    order?: number;
    start: number;
    text: string;
}
