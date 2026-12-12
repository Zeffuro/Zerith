import type { SourcePath } from './types';

export interface JsonTokenValue {
    end: number;
    value: unknown;
}

export interface JsonValueRange {
    end: number;
    path: SourcePath;
    start: number;
}

export function indexJsonValues(text: string, start = 0, path: SourcePath = [], onKey?: (range: JsonValueRange) => void): JsonValueRange[] {
    const ranges: JsonValueRange[] = [];
    const visit = (offset: number, currentPath: SourcePath, depth = 0): number => {
        if (depth > 128) throw new SyntaxError('JSON nesting exceeds 128 levels.');
        const token = readJsonValue(text, offset);
        ranges.push({ end: token.end, path: currentPath, start: offset });
        if (text[offset] === '{') {
            let cursor = whitespaceEnd(text, offset + 1);
            while (text[cursor] !== '}') {
                const key = readJsonValue(text, cursor);
                const childPath = [...currentPath, String(key.value)];
                onKey?.({ end: key.end, path: childPath, start: cursor });
                cursor = whitespaceEnd(text, key.end);
                cursor = whitespaceEnd(text, cursor + 1);
                cursor = visit(cursor, childPath, depth + 1);
                cursor = whitespaceEnd(text, cursor);
                if (text[cursor] !== ',') break;
                cursor = whitespaceEnd(text, cursor + 1);
            }
        } else if (text[offset] === '[') {
            let cursor = whitespaceEnd(text, offset + 1);
            let index = 0;
            while (text[cursor] !== ']') {
                cursor = visit(cursor, [...currentPath, index++], depth + 1);
                cursor = whitespaceEnd(text, cursor);
                if (text[cursor] !== ',') break;
                cursor = whitespaceEnd(text, cursor + 1);
            }
        }
        return token.end;
    };
    visit(start, path);
    return ranges;
}

export function readJsonValue(text: string, start: number): JsonTokenValue {
    const first = text[start];
    let end = start;
    if (first === '"') {
        end = stringEnd(text, start);
    } else if (first === '{' || first === '[') {
        const stack = [first];
        end++;
        while (end < text.length && stack.length > 0) {
            const character = text[end];
            if (character === '"') { end = stringEnd(text, end); continue; }
            if (character === '{' || character === '[') stack.push(character);
            if (character === '}' || character === ']') {
                const open = stack.pop();
                if ((open === '{' && character !== '}') || (open === '[' && character !== ']')) throw new SyntaxError('Mismatched JSON delimiter.');
            }
            end++;
        }
        if (stack.length > 0) throw new SyntaxError('Unclosed JSON value.');
    } else {
        while (end < text.length && !/[\s,\]#}]/u.test(text[end])) end++;
    }
    return { end, value: JSON.parse(text.slice(start, end)) as unknown };
}

export function whitespaceEnd(text: string, start: number): number {
    let cursor = start;
    while (cursor < text.length && /\s/u.test(text[cursor])) cursor++;
    return cursor;
}

function stringEnd(text: string, start: number): number {
    let cursor = start + 1;
    while (cursor < text.length) {
        if (text[cursor] === '\\') { cursor += 2; continue; }
        if (text[cursor] === '"') return cursor + 1;
        cursor++;
    }
    throw new SyntaxError('Unclosed JSON string.');
}
