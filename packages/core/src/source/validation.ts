import type { BaseCommand } from '../types/Commands';
import type { SceneFile } from '../types/GameManifest';
import type { SceneSourceDocument, SourceDiagnostic, SourcePath, SourceSpan } from './types';

import { SchemaRegistry } from '../schemas';
import { commandChildKeys } from './commandStructure';
import { createSourceLocator } from './sourceText';

export function validateSourceScene(scene: SceneFile, document: SceneSourceDocument): SourceDiagnostic[] {
    const diagnostics: SourceDiagnostic[] = [];
    const lineIds = new Set<string>();
    const choiceIds = new Set<string>();
    const locate = createSourceLocator(document.sourceText);
    const spans = new Map(document.mappings.map(entry => [JSON.stringify(entry.path), entry.span]));
    const spanFor = (path: SourcePath): SourceSpan => {
        let current = path;
        while (current.length > 0) {
            const span = spans.get(JSON.stringify(current));
            if (span) return span;
            current = current.slice(0, -1);
        }
        return locate(0, document.sourceText.length);
    };
    const diagnostic = (code: string, message: string, path: SourcePath, severity: SourceDiagnostic['severity'] = 'error') => {
        diagnostics.push({ code, message, severity, span: spanFor(path) });
    };
    const identifier = (value: unknown, path: SourcePath, seen: Set<string>, required = false) => {
        if (typeof value !== 'string' || !value.trim()) {
            if (required) diagnostic('missing-id', 'Assign a stable ID before relying on localization or read tracking.', path, 'warning');
            return;
        }
        if (seen.has(value)) diagnostic('duplicate-id', `Duplicate stable ID ${value}.`, path);
        seen.add(value);
    };
    const visit = (value: unknown, path: SourcePath, depth: number): void => {
        if (depth > 64) { diagnostic('nesting-limit', 'Command nesting exceeds 64 levels.', path); return; }
        if (!isRecord(value) || typeof value.type !== 'string') {
            diagnostic('invalid-command', 'Expected a command object with a string type.', path);
            return;
        }
        const command = value as BaseCommand;
        const schema = SchemaRegistry.get(command.type);
        if (schema) {
            const result = schema.safeParse(withoutChildren(command));
            if (!result.success) {
                for (const issue of result.error.issues) {
                    diagnostic('invalid-command-field', issue.message, [...path, ...issue.path.map(segment => typeof segment === 'number' ? segment : String(segment))]);
                }
            }
        }
        if (command.type === 'dialogue') identifier(command.lineId, [...path, 'lineId'], lineIds, true);
        if (command.type === 'choice') {
            identifier(command.id, [...path, 'id'], choiceIds);
            if (Array.isArray(command.options)) {
                const optionIds = new Set<string>();
                for (const [index, option] of (command.options as unknown[]).entries()) {
                    if (!isRecord(option)) continue;
                    const optionPath = [...path, 'options', index];
                    identifier(option.id, [...optionPath, 'id'], optionIds);
                    identifier(option.labelId, [...optionPath, 'labelId'], lineIds, true);
                    visitCollection(option.commands, [...optionPath, 'commands'], depth);
                }
            }
        }
        for (const key of commandChildKeys(command.type)) visitCollection(command[key], [...path, key], depth);
    };
    const visitCollection = (value: unknown, path: SourcePath, depth: number): void => {
        if (value === undefined) return;
        if (!Array.isArray(value)) { diagnostic('invalid-command-list', 'Expected a command array.', path); return; }
        for (const [index, command] of (value as unknown[]).entries()) visit(command, [...path, index], depth + 1);
    };
    visitCollection(scene.commands, [], 0);
    return diagnostics;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function withoutChildren(command: BaseCommand): BaseCommand {
    const shallow = { ...command };
    for (const key of commandChildKeys(command.type)) {
        if (Array.isArray(shallow[key])) shallow[key] = [];
    }
    if (command.type === 'choice' && Array.isArray(command.options)) {
        shallow.options = command.options.map((option: unknown) => isRecord(option) && Array.isArray(option.commands) ? { ...option, commands: [] } : option);
    }
    return shallow;
}
