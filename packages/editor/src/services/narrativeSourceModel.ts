import type { Script } from '@zeffuro/zerith-core';
import type { SourceSpan } from '@zeffuro/zerith-core/source';

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';
import { parseSceneSource } from '@zeffuro/zerith-core/source';

import type { NarrativeCommand } from './narrativeDebugModel';
import type { NarrativeSourceDescriptor } from './narrativeSourceBacking';

import { narrativeDataSignature, narrativeUnitSignature } from './narrativeDebugModel';
import { findNarrativeJsonRange } from './narrativeJsonRanges';

export type NarrativeSourceLocation = { file: string; format: 'json' | 'zerith'; path: readonly (number | string)[]; span: SourceSpan; text: string };
export function resolveNarrativeSource(command: NarrativeCommand, descriptor: NarrativeSourceDescriptor, text: string): NarrativeSourceLocation | undefined {
    const origin = command.execution.provenance.origin;
    if (origin.kind !== 'authored' || !command.sourceSignature || !command.unitSignature || origin.address.unit.kind !== descriptor.unit.kind
        || origin.address.unit.name !== descriptor.unit.name || text.length > 8 * 1024 * 1024) return;
    const revision = SchemaRegistry.revision;
    let source = text;
    let offset = 0;
    let prefix = [...descriptor.prefix];
    let raw: unknown;
    if (descriptor.format === 'json') {
        raw = JSON.parse(text) as unknown;
        for (const key of prefix) raw = own(raw, key);
        if (!Array.isArray(raw) && (descriptor.container.endsWith('macro') || !Array.isArray(own(raw, 'commands')))) return;
        const range = findNarrativeJsonRange(text, prefix);
        if (!range) return;
        offset = range.start;
        source = text.slice(range.start, range.end);
        if (!Array.isArray(raw)) prefix = [...prefix, 'commands'];
    }
    const result = parseSceneSource(source, { format: descriptor.format, path: descriptor.file, sceneName: descriptor.unit.name });
    if (!result.success || SchemaRegistry.revision !== revision || narrativeUnitSignature(result.scene.commands) !== command.unitSignature) return;
    if (descriptor.format === 'json') {
        const commands = Array.isArray(raw) ? raw : own(raw, 'commands');
        if (narrativeUnitSignature(commands as Script) !== command.unitSignature) return;
    }
    let selected: unknown = result.scene.commands;
    for (const part of origin.address.path) selected = own(selected, String(part));
    if (!selected || narrativeDataSignature(selected) !== command.sourceSignature) return;
    const mapping = result.document.mappings.find(entry => entry.kind === 'command' && JSON.stringify(entry.path) === JSON.stringify(origin.address.path));
    if (!mapping) return;
    return Object.freeze({ file: descriptor.file, format: descriptor.format, path: Object.freeze([...prefix, ...origin.address.path]),
        span: Object.freeze({ end: Object.freeze(position(text, offset + mapping.span.end.offset)), start: Object.freeze(position(text, offset + mapping.span.start.offset)) }), text });
}

function own(record: unknown, key: string): unknown {
    return record && typeof record === 'object' ? Object.getOwnPropertyDescriptor(record, key)?.value : undefined;
}

function position(text: string, offset: number) {
    const before = text.slice(0, offset);
    const line = before.split('\n').length;
    return { column: offset - before.lastIndexOf('\n'), line, offset };
}
