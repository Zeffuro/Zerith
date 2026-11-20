import type { LocalizationExchangeEntry } from './localizationExchange';
import type { LocalizationPanelRow } from './localizationPanelModel';

import { createLocalizationCsv, parseLocalizationCsv } from './localizationCsv';
import { reviewLocalizationImport } from './localizationImportReview';
import { createLocalizationRoundTripDocument } from './localizationPanelModel';
import { createLocalizationPo, parseLocalizationPo } from './localizationPo';
import { createLocalizationXliff, parseLocalizationXliff } from './localizationXliff';

export const localizationExchangeFormats = {
    csv: { extension: 'csv', extensions: ['csv'], label: 'CSV', mime: 'text/csv' },
    po: { extension: 'po', extensions: ['po'], label: 'PO', mime: 'text/plain' },
    xliff: { extension: 'xlf', extensions: ['xlf', 'xliff'], label: 'XLIFF', mime: 'application/xliff+xml' },
} as const;

export type LocalizationExchangeFormat = keyof typeof localizationExchangeFormats;
const maxExchangeBytes = 8 * 1024 * 1024;

export function downloadLocalizationExchange(text: string, fileName: string, mime: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    try { link.click(); }
    finally {
        link.remove();
        globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}

export function exportLocalizationExchange(format: LocalizationExchangeFormat, locale: string, rows: LocalizationPanelRow[]) {
    if (format === 'csv') {
        const document = createLocalizationRoundTripDocument(locale, rows);
        return { count: document.entries.length, text: createLocalizationCsv(document) };
    }
    const entries = rows.flatMap((row): LocalizationExchangeEntry[] => {
        if (row.kind === 'unused') return [];
        const { kind, lineId, namespace, sourceText } = row;
        return [{ kind, lineId, namespace, sourceText, speaker: row.speakers?.join(', '), value: row.hasTranslation ? row.value : undefined }];
    });
    if (entries.length === 0) throw new Error('No visible source entries to export.');
    const document = { entries, locale };
    const text = format === 'po' ? createLocalizationPo(document) : createLocalizationXliff(document);
    checkSize(new TextEncoder().encode(text).byteLength, format);
    return { count: entries.length, text };
}

export function importLocalizationExchange(format: LocalizationExchangeFormat, bytes: Uint8Array, locale: string, rows: LocalizationPanelRow[]) {
    if (format !== 'csv') checkSize(bytes.byteLength, format);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const document = format === 'csv' ? parseLocalizationCsv(text)
        : (format === 'po' ? parseLocalizationPo(text) : parseLocalizationXliff(text));
    if (document.locale !== locale) throw new Error(`Translator file is for ${document.locale}. Select that locale before importing.`);
    const entries = document.entries.flatMap(entry => entry.value === undefined ? [] : [{ ...entry, value: entry.value }]);
    return { review: reviewLocalizationImport(entries, locale, rows, true), skipped: document.entries.length - entries.length };
}

function checkSize(bytes: number, format: LocalizationExchangeFormat): void {
    if (bytes > maxExchangeBytes) throw new Error(`Translator ${localizationExchangeFormats[format].label} files must be 8 MiB or smaller. Use a narrower filter for export.`);
}
