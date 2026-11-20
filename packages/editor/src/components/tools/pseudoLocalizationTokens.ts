export type PseudoTextToken = { kind: 'protected' | 'visible'; text: string };

export const pseudoTextLimits = Object.freeze({ maxInputUnits: 65_536, maxNesting: 32, maxTokens: 4096 });
const entity = /&(?:#[xX][a-f\d]+|#\d+|[a-z][a-z\d]*);?/iy;

export function tokenizePseudoText(text: string): PseudoTextToken[] {
    if (text.length > pseudoTextLimits.maxInputUnits) throw new Error('Pseudo-localization text exceeds 65,536 UTF-16 units.');
    const tokens: PseudoTextToken[] = [];
    const lower = text.replaceAll(/[A-Z]/gu, character => character.toLowerCase());
    const append = (kind: PseudoTextToken['kind'], start: number, end: number) => {
        if (end <= start) return;
        if (tokens.length >= pseudoTextLimits.maxTokens) throw new Error('Pseudo-localization text exceeds its token work limit.');
        tokens.push({ kind, text: text.slice(start, end) });
    };
    let visibleStart = 0;
    for (let index = 0; index < text.length;) {
        let end = index;
        if (text[index] === '{') end = braceEnd(text, index);
        if (text[index] === '<' && /[a-z!/?]/iu.test(text[index + 1] ?? '')) end = markupEnd(text, lower, index);
        if (text[index] === '&') {
            entity.lastIndex = index;
            const match = entity.exec(text);
            if (match) end = entity.lastIndex;
        }
        if (end > index) {
            append('visible', visibleStart, index);
            append('protected', index, end);
            visibleStart = index = end;
        } else index++;
    }
    append('visible', visibleStart, text.length);
    return tokens;
}

function braceEnd(text: string, start: number): number {
    let depth = 0;
    let quote = '';
    for (let index = start; index < text.length; index++) {
        const character = text[index];
        if (character === '\\') { index++; continue; }
        if (quote) { if (character === quote) quote = ''; continue; }
        if (character === '"' || character === "'") { quote = character; continue; }
        if (character === '{' && ++depth > pseudoTextLimits.maxNesting) throw new Error('Pseudo-localization placeholder nesting exceeds 32 levels.');
        if (character === '}' && --depth === 0) return index + 1;
    }
    return text.length;
}

function markupEnd(text: string, lower: string, start: number): number {
    if (text.startsWith('<!--', start)) return terminatedEnd(text, '-->', start + 4);
    if (text.startsWith('<![CDATA[', start)) return terminatedEnd(text, ']]>', start + 9);
    const end = tagEnd(text, start);
    const match = /^<(script|style)(?=[\s/>])/iu.exec(text.slice(start, end));
    if (!match || /\/\s*>$/u.test(text.slice(start, end))) return end;
    const close = `</${match[1].toLowerCase()}`;
    let cursor = end;
    while (cursor < text.length) {
        const index = lower.indexOf(close, cursor);
        if (index === -1) break;
        const next = text[index + close.length];
        if (next === '>' || /\s/u.test(next ?? '')) return tagEnd(text, index);
        cursor = index + close.length;
    }
    return text.length;
}

function tagEnd(text: string, start: number): number {
    let quote = '';
    for (let index = start + 1; index < text.length; index++) {
        const character = text[index];
        if (quote) { if (character === quote) quote = ''; }
        else if (character === '"' || character === "'") quote = character;
        else if (character === '>') return index + 1;
    }
    return text.length;
}

function terminatedEnd(text: string, terminator: string, start: number): number {
    const end = text.indexOf(terminator, start);
    return end === -1 ? text.length : end + terminator.length;
}
