import type { LocalizationExchangeDocument, LocalizationExchangeEntry } from './localizationExchange';

import { localizationEntryKey } from '../../services/localizationRecords';
import { decodeLocalizationExchangeId, encodeLocalizationExchangeId } from './localizationExchange';

const emptyTargetMarker = '#. Zerith-Empty-Target';
const speakerPrefix = '#. Zerith-Speaker: ';
const escapes = new Map([
    [10, 'n'], [11, 'v'], [12, 'f'], [13, 'r'], [34, '"'], [7, 'a'], [8, 'b'], [9, 't'], [92, '\\'],
]);
const escapeBytes = new Map([...escapes].map(([byte, escaped]) => [escaped.codePointAt(0), byte]));
const encoder = new TextEncoder();

type PoField = { chunks: Uint8Array[]; line: number };
type PoRecord = {
    context?: PoField;
    emptyTarget?: boolean;
    fuzzy?: boolean;
    source?: PoField;
    speaker?: string;
    target?: PoField;
};

export function createLocalizationPo(document: LocalizationExchangeDocument): string {
    if (!validLocale(document.locale)) throw new TypeError('Translator PO needs a valid Language header.');
    const lines = [
        'msgid ""', 'msgstr ""', quote(`Language: ${document.locale}\n`), quote('MIME-Version: 1.0\n'),
        quote('Content-Type: text/plain; charset=UTF-8\n'), quote('Content-Transfer-Encoding: 8bit\n'), '',
    ];
    const seen = new Set<string>();
    for (const entry of document.entries) {
        const key = localizationEntryKey(entry.namespace, entry.lineId);
        if (seen.has(key)) throw new TypeError('Translator PO cannot export duplicate Zerith IDs.');
        seen.add(key);
        if (entry.speaker !== undefined) lines.push(speakerPrefix + quote(entry.speaker));
        if (entry.value === '') lines.push(emptyTargetMarker);
        lines.push(`msgctxt ${quote(encodeLocalizationExchangeId(entry))}`);
        appendField(lines, 'msgid', entry.sourceText);
        appendField(lines, 'msgstr', entry.value ?? '');
        lines.push('');
    }
    return lines.join('\n');
}

export function parseLocalizationPo(text: string): LocalizationExchangeDocument {
    const entries: LocalizationExchangeEntry[] = [];
    const seen = new Set<string>();
    let locale: string | undefined;
    let record: PoRecord = {};
    let field: PoField | undefined;

    function finish(line: number) {
        const { context, emptyTarget, fuzzy, source, speaker, target } = record;
        if (context || source || target) {
            if (!source || !target) throw poError(line, 'entry needs both msgid and msgstr');
            const sourceText = decodeField(source);
            const translation = decodeField(target);
            if (locale === undefined) {
                if (context || sourceText || emptyTarget) throw poError(source.line, 'expected a UTF-8 Language header first');
                locale = parseHeader(translation, target.line);
            } else {
                if (!context) throw poError(source.line, 'entry needs a Zerith msgctxt');
                const id = decodeField(context);
                const identity = decodeLocalizationExchangeId(id);
                const key = localizationEntryKey(identity.namespace, identity.lineId);
                if (seen.has(key)) throw poError(context.line, 'duplicate Zerith ID');
                seen.add(key);
                const value = fuzzy || (!translation && !emptyTarget) ? undefined : translation;
                entries.push({ ...identity, sourceText, ...(speaker === undefined ? {} : { speaker }),
                    ...(value === undefined ? {} : { value }) });
            }
        }
        record = {};
        field = undefined;
    }

    const lines = text.replace(/^\uFEFF/u, '').split(/\r\n|\n|\r/u);
    for (const [index, raw] of lines.entries()) {
        const line = index + 1;
        const content = raw.trim();
        if (!content) continue;
        if (content.startsWith('#')) {
            if (field || content.startsWith('#~')) finish(line);
            if (content === emptyTargetMarker) record.emptyTarget = true;
            if (content.startsWith(speakerPrefix)) {
                record.speaker = decodeField({ chunks: [unquote(content.slice(speakerPrefix.length), line)], line });
            }
            if (content.startsWith('#,') && content.slice(2).split(',').some(flag => flag.trim() === 'fuzzy')) {
                record.fuzzy = true;
            }
            continue;
        }
        if (content.startsWith('"')) {
            if (!field) throw poError(line, 'quoted continuation needs a field');
            field.chunks.push(unquote(content, line));
            continue;
        }
        const match = /^(msgctxt|msgid|msgstr)[ \t]+(.*)$/su.exec(content);
        if (!match) throw poError(line, 'unsupported field or malformed entry');
        const [, keyword, quoted] = match;
        if (record.target && keyword !== 'msgstr') finish(line);
        field = { chunks: [unquote(quoted, line)], line };
        switch (keyword) {
            case 'msgctxt': {
                if (record.context || record.source) throw poError(line, 'msgctxt must precede msgid');
                record.context = field;
                break;
            }
            case 'msgid': {
                if (record.source) throw poError(line, 'duplicate msgid');
                record.source = field;
                break;
            }
            case 'msgstr': {
                if (!record.source || record.target) throw poError(line, 'expected one msgstr after msgid');
                record.target = field;
                break;
            }
        }
    }
    finish(lines.length);
    if (locale === undefined) throw new TypeError('Translator PO needs a UTF-8 Language header.');
    return { entries, locale };
}

function appendField(lines: string[], keyword: string, value: string): void {
    if (!value.includes('\n')) {
        lines.push(`${keyword} ${quote(value)}`);
        return;
    }
    lines.push(`${keyword} ""`);
    for (const segment of value.matchAll(/[^\n]*\n|[^\n]+$/gu)) lines.push(quote(segment[0]));
}

function decodeField(field: PoField): string {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    try {
        const parts = field.chunks.map(chunk => decoder.decode(chunk, { stream: true }));
        parts.push(decoder.decode());
        return parts.join('');
    } catch {
        throw poError(field.line, 'quoted string is not UTF-8');
    }
}

function parseHeader(value: string, line: number): string {
    let locale: string | undefined;
    let utf8: boolean | undefined;
    for (const header of value.split('\n')) {
        const colon = header.indexOf(':');
        if (colon === -1) continue;
        const key = header.slice(0, colon).trim().toLowerCase();
        const content = header.slice(colon + 1).trim();
        if (key === 'language') {
            if (locale !== undefined || !validLocale(content)) throw poError(line, 'expected exactly one valid Language header');
            locale = content;
        }
        if (key === 'content-type') {
            if (utf8 !== undefined) throw poError(line, 'expected exactly one Content-Type header');
            const [type, ...parameters] = content.split(';');
            const charset = parameters.map(item => item.trim()).filter(item => /^charset\s*=/iu.test(item));
            utf8 = type.trim().toLowerCase() === 'text/plain' && charset.length === 1
                && /^charset\s*=\s*(?:"UTF-8"|UTF-8)$/iu.test(charset[0]);
        }
    }
    if (!locale || !utf8) throw poError(line, 'expected a UTF-8 Content-Type and a Language header');
    return locale;
}

function poError(line: number, reason: string): TypeError {
    return new TypeError(`Translator PO line ${line}: ${reason}.`);
}

function quote(value: string): string {
    if (!value.isWellFormed() || value.includes('\0')) throw new TypeError('Translator PO cannot encode invalid Unicode or NUL.');
    let result = '"';
    for (const character of value) {
        const byte = character.codePointAt(0)!;
        const escaped = escapes.get(byte);
        if (escaped) result += `\\${escaped}`;
        else if (byte < 32 || byte === 127) result += `\\${byte.toString(8).padStart(3, '0')}`;
        else result += character;
    }
    return result + '"';
}

function readEscape(bytes: Uint8Array, start: number, end: number, line: number): { byte: number; last: number } {
    if (start < end) {
        const first = bytes[start];
        const named = escapeBytes.get(first);
        if (named !== undefined) return { byte: named, last: start };
        const hex = first === 120;
        const firstDigit = hex ? start + 1 : start;
        const limit = hex ? end : Math.min(end, start + 3);
        const radix = hex ? 16 : 8;
        let byte = 0;
        let index = firstDigit;
        for (; index < limit; index++) {
            const digit = Number.parseInt(String.fromCodePoint(bytes[index]), radix);
            if (Number.isNaN(digit)) break;
            byte = byte * radix + digit;
            if (byte > 255) throw poError(line, 'escape must represent a single byte');
        }
        if (index > firstDigit) return { byte, last: index - 1 };
    }
    throw poError(line, 'invalid escape in quoted string');
}

function unquote(quoted: string, line: number): Uint8Array {
    if (!quoted.isWellFormed() || quoted.length < 2 || !quoted.startsWith('"') || !quoted.endsWith('"')) {
        throw poError(line, 'expected a quoted string');
    }
    const bytes = encoder.encode(quoted);
    const end = bytes.length - 1;
    let length = 0;
    for (let index = 1; index < end; index++) {
        let byte = bytes[index];
        if (byte === 34) throw poError(line, 'unescaped quote in string');
        if (byte === 92) {
            const escape = readEscape(bytes, index + 1, end, line);
            byte = escape.byte;
            index = escape.last;
        }
        if (byte === 0) throw poError(line, 'NUL is not supported');
        bytes[length++] = byte;
    }
    return bytes.subarray(0, length);
}

function validLocale(locale: string): boolean {
    return locale.length > 0 && !/\s/u.test(locale);
}
