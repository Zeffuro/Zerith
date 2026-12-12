import type { LocaleBundle } from '@zeffuro/zerith-core';

import type { LocalizationPanelRow, LocalizationRoundTripDocument, LocalizationRoundTripEntry } from './localizationPanelModel';

import { applyLocalizationImportReview, reviewLocalizationImport } from './localizationImportReview';

const headers = ['locale', 'namespace', 'lineId', 'kind', 'sourceText', 'value', 'status', 'literalEncoding'] as const;
const literalEncoding = 'apostrophe-v1';

export type LocalizationCsvChange = {
    lineId: string;
    namespace: string;
    previousValue: string;
    value: string;
};

export type LocalizationCsvReview = {
    baseline: LocalizationCsvChange[];
    changes: LocalizationCsvChange[];
    document: LocalizationRoundTripDocument;
    fingerprint: string;
};

export function applyLocalizationCsvReview(
    bundle: LocaleBundle,
    review: LocalizationCsvReview,
    rows: readonly LocalizationPanelRow[],
): LocaleBundle {
    return applyLocalizationImportReview(bundle, { changes: review.changes, entries: review.document.entries,
        fingerprint: review.fingerprint, locale: review.document.locale, untracked: 0 }, rows, true);
}

export function createLocalizationCsv(document: LocalizationRoundTripDocument): string {
    const records = document.entries.map(entry => {
        const fields = [document.locale, entry.namespace, entry.lineId, entry.kind, entry.sourceText, entry.value, entry.status];
        return [...fields.map(value => encodeLiteral(value)), literalEncoding];
    });
    return [headers, ...records].map(record => record.map(value => quoteCell(value)).join(',')).join('\r\n') + '\r\n';
}

export function parseLocalizationCsv(text: string): LocalizationRoundTripDocument {
    const [header, ...records] = parseRecords(text.replace(/^\uFEFF/u, ''));
    if (!header || header.length !== headers.length || new Set(header).size !== headers.length
        || headers.some(name => !header.includes(name))) {
        throw new TypeError(`CSV headers must contain exactly: ${headers.join(', ')}.`);
    }
    if (records.length === 0) throw new TypeError('Translator CSV contains no entries.');

    const column = (name: typeof headers[number]) => header.indexOf(name);
    const identities = new Set<string>();
    let locale = '';
    const entries = records.map((record, index): LocalizationRoundTripEntry => {
        const row = index + 2;
        if (record.length !== headers.length) throw new TypeError(`CSV row ${row} has ${record.length} columns; expected ${headers.length}.`);
        const encoding = record[column('literalEncoding')];
        if (encoding !== literalEncoding && encoding !== 'plain') throw new TypeError(`CSV row ${row} has an unsupported literalEncoding.`);
        const cell = (name: typeof headers[number]) => encoding === literalEncoding
            ? decodeLiteral(record[column(name)]) : record[column(name)];
        const rowLocale = cell('locale');
        const namespace = cell('namespace');
        const lineId = cell('lineId');
        if (!rowLocale.trim() || !namespace.trim() || !lineId.trim()) throw new TypeError(`CSV row ${row} needs a locale, namespace and lineId.`);
        if (locale && locale !== rowLocale) throw new TypeError(`CSV row ${row} has a different locale.`);
        locale = rowLocale;
        const key = identity(namespace, lineId);
        if (identities.has(key)) throw new TypeError(`CSV row ${row} duplicates ${namespace}:${lineId}.`);
        identities.add(key);
        const kind = cell('kind');
        if (kind !== 'dialogue' && kind !== 'choice-option' && kind !== 'unused') throw new TypeError(`CSV row ${row} has an invalid kind.`);
        const status = cell('status');
        if (status !== 'missing' && status !== 'same' && status !== 'translated' && status !== 'unused') throw new TypeError(`CSV row ${row} has an invalid status.`);
        return { kind, lineId, namespace, sourceText: cell('sourceText'), status, value: cell('value') };
    });
    return { entries, locale, schemaVersion: 1, type: 'zerith.localizationRoundTrip' };
}

export function reviewLocalizationCsv(
    document: LocalizationRoundTripDocument,
    locale: string,
    rows: readonly LocalizationPanelRow[],
): LocalizationCsvReview {
    if (document.locale !== locale) throw new Error(`Translator file is for ${document.locale}. Select that locale before importing.`);
    const reviewed = reviewLocalizationImport(document.entries, locale, rows, true);
    const current = new Map(rows.map(row => [identity(row.namespace, row.lineId), row]));
    const baseline = document.entries.map(entry => ({ lineId: entry.lineId, namespace: entry.namespace, previousValue: current.get(identity(entry.namespace, entry.lineId))!.value, value: entry.value }));
    return { baseline, changes: baseline.filter(entry => entry.previousValue !== entry.value), document, fingerprint: reviewed.fingerprint };
}

function decodeLiteral(value: string): string {
    return value.startsWith("'") && /^[\s=+\-@']/u.test(value.slice(1)) ? value.slice(1) : value;
}

function encodeLiteral(value: string): string {
    return /^[\s=+\-@']/u.test(value) ? `'${value}` : value;
}

function identity(namespace: string, lineId: string): string {
    return JSON.stringify([namespace, lineId]);
}

function parseRecords(text: string): string[][] {
    const records: string[][] = [];
    let record: string[] = [];
    let value = '';
    let quoted = false;
    let closed = false;
    for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (quoted) {
            if (character !== '"') value += character;
            else if (text[index + 1] === '"') { value += '"'; index++; }
            else { quoted = false; closed = true; }
            continue;
        }
        if (character === '"' && value === '' && !closed) { quoted = true; continue; }
        if (['\r', '\n', ','].includes(character)) {
            record.push(value);
            value = '';
            closed = false;
            if (character !== ',') {
                records.push(record);
                record = [];
                if (character === '\r' && text[index + 1] === '\n') index++;
            }
            continue;
        }
        if (closed || character === '"') throw new TypeError(`Malformed CSV quoting near character ${index + 1}.`);
        value += character;
    }
    if (quoted) throw new TypeError('Translator CSV has an unterminated quoted field.');
    if (record.length > 0 || value !== '' || closed) records.push([...record, value]);
    return records;
}

function quoteCell(value: string): string {
    return `"${value.replaceAll('"', '""')}"`;
}
