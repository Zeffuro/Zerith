import { indexJsonValues, parseSceneSource } from '@zeffuro/zerith-core/source';

import type { ScriptPath } from '../utils/scriptPathUtilities';
import type { ReferenceLocation } from './referenceScanner/types';

import { formatAssetReferenceReplacement, normalizeAssetReferenceForFile } from './assetReferenceRewrite';

type AssetRefactorEdit = {
    after: string;
    before: string;
    end: number;
    start: number;
};

type AssetRefactorEditRequest = {
    filePath: string;
    newAssetUrl: string;
    oldAssetUrl: string;
    projectPath: string;
    references: readonly ReferenceLocation[];
    text: string;
};

type SourceRange = {
    encoding?: 'identifier' | 'json';
    end: number;
    path: ScriptPath;
    start: number;
};

export function indexAssetRefactorStrings(filePath: string, text: string) {
    return indexSourceRanges(filePath, text).flatMap(range => {
        const value = stringValue(text, range);
        return value === undefined ? [] : [{ end: range.end, path: range.path, start: range.start, value }];
    });
}

export function previewAssetRefactorEdits(request: AssetRefactorEditRequest) {
    const { filePath, references, text } = request;
    const rangesByPath = new Map<string, SourceRange[]>();
    for (const range of indexSourceRanges(filePath, text)) {
        const key = JSON.stringify(range.path);
        const ranges = rangesByPath.get(key) ?? [];
        ranges.push(range);
        rangesByPath.set(key, ranges);
    }

    const edits: AssetRefactorEdit[] = [];
    const visited = new Set<string>();
    for (const reference of references) {
        if (reference.filePath.replaceAll('\\', '/') !== filePath.replaceAll('\\', '/')) {
            throw new Error(`Reference belongs to another file (${reference.filePath}).`);
        }
        const key = JSON.stringify(reference.path);
        if (visited.has(key)) continue;
        visited.add(key);
        const range = exactSourceRange(rangesByPath, reference.path);
        const value = stringValue(text, range);
        if (value === undefined || normalizeAssetReferenceForFile(value, request) !== request.oldAssetUrl) {
            throw new Error(`The source value at ${key} no longer matches ${request.oldAssetUrl}.`);
        }
        const replacement = formatAssetReferenceReplacement(value, request);
        if (normalizeAssetReferenceForFile(replacement, request) !== request.newAssetUrl) {
            throw new Error(`The new value at ${key} does not resolve to ${request.newAssetUrl}.`);
        }
        if (replacement === value) continue;
        if (range.encoding === 'identifier') throw new Error(`The asset value at ${key} must be a quoted string.`);
        const { end, start } = range;
        edits.push({ after: JSON.stringify(replacement), before: text.slice(start, end), end, start });
    }

    edits.sort((left, right) => left.start - right.start);
    const parts: string[] = [];
    let cursor = 0;
    for (const edit of edits) {
        if (edit.start < cursor) throw new Error('Asset reference source tokens overlap.');
        parts.push(text.slice(cursor, edit.start), edit.after);
        cursor = edit.end;
    }
    parts.push(text.slice(cursor));
    const after = parts.join('');
    if (isWriterFile(filePath) && edits.length > 0) parseWriterScene(filePath, after);
    return { after, before: text, edits, filePath };
}

function exactSourceRange(rangesByPath: ReadonlyMap<string, SourceRange[]>, path: ScriptPath): SourceRange {
    const key = JSON.stringify(path);
    for (let length = 1; length <= path.length; length++) {
        const ranges = rangesByPath.get(JSON.stringify(path.slice(0, length)));
        if (ranges && ranges.length > 1) throw new Error(`Ambiguous source tokens at ${key}.`);
    }
    const range = rangesByPath.get(key)?.[0];
    if (!range || path.length === 0) throw new Error(`No editable source token at ${key}.`);
    return range;
}

function indexSourceRanges(filePath: string, text: string): SourceRange[] {
    if (isWriterFile(filePath)) {
        const ranges = parseWriterScene(filePath, text).mappings.flatMap(mapping => mapping.kind === 'command' ? [] : [{
            encoding: mapping.encoding,
            end: mapping.span.end.offset,
            path: mapping.path,
            start: mapping.span.start.offset,
        }]);
        return ranges.flatMap((range, index) => {
            // Structured Writer set and if expressions have only an outer mapping.
            if ((text[range.start] === '{' || text[range.start] === '[')
                && (ranges[index + 1]?.start ?? text.length) >= range.end) {
                return [range, ...indexJsonValues(text, range.start, range.path).slice(1)];
            }
            return [range];
        });
    }
    if (!/\.json$/iu.test(filePath)) throw new Error(`Unsupported asset reference file (${filePath}).`);
    const start = /^[\t\n\r ]*/u.exec(text)![0].length;
    const ranges = indexJsonValues(text, start);
    if (/[^\t\n\r ]/u.test(text.slice(ranges[0].end))) throw new SyntaxError('Unexpected text after JSON value.');
    return ranges;
}

function isWriterFile(filePath: string): boolean {
    return /\.zerith$/iu.test(filePath);
}

function parseWriterScene(filePath: string, text: string) {
    const parsed = parseSceneSource(text, { format: 'zerith', path: filePath });
    if (!parsed.success) {
        const message = parsed.diagnostics.find(diagnostic => diagnostic.severity === 'error')?.message;
        throw new SyntaxError(message ?? 'Invalid Writer scene.');
    }
    return parsed.document;
}

function stringValue(text: string, range: SourceRange): string | undefined {
    if (range.encoding === 'identifier') return text.slice(range.start, range.end);
    if (text[range.start] !== '"') return undefined;
    return JSON.parse(text.slice(range.start, range.end)) as string;
}
