export type NarrativeJsonRange = { end: number; start: number };

export function findNarrativeJsonRange(text: string, path: readonly (number | string)[]): NarrativeJsonRange | undefined {
    if (text.length > 8 * 1024 * 1024 || path.length > 128) throw new Error('Source exceeds debugger JSON limits.');
    let nodes = 0;
    let found: NarrativeJsonRange | undefined;
    const whitespace = (offset: number) => { while (/[\t\n\r ]/u.test(text[offset] ?? '')) offset++; return offset; };
    const stringEnd = (offset: number) => {
        for (let end = offset + 1; end < text.length; end++) {
            if (text[end] === '\\') { end++; continue; }
            if (text[end] === '"') return end + 1;
        }
        throw new Error('Unclosed JSON string.');
    };
    const visit = (start: number, depth: number, matched: number): number => {
        if (++nodes > 200_000 || depth > 128) throw new Error('Source exceeds debugger JSON limits.');
        let end: number;
        const first = text[start];
        if (first === '{' || first === '[') {
            const object = first === '{';
            const close = object ? '}' : ']';
            const keys = new Set<string>();
            let cursor = whitespace(start + 1);
            let index = 0;
            while (text[cursor] !== close) {
                let segment: number | string = index++;
                if (object) {
                    if (text[cursor] !== '"') throw new Error('Invalid JSON object key.');
                    const keyEnd = stringEnd(cursor);
                    segment = JSON.parse(text.slice(cursor, keyEnd)) as string;
                    if (keys.has(segment)) throw new Error('Duplicate JSON keys cannot identify an exact source span.');
                    keys.add(segment);
                    cursor = whitespace(keyEnd);
                    if (text[cursor++] !== ':') throw new Error('Invalid JSON object.');
                    cursor = whitespace(cursor);
                }
                cursor = whitespace(visit(cursor, depth + 1, matched >= 0 && path[matched] === segment ? matched + 1 : -1));
                if (text[cursor] !== ',') break;
                cursor = whitespace(cursor + 1);
            }
            if (text[cursor] !== close) throw new Error('Invalid JSON container.');
            end = cursor + 1;
        } else if (first === '"') end = stringEnd(start);
        else {
            end = start;
            while (end < text.length && !/[\s,\]}]/u.test(text[end])) end++;
            if (end === start) throw new Error('Invalid JSON value.');
        }
        if (matched === path.length) found = { end, start };
        return end;
    };
    const end = visit(whitespace(0), 0, 0);
    if (whitespace(end) !== text.length) throw new Error('Unexpected JSON suffix.');
    return found;
}
