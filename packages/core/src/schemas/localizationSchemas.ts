import { z } from 'zod';

import type { LocaleBundle, LocaleResourceProfile, LocalizationConfig } from '../types/Localization';

import { ContentSchemaVersionSchema } from './contentVersionSchemas';

const NonEmptyStringSchema = z.string().trim().min(1);

export const LocaleBundleSchema: z.ZodType<LocaleBundle> = localizationObject<LocaleBundle>({
    $schema: z.literal('zerith/locale').optional(),
    locale: NonEmptyStringSchema,
    namespaces: localizationRecord(localizationRecord(z.string())),
    schemaVersion: ContentSchemaVersionSchema.optional(),
    sourceHashes: localizationRecord(localizationRecord(z.string())).optional(),
});

const ResourceUrlSchema = z.string().min(1).max(4096).refine(validResourceUrl, 'Expected a relative resource path or HTTP(S) URL.');
const ResourceVoiceSchema = z.union([ResourceUrlSchema, localizationObject({
    assetUrl: ResourceUrlSchema, cue: NonEmptyStringSchema.max(512).optional(),
    onAdvance: z.enum(['continue', 'stop']).optional(), volume: z.number().finite().optional(),
})]);

export const LocaleResourceProfileSchema: z.ZodType<LocaleResourceProfile> = localizationObject<LocaleResourceProfile>({
    font: localizationObject({ assetUrl: ResourceUrlSchema, family: NonEmptyStringSchema.max(256) }).optional(),
    images: localizationRecord(ResourceUrlSchema, 4096, ResourceUrlSchema).optional(),
    voices: localizationRecord(localizationRecord(ResourceVoiceSchema, 10_000), 10_000).optional(),
});

export const LocaleResourceProfilesSchema = localizationRecord(LocaleResourceProfileSchema, 64).superRefine((profiles, context) => {
    let total = 0;
    for (const profile of Object.values(profiles)) {
        total += Number(profile.font !== undefined) + Object.keys(profile.images ?? {}).length;
        for (const namespace of Object.values(profile.voices ?? {})) total += Object.keys(namespace).length;
    }
    if (total > 20_000) context.addIssue({ code: 'custom', message: 'Locale profiles exceed 20,000 resources.' });
});

export const LocalizationConfigSchema: z.ZodType<LocalizationConfig> = localizationObject<LocalizationConfig>({
    defaultLocale: NonEmptyStringSchema.optional(),
    locales: localizationRecord(z.union([NonEmptyStringSchema, LocaleBundleSchema])).optional(),
    macroNamespaces: localizationRecord(NonEmptyStringSchema).optional(),
    profiles: LocaleResourceProfilesSchema.optional(),
});

type LocalizationJsonPath = { key: number | string; parent?: LocalizationJsonPath };

type ParseLocaleBundleResult =
    | { data: LocaleBundle; success: true }
    | { error: string; success: false };

class LocalizationJsonError extends Error {
    path: (number | string)[];

    constructor(path: (number | string)[]) {
        super('Expected finite JSON data with own data properties.');
        this.path = path;
    }
}

export function parseLocaleBundle(data: unknown): ParseLocaleBundleResult {
    const parsed = LocaleBundleSchema.safeParse(data);

    return parsed.success
        ? { data: parsed.data, success: true }
        : { error: formatError(parsed.error), success: false };
}

function cloneLocalizationJson(input: unknown): unknown {
    const ancestors = new Set<object>();
    const frames: {
        arrayLength?: number;
        descriptors: Record<string, PropertyDescriptor>;
        index: number;
        keys: (string | symbol)[];
        path: LocalizationJsonPath | undefined;
        source: object;
        target: object;
    }[] = [];
    const copy = (value: unknown, path?: LocalizationJsonPath): unknown => {
        if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
        if (typeof value === 'number' && Number.isFinite(value)) return value;
        if (typeof value !== 'object' || ancestors.has(value)) invalidLocalizationJson(path);
        const array = Array.isArray(value);
        const prototype = Object.getPrototypeOf(value) as unknown;
        if (array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype) invalidLocalizationJson(path);
        const target = array ? [] : {};
        const descriptors = Object.getOwnPropertyDescriptors(value);
        ancestors.add(value);
        frames.push({ arrayLength: array ? value.length : undefined, descriptors, index: 0, keys: Reflect.ownKeys(descriptors), path, source: value, target });
        return target;
    };
    const output = copy(input);
    while (frames.length > 0) {
        const frame = frames.at(-1)!;
        const key = frame.keys[frame.index++];
        if (key === undefined) {
            if (frame.arrayLength !== undefined && Object.keys(frame.target).length !== frame.arrayLength) invalidLocalizationJson(frame.path);
            ancestors.delete(frame.source);
            frames.pop();
            continue;
        }
        if (frame.arrayLength !== undefined && key === 'length') continue;
        const path: LocalizationJsonPath = { key: typeof key === 'string' && frame.arrayLength !== undefined && /^(?:0|[1-9]\d*)$/u.test(key) ? Number(key) : String(key), parent: frame.path };
        if (typeof key !== 'string') invalidLocalizationJson(path);
        const descriptor = frame.descriptors[key];
        if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value')
            || frame.arrayLength !== undefined && (!/^(?:0|[1-9]\d*)$/u.test(key) || Number(key) >= frame.arrayLength)) invalidLocalizationJson(path);
        setOwn(frame.target, key, copy(descriptor.value, path));
    }
    return output;
}

function formatError(error: z.ZodError): string {
    const [firstIssue] = error.issues;

    if (!firstIssue) {
        return 'Invalid locale bundle.';
    }

    const path = firstIssue.path.length > 0 ? `${firstIssue.path.join('.')}: ` : '';

    return `${path}${firstIssue.message}`;
}

function invalidLocalizationJson(path: LocalizationJsonPath | undefined): never {
    const keys: (number | string)[] = [];
    for (let entry = path; entry; entry = entry.parent) keys.push(entry.key);
    throw new LocalizationJsonError(keys.toReversed());
}

function isRecord(input: unknown): input is Record<string, unknown> {
    return input !== null && typeof input === 'object' && !Array.isArray(input);
}

function localizationObject<T extends object>(shape: Record<string, z.ZodType>): z.ZodType<T> {
    return z.unknown().transform((input, context) => {
        if (!isRecord(input)) {
            context.addIssue({ code: 'invalid_type', expected: 'object', input });
            return z.NEVER;
        }
        let output: unknown;
        try { output = cloneLocalizationJson(input); }
        catch (error) {
            context.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Expected JSON data.', path: error instanceof LocalizationJsonError ? error.path : [] });
            return z.NEVER;
        }
        if (!isRecord(output)) {
            context.addIssue({ code: 'invalid_type', expected: 'object', input });
            return z.NEVER;
        }
        for (const [key, schema] of Object.entries(shape)) {
            const value = Object.getOwnPropertyDescriptor(output, key)?.value as unknown;
            const parsed = schema.safeParse(value);
            if (!parsed.success) {
                for (const issue of parsed.error.issues) context.addIssue({ ...issue, path: [key, ...issue.path] });
            } else if (parsed.data !== undefined || Object.hasOwn(output, key)) {
                setOwn(output, key, parsed.data);
            }
        }
        return output as T;
    });
}

function localizationRecord<T>(schema: z.ZodType<T>, maxKeys = Number.POSITIVE_INFINITY, keySchema = NonEmptyStringSchema): z.ZodType<Record<string, T>> {
    return z.unknown().transform((input, context) => {
        if (!isRecord(input)) {
            context.addIssue({ code: 'invalid_type', expected: 'record', input });
            return z.NEVER;
        }
        if (Object.keys(input).length > maxKeys) {
            context.addIssue({ code: 'custom', message: `Record exceeds ${maxKeys} keys.` });
            return z.NEVER;
        }
        const output: Record<string, T> = {};
        const keys = new Set<string>();
        // Zod records skip __proto__, so localization dictionaries validate and define every own key.
        for (const rawKey of Object.keys(input)) {
            const key = keySchema.safeParse(rawKey);
            const value = schema.safeParse(Object.getOwnPropertyDescriptor(input, rawKey)?.value);
            if (!key.success) {
                context.addIssue({ code: 'invalid_key', issues: key.error.issues, origin: 'record', path: [rawKey] });
            } else if (keys.has(key.data)) {
                context.addIssue({ code: 'custom', message: `Key normalizes to an existing key: ${key.data}`, path: [rawKey] });
            } else {
                keys.add(key.data);
                if (value.success) setOwn(output, key.data, value.data);
            }
            if (!value.success) {
                for (const issue of value.error.issues) context.addIssue({ ...issue, path: [rawKey, ...issue.path] });
            }
        }
        return output;
    });
}

function setOwn(target: object, key: string, value: unknown): void {
    Object.defineProperty(target, key, { configurable: true, enumerable: true, value, writable: true });
}

function validResourceUrl(value: string): boolean {
    if (value !== value.trim() || /[\p{Cc}\\]/u.test(value)) return false;
    if (/^[a-z][a-z\d+.-]*:/iu.test(value) && !/^https?:\/\//iu.test(value)) return false;
    if (/^(?:https?:)?\/\//iu.test(value)) {
        try { new URL(value, 'https://resource.invalid/'); } catch { return false; }
    }
    return true;
}
