import type { BaseCommand } from '../types/Commands';
import type { SceneFile } from '../types/GameManifest';
import type { SceneSourceDocument, SceneSourceOptions, SceneSourceResult, SourceDiagnostic, SourcePath } from './types';

import { SceneFileEnvelopeSchema } from '../schemas';
import { parseAuthoringSceneEnvelope } from '../schemas/authoringNormalization';
import { commandChildKeys } from './commandStructure';
import { indexJsonValues, whitespaceEnd } from './jsonSyntax';
import { parseWriterSource } from './parser';
import { createSourceLocator } from './sourceText';
import { validateSourceScene } from './validation';

export function parseSceneSource(sourceText: string, options: SceneSourceOptions = {}): SceneSourceResult {
    const format = options.format ?? (/\.zerith(?:[?#].*)?$/iu.test(options.path ?? '') ? 'zerith' : 'json');
    const parsed = format === 'zerith' ? parseWriterSource(sourceText, options) : parseJsonSource(sourceText, options);
    if (!parsed.scene) return { diagnostics: parsed.diagnostics, document: parsed.document, success: false };
    const diagnostics = [...parsed.diagnostics, ...validateSourceScene(parsed.scene, parsed.document)];
    addNestedCommandMappings(parsed.scene.commands, [], parsed.document);
    return diagnostics.some(diagnostic => diagnostic.severity === 'error')
        ? { diagnostics, document: parsed.document, success: false }
        : { diagnostics, document: parsed.document, scene: parsed.scene, success: true };
}

function addNestedCommandMappings(commands: unknown[], path: SourcePath, document: SceneSourceDocument): void {
    const commandKeys = new Set(document.mappings.filter(mapping => mapping.kind === 'command').map(mapping => JSON.stringify(mapping.path)));
    const fields = new Map(document.mappings.map(mapping => [JSON.stringify(mapping.path), mapping]));
    const visit = (commands: unknown[], path: SourcePath, depth = 0): void => {
    if (depth > 64) return;
    for (const [index, command] of commands.entries()) {
        if (!command || typeof command !== 'object' || Array.isArray(command)) continue;
        const commandPath = [...path, index];
        const commandKey = JSON.stringify(commandPath);
        if (!commandKeys.has(commandKey)) {
            const field = fields.get(commandKey);
            if (field) {
                commandKeys.add(commandKey);
                document.mappings.push({ kind: 'command', path: commandPath, span: field.span });
                if (document.format === 'json') document.nodes.push({ children: [], kind: 'command', path: commandPath, span: field.span });
            }
        }
        const record = command as Record<string, unknown>;
        for (const key of commandChildKeys(typeof record.type === 'string' ? record.type : '')) {
            if (Array.isArray(record[key])) visit(record[key], [...commandPath, key], depth + 1);
        }
        if (record.type === 'choice' && Array.isArray(record.options)) {
            for (const [optionIndex, option] of (record.options as unknown[]).entries()) {
                if (option && typeof option === 'object' && 'commands' in option && Array.isArray(option.commands)) {
                    visit(option.commands, [...commandPath, 'options', optionIndex, 'commands'], depth + 1);
                }
            }
        }
    }
    };
    visit(commands, path);
}

function parseJsonSource(sourceText: string, options: SceneSourceOptions): {
    diagnostics: SourceDiagnostic[];
    document: SceneSourceDocument;
    scene?: SceneFile;
} {
    const locate = createSourceLocator(sourceText);
    const document: SceneSourceDocument = { format: 'json', mappings: [], nodes: [], path: options.path, sourceText };
    try {
        const value: unknown = JSON.parse(sourceText);
        let scene: SceneFile;
        if (Array.isArray(value)) scene = { commands: value as BaseCommand[] };
        else {
            const result = parseAuthoringSceneEnvelope(value, SceneFileEnvelopeSchema);
            if (!result.success) {
                return { diagnostics: [{ code: 'invalid-scene', message: 'Expected a command array or scene object with a commands array.', severity: 'error', span: locate(0, sourceText.length) }], document };
            }
            scene = result.data as SceneFile;
        }
        for (const range of indexJsonValues(sourceText, whitespaceEnd(sourceText, 0))) {
            const path = Array.isArray(value) ? range.path : (range.path[0] === 'commands' ? range.path.slice(1) : undefined);
            if (!path) continue;
            const kind = path.at(-1) === 'label' && path.includes('options') ? 'choice-label' : 'field';
            document.mappings.push({ encoding: 'json', kind, path, span: locate(range.start, range.end) });
        }
        return { diagnostics: [], document, scene };
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Invalid JSON.';
        const match = /position (\d+)/u.exec(message);
        const offset = match ? Number(match[1]) : (/end of JSON/iu.test(message) ? sourceText.length : 0);
        return { diagnostics: [{ code: 'invalid-json', message, severity: 'error', span: locate(offset, Math.min(offset + 1, sourceText.length)) }], document };
    }
}
