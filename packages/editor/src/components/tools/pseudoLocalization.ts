import type { LocaleBundle } from '@zeffuro/zerith-core/types';

import type { LocalizationPanelRow } from './localizationPanelModel';

import { ownLocalizationValue, setOwnLocalizationValue } from '../../services/localizationRecords';
import { tokenizePseudoText } from './pseudoLocalizationTokens';

export const pseudoLocaleLimits = Object.freeze({ maxAddedGraphemes: 512, maxCatalogEntries: 10_000, maxCatalogUnits: 2 * 1024 * 1024, maxOutputUnits: 65_536 });
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const accented = 'ÅƁÇÐÉƑĜĤÎĴĶĻḾÑÖÞǪŔŠŢÛṼŴẊÝŽåƀçðéƒĝĥîĵķļḿñöþǫŕšţûṽŵẋýž';

export function createPseudoLocaleBundle(locale: string, rows: readonly LocalizationPanelRow[], expansionPercent = 30): LocaleBundle {
    checkExpansion(expansionPercent);
    if (!locale.trim() || locale !== locale.trim() || locale.length > 128) throw new Error('Enter a new locale ID of 1–128 characters without surrounding spaces.');
    const source = checkedSourceRows(rows);
    const segmenter = createSegmenter();
    const bundle: LocaleBundle = { $schema: 'zerith/locale', locale, namespaces: {}, schemaVersion: 2 };
    let units = 0;
    for (const row of source) {
        const value = transformPseudoText(row.sourceText, expansionPercent, segmenter);
        units += value.length;
        if (units > pseudoLocaleLimits.maxCatalogUnits) throw new Error('Pseudo-localization catalog exceeds 2 Mi UTF-16 units.');
        const entries = ownLocalizationValue(bundle.namespaces, row.namespace) ?? {};
        setOwnLocalizationValue(entries, row.lineId, value);
        setOwnLocalizationValue(bundle.namespaces, row.namespace, entries);
    }
    return bundle;
}

export function pseudoLocaleSourceSignature(rows: readonly LocalizationPanelRow[]): string {
    return JSON.stringify(checkedSourceRows(rows).map(row => [row.namespace, row.lineId, row.kind, row.sourceText]));
}

export function pseudoLocalizeText(text: string, expansionPercent = 30): string {
    checkExpansion(expansionPercent);
    return transformPseudoText(text, expansionPercent, createSegmenter());
}

function checkedSourceRows(rows: readonly LocalizationPanelRow[]): LocalizationPanelRow[] {
    const source = rows.filter(row => row.status !== 'unused');
    if (source.length > pseudoLocaleLimits.maxCatalogEntries) throw new Error('Pseudo-localization catalog exceeds 10,000 entries.');
    let units = 0;
    const identities = new Map<string, LocalizationPanelRow>();
    for (const row of source) {
        if (row.reviewStatus === 'conflict' || (row.sources?.length ?? 1) !== 1) throw new Error(`Conflicting source ID ${row.namespace}:${row.lineId}. Resolve source conflicts before generating a pseudo locale.`);
        const key = JSON.stringify([row.namespace, row.lineId]);
        const previous = identities.get(key);
        if (previous && (previous.kind !== row.kind || previous.sourceText !== row.sourceText)) throw new Error(`Conflicting source ID ${row.namespace}:${row.lineId}.`);
        identities.set(key, row);
        units += row.namespace.length + row.lineId.length + row.sourceText.length;
        if (units > pseudoLocaleLimits.maxCatalogUnits) throw new Error('Pseudo-localization source exceeds 2 Mi UTF-16 units.');
    }
    return [...identities.values()].toSorted((left, right) => compare(JSON.stringify([left.namespace, left.lineId]), JSON.stringify([right.namespace, right.lineId])));
}

function checkExpansion(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 100) throw new Error('Pseudo-localization expansion must be an integer from 0 to 100 percent.');
}

function compare(left: string, right: string): number { return left < right ? -1 : (left > right ? 1 : 0); }
function createSegmenter(): Intl.Segmenter {
    const constructor = globalThis.Intl?.Segmenter;
    if (typeof constructor !== 'function') throw new Error('Pseudo-localization requires grapheme segmentation support.');
    return new constructor(undefined, { granularity: 'grapheme' });
}

function transformPseudoText(text: string, expansionPercent: number, segmenter: Intl.Segmenter): string {
    const output: string[] = [];
    let letters = 0;
    let added = 0;
    let units = 0;
    const append = (part: string) => {
        units += part.length;
        if (units > pseudoLocaleLimits.maxOutputUnits) throw new Error('Pseudo-localization output exceeds its text limit.');
        output.push(part);
    };
    for (const token of tokenizePseudoText(text)) {
        if (token.kind === 'protected') { append(token.text); continue; }
        for (const { segment } of segmenter.segment(token.text)) {
            const index = segment.length === 1 ? alphabet.indexOf(segment) : -1;
            if (index < 0) { append(segment); continue; }
            append(accented[index]);
            letters++;
            const target = Math.min(pseudoLocaleLimits.maxAddedGraphemes, Math.floor(letters * expansionPercent / 100));
            while (added < target) { append('~'); added++; }
        }
    }
    return output.join('');
}
