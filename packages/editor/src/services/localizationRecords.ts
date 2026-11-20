import type { LocaleBundle } from '@zeffuro/zerith-core';

export function localizationEntryKey(namespace: string, lineId: string): string {
    return JSON.stringify([namespace, lineId]);
}

export function ownLocalizationText(bundle: LocaleBundle | undefined, namespace: string, lineId: string): string | undefined {
    return ownLocalizationValue(ownLocalizationValue(bundle?.namespaces, namespace), lineId);
}

export function ownLocalizationValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
    return record ? Object.getOwnPropertyDescriptor(record, key)?.value as T | undefined : undefined;
}

export function parseLocalizationEntryKey(key: string): [string, string] {
    let value: unknown;
    try { value = JSON.parse(key) as unknown; }
    catch { throw new Error('Invalid localization entry identity. Refresh the localization rows.'); }
    if (!Array.isArray(value) || value.length !== 2 || typeof value[0] !== 'string' || typeof value[1] !== 'string'
        || !value[0] || !value[1] || localizationEntryKey(value[0], value[1]) !== key) {
        throw new Error('Invalid localization entry identity. Refresh the localization rows.');
    }
    return [value[0], value[1]];
}

export function setOwnLocalizationValue<T>(record: Record<string, T>, key: string, value: T): void {
    Object.defineProperty(record, key, { configurable: true, enumerable: true, value, writable: true });
}
