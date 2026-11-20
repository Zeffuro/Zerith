import type { LocalizationExchangeDocument, LocalizationExchangeEntry } from './localizationExchange';

import { localizationEntryKey } from '../../services/localizationRecords';
import { decodeLocalizationExchangeId, encodeLocalizationExchangeId } from './localizationExchange';

const xliffNamespace = 'urn:oasis:names:tc:xliff:document:2.0';
// eslint-disable-next-line unicorn/prefer-https -- XML defines this exact namespace URI.
const xmlNamespace = 'http://www.w3.org/XML/1998/namespace';

export function createLocalizationXliff(document: LocalizationExchangeDocument): string {
    assertLanguage(document.locale);
    const units = document.entries.map(entry => {
        const target = entry.value === undefined ? '' : `\n        <target>${escapeXmlText(entry.value)}</target>`;
        const state = entry.value === undefined ? '' : ' state="translated"';
        const speaker = entry.speaker ? `\n      <notes><note category="speaker">${escapeXmlText(entry.speaker)}</note></notes>` : '';
        return `    <unit id="${encodeLocalizationExchangeId(entry)}" canResegment="no">${speaker}
      <segment${state}>
        <source>${escapeXmlText(entry.sourceText)}</source>${target}
      </segment>
    </unit>`;
    });
    return `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="${xliffNamespace}" version="2.0" srcLang="und" trgLang="${document.locale}" xml:space="preserve">
  <file id="zerith">
${units.join('\n')}
  </file>
</xliff>
`;
}

export function parseLocalizationXliff(text: string): LocalizationExchangeDocument {
    rejectXmlDeclarations(text);
    const document = new DOMParser().parseFromString(text, 'application/xml');
    const root = document.documentElement;
    if (root.localName === 'parsererror') throw new TypeError('XLIFF contains malformed XML.');
    if (!isXliff(root, 'xliff') || root.getAttribute('version') !== '2.0') {
        throw new TypeError('Translator XLIFF must use version 2.0.');
    }
    const locale = root.getAttribute('trgLang') ?? '';
    const sourceLocale = root.getAttribute('srcLang') ?? '';
    assertLanguage(locale);
    assertLanguage(sourceLocale);

    const files = [...root.children].filter(child => child.namespaceURI === xliffNamespace);
    if (files.length === 0 || files.some(file => !isXliff(file, 'file'))) throw new TypeError('XLIFF must contain files.');
    const entries: LocalizationExchangeEntry[] = [];
    const seen = new Set<string>();
    const pending = files.toReversed().map(element => ({ element, parentTranslates: true }));
    while (pending.length > 0) {
        const { element, parentTranslates } = pending.pop()!;
        const translate = element.getAttribute('translate');
        if (translate !== null && translate !== 'yes' && translate !== 'no') throw new TypeError('XLIFF has an invalid translate flag.');
        const translates = translate === null ? parentTranslates : translate === 'yes';
        if (isXliff(element, 'unit')) {
            const identity = decodeLocalizationExchangeId(element.getAttribute('id') ?? '');
            const key = localizationEntryKey(identity.namespace, identity.lineId);
            if (seen.has(key)) throw new TypeError(`Duplicate XLIFF entry ${identity.namespace}:${identity.lineId}.`);
            seen.add(key);
            entries.push({ ...identity, ...readUnit(element, sourceLocale, locale, translates) });
        } else {
            for (let child = element.lastElementChild; child; child = child.previousElementSibling) {
                if (isXliff(child, 'unit') || isXliff(child, 'group')) pending.push({ element: child, parentTranslates: translates });
                else if (child.namespaceURI === xliffNamespace && !isXliff(child, 'notes') && !isXliff(child, 'skeleton')) {
                    throw new TypeError('XLIFF contains an unsupported file or group element.');
                }
            }
        }
    }
    if (entries.length === 0) throw new TypeError('Translator XLIFF contains no units.');
    return { entries, locale };
}

function assertLanguage(locale: string): void {
    if (/^x(?:-[a-z0-9]{1,8})+$/iu.test(locale)) return;
    if (!/^[a-z0-9-]+$/iu.test(locale)) throw new TypeError('XLIFF needs a valid language tag such as fr or pt-BR.');
    try { Intl.getCanonicalLocales(locale); }
    catch { throw new TypeError('XLIFF needs a valid language tag such as fr or pt-BR.'); }
}

function escapeXmlText(value: string): string {
    for (const character of value) {
        const code = character.codePointAt(0)!;
        if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 0xD8_00 && code <= 0xDF_FF) || code === 0xFF_FE || code === 0xFF_FF) {
            throw new TypeError('This localization entry contains characters that XML cannot represent.');
        }
    }
    return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\r', '&#13;');
}

function isXliff(element: Element, name: string): boolean {
    return element.namespaceURI === xliffNamespace && element.localName === name;
}

function readPlainText(element: Element, locale: string): string {
    if (element.firstElementChild) throw new TypeError('Inline XLIFF codes are unsupported. Keep the source and target as plain text.');
    const language = element.getAttributeNS(xmlNamespace, 'lang');
    if (language !== null && language.toLowerCase() !== locale.toLowerCase()) throw new TypeError('XLIFF segment language does not match its file.');
    return element.textContent;
}

function readUnit(unit: Element, sourceLocale: string, locale: string, translates: boolean): Pick<LocalizationExchangeEntry, 'sourceText' | 'value'> {
    const parts = [...unit.children].filter(child => child.namespaceURI === xliffNamespace && !isXliff(child, 'notes'));
    if (parts.length !== 1 || !isXliff(parts[0], 'segment')) throw new TypeError('Each XLIFF unit must contain one plain-text segment.');
    const segment = parts[0];
    const [source, target, ...extra] = [...segment.children];
    const strayText = [...segment.childNodes].some(node =>
        (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) && Boolean(node.nodeValue?.trim()));
    if (!source || !isXliff(source, 'source') || (target && !isXliff(target, 'target')) || extra.length > 0 || strayText) {
        throw new TypeError('XLIFF segments must contain a source and at most one target.');
    }
    const sourceText = readPlainText(source, sourceLocale);
    const state = segment.getAttribute('state') ?? 'initial';
    if (!['final', 'initial', 'reviewed', 'translated'].includes(state) || (!target && state !== 'initial')) {
        throw new TypeError('XLIFF segment has an invalid translation state.');
    }
    if (!target) return { sourceText };
    const value = readPlainText(target, locale);
    return translates && (value !== '' || state !== 'initial') ? { sourceText, value } : { sourceText };
}

function rejectXmlDeclarations(text: string): void {
    let offset = 0;
    while ((offset = text.indexOf('<', offset)) !== -1) {
        let terminator: string | undefined;
        if (text.startsWith('<!--', offset)) terminator = '-->';
        else if (text.startsWith('<![CDATA[', offset)) terminator = ']]>';
        else if (text.startsWith('<?', offset)) terminator = '?>';
        if (terminator) {
            const end = text.indexOf(terminator, offset + 2);
            if (end === -1) throw new TypeError('XLIFF contains malformed XML.');
            offset = end + terminator.length;
        } else {
            if (text.startsWith('<!', offset)) throw new TypeError('XLIFF document types and entity declarations are unsupported.');
            offset++;
        }
    }
}
