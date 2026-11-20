import { createRuntimeLocalization } from '@zeffuro/zerith-core/utils/Localization';
import { describe, expect, it, vi } from 'vitest';

import { createPlayerLocaleLoader } from '../playerLocaleLoad';

function deferred() {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    return { promise, reject, resolve };
}
function fixture() {
    const localization = createRuntimeLocalization({ defaultLocale: 'en', locales: { en: { locale: 'en', namespaces: {} }, fr: { locale: 'fr', namespaces: {} } }, profiles: { en: { images: { 'source.png': 'en.png' } }, fr: { images: { 'source.png': 'fr.png' } } } });
    const released: string[] = [];
    const release = () => { released.push(JSON.stringify(localization.getSelection())); };
    const acquire = vi.fn(() => release);
    const loader = createPlayerLocaleLoader(localization, acquire);
    return { acquire, loader, localization, released };
}

describe('owned staged locale save loading', () => {
    it('holds replay until successful locale commit and preserves the active locale on validation failure', async () => {
        const h = fixture();
        const first = deferred();
        const load = h.loader.load({ kind: 'locale', locale: 'fr' }, () => first.promise);
        expect(h.acquire).toHaveBeenCalledOnce();
        expect(h.released).toEqual([]);
        expect(h.localization.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
        expect(h.localization.resources.image('source.png')).toBe('fr.png');
        first.reject(new Error('Missing required asset'));
        await expect(load).rejects.toThrow('Missing required asset');
        expect(h.localization.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
        expect(h.localization.resources.image('source.png')).toBe('en.png');
        expect(h.released).toEqual(['{"kind":"locale","locale":"en"}']);
        await h.loader.load({ kind: 'locale', locale: 'fr' }, () => Promise.resolve());
        expect(h.released.at(-1)).toBe('{"kind":"locale","locale":"fr"}');
    });

    it('does not let a late failed load roll back a newer successful language commit', async () => {
        const h = fixture();
        const old = deferred();
        const failed = h.loader.load({ kind: 'locale', locale: 'en' }, () => old.promise);
        const rejection = expect(failed).rejects.toThrow('Old content changed');
        expect(await h.loader.load({ kind: 'locale', locale: 'fr' }, () => Promise.resolve())).toBe(true);
        old.reject(new Error('Old content changed'));
        await rejection;
        expect(h.localization.getSelection()).toEqual({ kind: 'locale', locale: 'fr' });
        expect(h.released).toHaveLength(2);
        expect(h.localization.resources.image('source.png')).toBe('fr.png');
    });

    it.each(['new game', 'dispose'] as const)('retires a pending locale commit on %s', async boundary => {
        const h = fixture();
        const pending = deferred();
        let owns!: () => boolean;
        const old = h.loader.load({ kind: 'locale', locale: 'fr' }, current => { owns = current; return pending.promise; });
        if (boundary === 'dispose') h.loader.dispose(); else h.loader.invalidate();
        expect(owns()).toBe(false);
        expect(h.localization.resources.image('source.png')).toBe('en.png');
        expect(h.released).toHaveLength(1);
        pending.resolve();
        expect(await old).toBe(false);
        expect(h.localization.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
        expect(h.released).toHaveLength(1);
    });
});
