export type SceneSourceCompletion = { end: number; insertText: string; kind: 'attribute' | 'reference' | 'snippet'; label: string; start: number };
export type SceneSourceCompletionSymbols = { macros?: readonly string[]; scenes?: readonly string[]; speakers?: readonly string[] };
type CompletionRequest = { column: number; line: string; lineNumber: number; symbols?: SceneSourceCompletionSymbols; text: string };
type LexicalState = { escaped: boolean; quoted: boolean; stack: string[] };

export const sceneSourceHeaderAttributes = {
    choice: ['analyticsLabel', 'id'],
    dialogue: ['autoAdvanceProfile', 'backlogVisibility', 'expressionRef', 'instant', 'lineId', 'portraitSide', 'presentation', 'tags', 'voice'],
    option: ['all', 'analyticsLabel', 'any', 'id', 'labelId', 'onceOnly', 'replayable'],
} as const;

const templates = [
    ['dialogue', ': "${1:Text}"'], ['character dialogue', '${1:Speaker}: "${2:Text}"'],
    ['choice', 'choice:\n  - "${1:First option}":\n    : "${2:Response}"\n  - "${3:Second option}":\n    : "${4:Response}"'],
    ['if', 'if ${1:variable} == ${2:true}:\n  : "${3:Text}"'], ['set', 'set ${1:variable} = ${2:true}'],
    ['toggle', 'set ${1:variable} toggle'], ['label', 'label ${1:name}'], ['goto', 'goto ${1:label}'],
    ['jump', 'jump ${1:scene}'], ['call', 'call ${1:macro}'], ['command', 'command {"type":"${1:wait}","duration":${2:500}}'],
    ['scene', 'scene ${1:name}'], ['namespace', 'namespace ${1:name}'],
] as const;

export function completeSceneSource({ column, line, lineNumber, symbols = {}, text }: CompletionRequest): SceneSourceCompletion[] {
    const lines = text.split(/\r?\n/u);
    const raw = rawCommandLines(lines);
    if (raw[lineNumber - 1]) return [];
    const cursor = Math.max(0, Math.min(line.length, column - 1));
    const comment = commentStart(line);
    if (cursor >= comment && comment < line.length) return [];
    const code = line.slice(0, comment);
    const attribute = attributeCompletions(code, cursor);
    if (attribute !== undefined) return attribute;
    const reference = /^(\s*)(jump|call|goto)\s+/u.exec(code);
    if (reference) {
        const range = nameRange(code, reference[0].length);
        if (!range || cursor < range.start || cursor > range.end) return [];
        const names = reference[2] === 'jump' ? symbols.scenes : (reference[2] === 'call' ? symbols.macros : labels(lines, raw));
        return references(names, range.start, range.end, code[range.start] === '"');
    }
    const indent = /^\s*/u.exec(code)![0].length;
    const range = nameRange(code, indent, true);
    if (!range || cursor < range.start || cursor > range.end) return [];
    const tail = code.slice(range.end);
    if (tail.trim() && !/^\s*:/u.test(tail)) return [];
    const speakers = references(symbols.speakers, range.start, range.end, code[range.start] === '"')
        .map(entry => ({ ...entry, insertText: (entry.label === 'choice' ? JSON.stringify(entry.label) : entry.insertText) + (/^\s*:/u.test(tail) ? '' : ': ') }));
    if (!/^[A-Za-z]*$/u.test(code.slice(indent)) || tail.includes(':')) return speakers;
    return [...speakers, ...templates.map(([label, insertText]): SceneSourceCompletion => ({ end: code.length, insertText, kind: 'snippet', label, start: indent }))];
}

function advance(state: LexicalState, character: string): boolean {
    if (state.quoted) {
        if (state.escaped) state.escaped = false;
        else if (character === '\\') state.escaped = true;
        else if (character === '"') state.quoted = false;
        return true;
    }
    if (character === '"') { state.quoted = true; return true; }
    if (character === '[' || character === '{') { state.stack.push(character); return true; }
    const opening = character === ']' ? '[' : (character === '}' ? '{' : undefined);
    return opening === undefined || state.stack.pop() === opening;
}

function attributeCompletions(code: string, cursor: number): SceneSourceCompletion[] | undefined {
    const header = headerAttributes(code);
    if (!header || cursor <= header.open) return;
    const state: LexicalState = { escaped: false, quoted: false, stack: [] };
    let start = header.open + 1;
    for (let index = start; index < cursor; index++) {
        const character = code[index];
        if (!state.quoted && state.stack.length === 0 && character === ']') return [];
        if (!state.quoted && state.stack.length === 0 && character === ',') {
            start = index + 1;
        } else if (!advance(state, character)) return [];
    }
    if (state.quoted || state.stack.length > 0) return [];
    const prefix = code.slice(start, cursor);
    if (!/^\s*(?:[A-Za-z_][\w-]*)?$/u.test(prefix)) return [];
    const leading = /^\s*/u.exec(prefix)![0].length;
    const keyStart = start + leading;
    const rest = /^[\w-]*/u.exec(code.slice(cursor))![0];
    const end = cursor + rest.length;
    const existing = /^\s*=/u.test(code.slice(end));
    const used = usedAttributeNames(code, header.open, keyStart);
    return header.fields.filter(field => !used.has(field))
        .map(field => ({ end, insertText: field + (existing ? '' : '='), kind: 'attribute', label: field, start: keyStart }));
}

function commentStart(line: string): number {
    const state: LexicalState = { escaped: false, quoted: false, stack: [] };
    let offset = 0;
    for (const character of line) {
        if (!state.quoted && character === '#') return offset;
        advance(state, character);
        offset += character.length;
    }
    return line.length;
}

function headerAttributes(code: string): { fields: readonly string[]; open: number } | undefined {
    const indent = /^\s*/u.exec(code)![0].length;
    const choice = /^choice\s*\[/u.exec(code.slice(indent));
    if (choice) return { fields: sceneSourceHeaderAttributes.choice, open: indent + choice[0].length - 1 };
    let textStart: number;
    let fields: readonly string[];
    if (code.slice(indent).startsWith('- ')) {
        textStart = indent + 2;
        textStart += /^\s*/u.exec(code.slice(textStart))![0].length;
        fields = sceneSourceHeaderAttributes.option;
    } else {
        const speaker = nameRange(code, indent, true);
        if (!speaker) return;
        const colon = /^\s*:\s*/u.exec(code.slice(speaker.end));
        if (!colon) return;
        textStart = speaker.end + colon[0].length;
        fields = sceneSourceHeaderAttributes.dialogue;
    }
    const end = stringEnd(code, textStart);
    if (end === undefined) return;
    const bracket = /^\s*\[/u.exec(code.slice(end));
    return bracket ? { fields, open: end + bracket[0].length - 1 } : undefined;
}

function labels(lines: string[], raw: boolean[]): string[] {
    const result: string[] = [];
    for (const [index, line] of lines.entries()) {
        if (raw[index]) continue;
        const code = line.slice(0, commentStart(line)).trim();
        const match = /^label\s+/u.exec(code);
        if (!match) continue;
        const range = nameRange(code, match[0].length);
        if (!range || code.slice(range.end).trim()) continue;
        const token = code.slice(range.start, range.end);
        try {
            const name: unknown = token.startsWith('"') ? JSON.parse(token) : token;
            if (typeof name === 'string' && name.trim()) result.push(name);
        } catch { /* An unfinished label does not prevent other completions. */ }
    }
    return result;
}

function nameRange(code: string, start: number, speaker = false): { end: number; start: number } | undefined {
    if (code[start] === '"') {
        const end = stringEnd(code, start) ?? code.length;
        if (!speaker && code.slice(end).trim()) return;
        return { end, start };
    }
    const token = /^[^\s[\]{}:#=]*/u.exec(code.slice(start))![0];
    if (!speaker && code.slice(start + token.length).trim()) return;
    if (token.length === 0 && code[start] !== undefined && (!speaker || code[start] !== ':')) return;
    return { end: start + token.length, start };
}

function rawCommandLines(lines: string[]): boolean[] {
    const state: LexicalState = { escaped: false, quoted: false, stack: [] };
    let active = false;
    return lines.map(line => {
        const blocked = active;
        const command = active ? undefined : /^\s*(?:command|-\s+option)\s+/u.exec(line);
        if (!active && !command) return false;
        for (let index = command?.[0].length ?? 0; index < line.length; index++) {
            const character = line[index];
            if (!state.quoted && character === '#') break;
            if (!advance(state, character)) { active = true; return blocked; }
        }
        active = state.quoted || state.stack.length > 0;
        return blocked;
    });
}

function references(names: readonly string[] | undefined, start: number, end: number, quoted: boolean): SceneSourceCompletion[] {
    return [...new Set(names)].filter(name => !!name.trim()).map(name => ({
        end, insertText: quoted || /[\s[\]{}:#="\\]/u.test(name) ? JSON.stringify(name) : name,
        kind: 'reference', label: name, start,
    }));
}

function stringEnd(code: string, start: number): number | undefined {
    if (code[start] !== '"') return;
    let escaped = false;
    for (let index = start + 1; index < code.length; index++) {
        if (escaped) escaped = false;
        else if (code[index] === '\\') escaped = true;
        else if (code[index] === '"') return index + 1;
    }
}

function usedAttributeNames(code: string, open: number, currentStart: number): Set<string> {
    const names = new Set<string>();
    const state: LexicalState = { escaped: false, quoted: false, stack: [] };
    let start = open + 1;
    for (let index = start; index <= code.length; index++) {
        const character = code[index];
        if (!state.quoted && state.stack.length === 0 && (character === ',' || character === ']' || index === code.length)) {
            const field = /^(\s*)([A-Za-z_][\w-]*)\s*=/u.exec(code.slice(start, index));
            if (field && start + field[1].length !== currentStart) names.add(field[2]);
            start = index + 1;
            if (character === ']' || index === code.length) break;
        } else if (index === code.length || !advance(state, character)) break;
    }
    return names;
}
