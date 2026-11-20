import type { SourceSpan } from './types';

export interface SourceLine {
    code: string;
    codeStart: number;
    end: number;
    indent: number;
    start: number;
    tabs: boolean;
}

export function createSourceLocator(text: string): (start: number, end: number) => SourceSpan {
    const starts = [0];
    for (const match of text.matchAll(/\n/gu)) starts.push(match.index + 1);
    const position = (offset: number) => {
        const bounded = Math.max(0, Math.min(offset, text.length));
        let low = 0;
        let high = starts.length;
        while (low + 1 < high) {
            const middle = Math.floor((low + high) / 2);
            if (starts[middle] <= bounded) low = middle;
            else high = middle;
        }
        return { column: bounded - starts[low] + 1, line: low + 1, offset: bounded };
    };
    return (start, end) => ({ end: position(end), start: position(start) });
}

export function splitSourceLines(text: string): SourceLine[] {
    const lines: SourceLine[] = [];
    let start = 0;
    while (start < text.length) {
        const newline = text.indexOf('\n', start);
        const end = newline === -1 ? text.length : newline + 1;
        const raw = text.slice(start, newline < 0 ? end : newline).replace(/\r$/u, '');
        const indentation = /^[\t ]*/u.exec(raw)?.[0] ?? '';
        const content = raw.slice(indentation.length);
        const code = stripComment(content).trimEnd();
        lines.push({ code, codeStart: start + indentation.length, end, indent: indentation.length, start, tabs: indentation.includes('\t') });
        start = end;
    }
    return lines;
}

function stripComment(text: string): string {
    let quoted = false;
    let escaped = false;
    for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (quoted && escaped) { escaped = false; continue; }
        if (quoted && character === '\\') { escaped = true; continue; }
        if (character === '"') quoted = !quoted;
        if (!quoted && character === '#') return text.slice(0, index);
    }
    return text;
}
