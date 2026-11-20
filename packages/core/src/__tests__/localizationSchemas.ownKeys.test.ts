import { describe, expect, it, vi } from 'vitest';

import { GameManifestSchema } from '../schemas';
import { LocaleBundleSchema, LocalizationConfigSchema, parseLocaleBundle } from '../schemas/localizationSchemas';

function bundle() {
    return JSON.parse('{"locale":"en","namespaces":{"__proto__":{"__proto__":"Proto","constructor":"Constructor"},"constructor":{"__proto__":"Other"}},"__proto__":{"constructor":{"__proto__":"Metadata"}},"sourceMetadata":{"__proto__":{"constructor":"Keep"}}}') as unknown;
}

function issuePaths(value: unknown) {
    const result = LocaleBundleSchema.safeParse(value);
    expect(result.success).toBe(false);
    return result.success ? [] : result.error.issues.map(issue => issue.path);
}

describe('localization own JSON records', () => {
    it('retains all special namespace, line ID and metadata keys across serialization', () => {
        const original = bundle();
        const parsed = LocaleBundleSchema.parse(original);
        expect(serialized(parsed)).toEqual(original);
        expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
        expect(Object.hasOwn(parsed, '__proto__')).toBe(true);
        expect(Object.hasOwn(parsed.namespaces, '__proto__')).toBe(true);
        expect(Object.hasOwn(parsed.namespaces.__proto__, '__proto__')).toBe(true);
        expect(LocaleBundleSchema.parse(serialized(parsed))).toEqual(parsed);
    });

    it('retains special locale IDs inside manifest validation and permits path or inline bundles', () => {
        const locales = Object.fromEntries([['__proto__', bundle()], ['constructor', '/locales/constructor.json']]);
        const metadata = JSON.parse('{"__proto__":{"constructor":"Keep config metadata"}}') as object;
        const config = LocalizationConfigSchema.parse({ ...metadata, defaultLocale: ' en ', locales });
        expect(config.defaultLocale).toBe('en');
        expect(Object.hasOwn(config.locales ?? {}, '__proto__')).toBe(true);
        expect(Object.hasOwn(config.locales ?? {}, 'constructor')).toBe(true);
        const manifest = GameManifestSchema.parse({ localization: config });
        expect(serialized(manifest.localization)).toEqual(config);
        expect(LocalizationConfigSchema.parse({})).toEqual({});
    });

    it('trims special keys without invoking inherited setters', () => {
        const parsed = LocaleBundleSchema.parse({ locale: ' en ', namespaces: { ' __proto__ ': { ' __proto__ ': 'Also', ' constructor ': 'Text' } } });
        expect(parsed.locale).toBe('en');
        expect(Object.keys(parsed.namespaces)).toEqual(['__proto__']);
        expect(Object.keys(parsed.namespaces.__proto__)).toEqual(['__proto__', 'constructor']);
        expect(Object.getPrototypeOf(parsed.namespaces)).toBe(Object.prototype);
        expect(Object.getPrototypeOf(parsed.namespaces.__proto__)).toBe(Object.prototype);
    });

    it.each([
        { namespaces: { ' ': {} }, path: ['namespaces', ' '] },
        { namespaces: { ns: { ' ': 'Text' } }, path: ['namespaces', 'ns', ' '] },
        { namespaces: { ns: {}, ' ns ': {} }, path: ['namespaces', ' ns '] },
        { namespaces: { ns: { id: 'A', ' id ': 'B' } }, path: ['namespaces', 'ns', ' id '] },
        { namespaces: JSON.parse('{"__proto__":{}," __proto__ ":{}}') as unknown, path: ['namespaces', ' __proto__ '] },
    ])('rejects blank or colliding normalized bundle keys with their raw path ($path)', ({ namespaces, path }) => {
        expect(issuePaths({ locale: 'en', namespaces })).toContainEqual(path);
    });

    it('rejects colliding locale keys rather than silently dropping an inline bundle', () => {
        const result = LocalizationConfigSchema.safeParse({ locales: { en: 'a', ' en ': 'b' } });
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error.issues).toContainEqual(expect.objectContaining({ path: ['locales', ' en '] }));
        expect(LocalizationConfigSchema.safeParse({ locales: { ' ': 'a' } }).success).toBe(false);
    });

    it.each([
        ['{"__proto__":7}', ['namespaces', '__proto__']],
        ['{"__proto__":{"__proto__":7}}', ['namespaces', '__proto__', '__proto__']],
        ['{"constructor":{"constructor":false}}', ['namespaces', 'constructor', 'constructor']],
    ])('validates values under special keys (%s)', (json, path) => {
        expect(issuePaths({ locale: 'en', namespaces: JSON.parse(json) as unknown })).toContainEqual(path);
    });

    it('rejects a malformed special locale value instead of skipping validation', () => {
        const result = LocalizationConfigSchema.safeParse({ locales: JSON.parse('{"__proto__":12}') as unknown });
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error.issues[0]?.path).toEqual(['locales', '__proto__']);
    });

    it.each(['locale', 'namespaces', 'sourceMetadata', '__proto__'])('refuses accessors without invoking them (%s)', key => {
        const getter = vi.fn(() => { throw new Error('Do not invoke'); });
        const input = { locale: 'en', namespaces: {} };
        Object.defineProperty(input, key, { enumerable: true, get: getter });
        expect(issuePaths(input)).toContainEqual([key]);
        expect(getter).not.toHaveBeenCalled();
    });

    it('refuses nested accessor values, including special namespace keys', () => {
        const getter = vi.fn(() => 'No');
        const namespaces = {};
        Object.defineProperty(namespaces, '__proto__', { enumerable: true, get: getter });
        expect(issuePaths({ locale: 'en', namespaces })).toContainEqual(['namespaces', '__proto__']);
        expect(getter).not.toHaveBeenCalled();
    });

    it.each([undefined, Number.NaN, Infinity, 1n, Symbol('x'), () => 'x', new Date(), new Map(), Object.create({ inherited: true }) as unknown, Array.from({length: 1})])('refuses non-JSON metadata (%s)', sourceMetadata => {
        expect(LocaleBundleSchema.safeParse({ locale: 'en', namespaces: {}, sourceMetadata }).success).toBe(false);
    });

    it('rejects cycles, symbols and hidden properties while allowing repeated JSON objects', () => {
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        expect(LocaleBundleSchema.safeParse({ cyclic, locale: 'en', namespaces: {} }).success).toBe(false);
        const hidden = Object.defineProperty({}, 'hidden', { value: 'No' });
        expect(LocaleBundleSchema.safeParse({ hidden, locale: 'en', namespaces: {} }).success).toBe(false);
        const symbols = { [Symbol('x')]: 'No' };
        expect(LocaleBundleSchema.safeParse({ locale: 'en', namespaces: {}, symbols }).success).toBe(false);
        const repeated = { nested: JSON.parse('["Yes",null,true,12]') as unknown[] };
        expect(LocaleBundleSchema.parse({ first: repeated, locale: 'en', namespaces: {}, second: repeated })).toMatchObject({ first: repeated, second: repeated });
    });

    it('keeps ordinary field validation and parseLocaleBundle diagnostics', () => {
        expect(issuePaths({ locale: '', namespaces: {} })).toContainEqual(['locale']);
        expect(issuePaths({ locale: 'en', namespaces: {}, schemaVersion: 3 })).toContainEqual(['schemaVersion']);
        expect(issuePaths({ $schema: 'other', locale: 'en', namespaces: {} })).toContainEqual(['$schema']);
        const invalid = parseLocaleBundle({ locale: 'en', namespaces: { ns: { bad: 7 } } });
        expect(invalid.success).toBe(false);
        if (!invalid.success) expect(invalid.error).toContain('namespaces.ns.bad');
    });
});

function serialized(value: unknown): unknown {
    const text = JSON.stringify(value);
    return JSON.parse(text) as unknown;
}

it('normalizes special locale keys while retaining inline bundle data', () => {
    const locales = Object.fromEntries([[' __proto__ ', bundle()], [' constructor ', '/locales/constructor.json']]);
    const parsed = LocalizationConfigSchema.parse({ locales });
    expect(Object.keys(parsed.locales ?? {})).toEqual(['__proto__', 'constructor']);
    expect(serialized(parsed.locales?.__proto__)).toEqual(bundle());
});

it('accepts finite JSON metadata deeper than record structure without recursion limits', () => {
    let metadata: unknown = 'Leaf';
    for (let depth = 0; depth < 10_000; depth++) metadata = { child: metadata };
    expect(LocaleBundleSchema.safeParse({ locale: 'en', metadata, namespaces: {} }).success).toBe(true);
});

it('materializes the exact deep invalid metadata path only when reporting an issue', () => {
    let metadata: unknown = { invalid: undefined };
    for (let depth = 0; depth < 512; depth++) metadata = { child: metadata };
    const result = LocaleBundleSchema.safeParse({ locale: 'en', metadata, namespaces: {} });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].path).toEqual(['metadata', ...Array.from({ length: 512 }, () => 'child'), 'invalid']);
});


describe('additive localization source review metadata', () => {
    it('preserves old bundles without migration and retains own special-key source markers through save/reload', () => {
        const original = { locale: 'fr', namespaces: {} };
        expect(LocaleBundleSchema.parse(original)).toEqual(original);
        expect(Object.hasOwn(original, 'sourceHashes')).toBe(false);
        const source = JSON.parse('{"locale":"fr","namespaces":{"__proto__":{"constructor":"Salut"}},"sourceHashes":{"__proto__":{"constructor":"sha256-v1:abc"},"constructor":{"__proto__":"future:keep"}}}') as unknown;
        const parsed = LocaleBundleSchema.parse(source);
        const serialized = JSON.stringify(parsed);
        const reloaded = LocaleBundleSchema.parse(JSON.parse(serialized));
        expect(reloaded).toEqual(source);
        expect(Object.hasOwn(reloaded.sourceHashes!, '__proto__')).toBe(true);
        expect(Object.hasOwn(reloaded.sourceHashes!.constructor, '__proto__')).toBe(true);
        expect(Object.prototype).not.toHaveProperty('sha256-v1:abc');
    });
    it('validates every own marker and rejects normalization collisions', () => {
        expect(LocaleBundleSchema.safeParse({ locale: 'fr', namespaces: {}, sourceHashes: { ns: { line: 3 } } }).success).toBe(false);
        expect(LocaleBundleSchema.safeParse({ locale: 'fr', namespaces: {}, sourceHashes: { ns: { line: 'a', ' line ': 'b' } } }).success).toBe(false);
        expect(LocaleBundleSchema.safeParse({ locale: 'fr', namespaces: {}, sourceHashes: { ' ': {} } }).success).toBe(false);
    });
});
