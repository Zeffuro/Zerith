import type { SourceEdit, SourceEditResult, SourceIdAllocator } from './editTypes';
import type { SceneSourceDocument, SourcePath } from './types';

import { SchemaRegistry } from '../schemas';
import { commandChildKeys } from './commandStructure';
import { isRecord } from './editModel';
import { parseSceneSource } from './sceneSource';
import { editParsedSceneSource } from './sourceEdits';

export function materializeSceneSourceIds(document: SceneSourceDocument, allocateId: SourceIdAllocator, currentText = document.sourceText): SourceEditResult {
    if (currentText !== document.sourceText) return { error: 'Source changed since this document was parsed.', success: false };
    if (document.format !== 'zerith') return { error: 'Assign writer IDs only in writer source; JSON uses its existing editor.', success: false };
    try {
        const revision = SchemaRegistry.revision;
        const parsed = parseSceneSource(currentText, { format: document.format, path: document.path });
        if (!parsed.success) return { error: 'Fix source diagnostics before assigning stable IDs.', success: false };
        const edits: SourceEdit[] = [];
        const allocate = (owner: Record<string, unknown>, path: SourcePath, field: 'id' | 'labelId' | 'lineId', type: 'choice' | 'dialogue' | 'option') => {
            if (typeof owner[field] === 'string' && owner[field].trim()) return;
            const value = allocateId({ field, path: [...path, field], type });
            if (typeof value !== 'string' || !value.trim() || value !== value.trim()) throw new Error('The ID allocator must return a nonempty stable string without surrounding whitespace.');
            edits.push({ kind: 'set-field', path: [...path, field], value });
        };
        const visit = (commands: unknown[], parentPath: SourcePath): void => {
            for (const [index, command] of commands.entries()) {
                if (!isRecord(command)) continue;
                const path = [...parentPath, index];
                if (command.type === 'dialogue') allocate(command, path, 'lineId', 'dialogue');
                if (command.type === 'choice') {
                    allocate(command, path, 'id', 'choice');
                    if (Array.isArray(command.options)) {
                        for (const [optionIndex, option] of (command.options as unknown[]).entries()) {
                            if (!isRecord(option)) continue;
                            const optionPath = [...path, 'options', optionIndex];
                            allocate(option, optionPath, 'id', 'option');
                            allocate(option, optionPath, 'labelId', 'option');
                            if (Array.isArray(option.commands)) visit(option.commands, [...optionPath, 'commands']);
                        }
                    }
                }
                for (const key of commandChildKeys(String(command.type))) if (Array.isArray(command[key])) visit(command[key], [...path, key]);
            }
        };
        visit(parsed.scene.commands, []);
        const result: SourceEditResult = edits.length === 0 ? { ...parsed, sourceText: currentText } : editParsedSceneSource(parsed, edits);
        return SchemaRegistry.revision === revision ? result : { error: 'Command schemas changed while assigning stable IDs. Retry the edit.', success: false };
    } catch (error) {
        return { error: error instanceof Error ? error.message : 'Stable IDs could not be allocated.', success: false };
    }
}
