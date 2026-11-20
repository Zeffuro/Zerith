import type { LocaleBundle, LocaleSelection } from '@zeffuro/zerith-core';

import { createRuntimeLocalization } from '@zeffuro/zerith-core/utils/Localization';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildPlayerLocaleSetting, loadPlayerLocales } from '../playerLocalization';
import { createDefaultPlayerPreferences, readPlayerPreferences, writePlayerPreferences } from '../playerPreferences';
import { createPlayerStorage } from '../playerStorage';

class Node {
    children: Node[] = [];
    className = '';
    listeners = new Map<string, () => void>();
    textContent = '';
    value = '';
    addEventListener(event: string, listener: () => void) { this.listeners.set(event, listener); }
    append(...children: Node[]) { this.children.push(...children); }
    setAttribute() {}
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('player locale catalogs and preferences', () => {
    it('loads inline and relative file catalogs beneath an exported subpath using own special keys', async () => {
        const config = { locales: Object.fromEntries<LocaleBundle | string>([['__proto__', { locale: '__proto__', namespaces: { intro: { line: 'Inline' } } }], ['constructor', '/locales/constructor.json']]) };
        const fetcher = vi.fn(() => Promise.resolve(Response.json({ locale: 'constructor', namespaces: { intro: { line: 'File' } } })));
        vi.stubGlobal('fetch', fetcher);
        const bundles = await loadPlayerLocales(config, path => new URL(path.replace(/^\//u, ''), 'https://host/game/subpath/').toString());
        expect(fetcher).toHaveBeenCalledWith('https://host/game/subpath/locales/constructor.json');
        expect(Object.keys(bundles)).toEqual(['__proto__', 'constructor']);
        expect(Object.getOwnPropertyDescriptor(bundles, '__proto__')?.value).toMatchObject({ locale: '__proto__' });
    });

    it('skips unavailable or invalid files with a diagnostic and falls back through configured default to source', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('bad', { status: 404 }))));
        const locales = await loadPlayerLocales({ defaultLocale: 'missing', locales: { fr: { locale: 'fr', namespaces: {} }, missing: 'missing.json' } }, value => value);
        expect(Object.keys(locales)).toEqual(['fr']);
        expect(warn).toHaveBeenCalledOnce();
        expect(createRuntimeLocalization({ defaultLocale: 'fr', locales }, { kind: 'locale', locale: 'missing' }).getSelection()).toEqual({ kind: 'locale', locale: 'fr' });
        expect(createRuntimeLocalization({ defaultLocale: 'missing', locales }, { kind: 'locale', locale: 'missing' }).getSelection()).toEqual({ kind: 'source' });
    });

    it('persists locale tags in the same game-scoped settings while retaining old preference packets', () => {
        const values = new Map<string, string>();
        vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key), removeItem: (key: string) => values.delete(key), setItem: (key: string, value: string) => values.set(key, value) });
        const first = createPlayerStorage({ id: 'one' });
        const second = createPlayerStorage({ id: 'two' });
        const defaults = createDefaultPlayerPreferences();
        writePlayerPreferences(first, { ...defaults, locale: { kind: 'locale', locale: '__source__' } });
        writePlayerPreferences(second, { ...defaults, locale: { kind: 'source' } });
        expect(readPlayerPreferences(first, defaults).preferences.locale).toEqual({ kind: 'locale', locale: '__source__' });
        expect(readPlayerPreferences(second, defaults).preferences.locale).toEqual({ kind: 'source' });
        first?.setItem('player_preferences', JSON.stringify({ ...defaults, version: 1 }));
        expect(readPlayerPreferences(first, defaults).preferences).toEqual(defaults);
    });

    it('uses safe DOM option indices rather than reserving any valid locale ID and stages selection without applying it', () => {
        vi.stubGlobal('document', { createElement: () => new Node() });
        const localizer = createRuntimeLocalization({ defaultLocale: '__source__', locales: Object.fromEntries(['__source__', '__proto__'].map(locale => [locale, { locale, namespaces: {} }])) });
        const preferences: { locale?: LocaleSelection } = {};
        const root = new Node();
        const change = vi.fn();
        buildPlayerLocaleSetting(root as unknown as HTMLElement, preferences, localizer, change);
        const select = root.children[0].children[1];
        expect(select.children.map(node => node.textContent)).toEqual(['Source text', '__proto__', '__source__']);
        select.value = '1';
        select.listeners.get('change')!();
        expect(preferences.locale).toEqual({ kind: 'locale', locale: '__proto__' });
        expect(localizer.getSelection()).toEqual({ kind: 'locale', locale: '__source__' });
        expect(change).toHaveBeenCalledOnce();
        expect(root.children[1].textContent).toContain('starting a new game or loading a save');
    });
});
