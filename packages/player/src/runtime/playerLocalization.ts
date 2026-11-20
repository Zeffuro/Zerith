import type { LocaleBundle, LocaleSelection, LocalizationConfig, RuntimeLocalization } from '@zeffuro/zerith-core';

import { LocaleBundleSchema, LocalizationConfigSchema } from '@zeffuro/zerith-core/schemas';

export function buildPlayerLocaleSetting(root: HTMLElement, preferences: { locale?: LocaleSelection }, localization: RuntimeLocalization, change: () => void): void {
    const label = document.createElement('label');
    label.className = 'zerith-shell-setting';
    const title = document.createElement('span');
    title.textContent = 'Language';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Language');
    const selections = [{ kind: 'source' as const }, ...localization.availableLocales.map(locale => ({ kind: 'locale' as const, locale }))];
    for (const [index, selection] of selections.entries()) {
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = selection.kind === 'source' ? 'Source text' : selection.locale;
        select.append(option);
    }
    const current = localization.resolveSelection(preferences.locale);
    select.value = String(selections.findIndex(value => JSON.stringify(value) === JSON.stringify(current)));
    select.addEventListener('change', () => {
        const value = selections[Number(select.value)];
        if (!value) return;
        preferences.locale = value;
        change();
    });
    const note = document.createElement('p');
    note.className = 'zerith-shell-note';
    note.textContent = 'Language applies when starting a new game or loading a save. Current dialogue and history stay as displayed.';
    label.append(title, select);
    root.append(label, note);
}

export async function loadPlayerLocales(config: LocalizationConfig | undefined, resolveUrl: (path: string) => string): Promise<Record<string, LocaleBundle>> {
    const parsed = LocalizationConfigSchema.safeParse(config ?? {});
    if (!parsed.success) { console.warn('[player] Ignoring invalid localization configuration:', parsed.error.issues[0]?.message); return {}; }
    const entries = await Promise.all(Object.entries(parsed.data.locales ?? {}).map(async ([name, value]): Promise<[string, LocaleBundle] | undefined> => {
        try {
            let candidate: unknown = value;
            if (typeof value === 'string') {
                const response = await fetch(resolveUrl(value));
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                candidate = await response.json();
            }
            const bundle = LocaleBundleSchema.safeParse(candidate);
            if (!bundle.success) throw new Error(bundle.error.issues[0]?.message ?? 'Invalid locale bundle.');
            return [name, bundle.data];
        } catch (error) { console.warn(`[player] Locale ${name} is unavailable. Source text will be used where needed.`, error); }
    }));
    return Object.fromEntries(entries.filter((entry): entry is [string, LocaleBundle] => entry !== undefined));
}
