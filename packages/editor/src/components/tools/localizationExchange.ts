export type LocalizationExchangeDocument = { entries: LocalizationExchangeEntry[]; locale: string };

export type LocalizationExchangeEntry = {
    kind: 'choice-option' | 'dialogue';
    lineId: string;
    namespace: string;
    sourceText: string;
    speaker?: string;
    value?: string;
};
type ExchangeIdentity = Pick<LocalizationExchangeEntry, 'kind' | 'lineId' | 'namespace'>;

export function decodeLocalizationExchangeId(id: string): ExchangeIdentity {
    const pairs = id.startsWith('z-') && /^(?:[0-9a-f]{2})+$/u.test(id.slice(2)) ? id.slice(2).match(/../gu) : undefined;
    if (pairs) {
        let tuple: unknown;
        try {
            const json = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(pairs, pair => Number.parseInt(pair, 16)));
            tuple = JSON.parse(json) as unknown;
        } catch { tuple = undefined; }
        if (Array.isArray(tuple) && tuple.length === 3) {
            const [namespace, lineId, kind] = tuple as unknown[];
            if (validIdentityPart(namespace) && validIdentityPart(lineId) && (kind === 'dialogue' || kind === 'choice-option')) {
                const identity = { kind, lineId, namespace } satisfies ExchangeIdentity;
                if (encodeLocalizationExchangeId(identity) === id) return identity;
            }
        }
    }
    throw new TypeError('Translator entry is missing a valid Zerith ID. Export a fresh file before importing.');
}

export function encodeLocalizationExchangeId({ kind, lineId, namespace }: ExchangeIdentity): string {
    if (!validIdentityPart(namespace) || !validIdentityPart(lineId)) {
        throw new TypeError('Translator entry IDs must be nonempty and have no surrounding spaces.');
    }
    const bytes = new TextEncoder().encode(JSON.stringify([namespace, lineId, kind]));
    return 'z-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function validIdentityPart(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.trim() === value;
}
