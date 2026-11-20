import { z } from 'zod';

import type { AuthoredReadReference } from '../runtime/authoredReadReference';
import type { ReadAnalyticsConfig, ReadAnalyticsRoute } from '../types/ReadAnalytics';

import { normalizeAuthoredReadReference } from '../runtime/authoredReadReference';
import { cloneBoundedJsonData } from '../utils/boundedJsonData';

export type ReadAnalyticsConfigParseResult = Readonly<{ issues: readonly string[]; status: 'absent' | 'invalid' }> | Readonly<{ status: 'ready'; value: ReadAnalyticsConfig }>;

export const ReadAnalyticsConfigSchema: z.ZodType<ReadAnalyticsConfig> = z.unknown().transform((input, context) => {
    const parsed = parseReadAnalyticsConfig(input);
    if (parsed.status === 'ready') return parsed.value;
    context.addIssue({ code: 'custom', message: parsed.issues[0] ?? 'Expected declared read analytics routes.' });
    return z.NEVER;
});

export function parseReadAnalyticsConfig(input?: unknown): ReadAnalyticsConfigParseResult {
    if (input === undefined) return Object.freeze({ issues: Object.freeze([]), status: 'absent' });
    try {
        const data = cloneBoundedJsonData(input, { bytes: 1024 * 1024, depth: 8, nodes: 100_000 });
        const root = record(data, ['routes']);
        const routes = root.routes;
        if (!Array.isArray(routes) || routes.length > 256) throw new TypeError('Read analytics requires at most 256 declared routes.');
        const ids = new Set<string>(); let references = 0;
        const reference = (value: unknown): AuthoredReadReference => {
            if (++references > 100_000) throw new TypeError('Declared routes exceed 100,000 marker references.');
            const result = normalizeAuthoredReadReference(value);
            if (!result) throw new TypeError('Route markers require canonical authored scene/macro references.');
            return result;
        };
        const normalized = routes.map((input): ReadAnalyticsRoute => {
            const value = record(input, ['ending', 'id', 'label'], ['required']);
            if (typeof value.id !== 'string' || !value.id.trim() || value.id.trim().length > 512) throw new TypeError('Declared routes require nonempty IDs of at most 512 characters.');
            const id = value.id.trim();
            if (ids.has(id)) throw new TypeError(`Declared route ID is duplicated: ${id}`);
            ids.add(id);
            if (typeof value.label !== 'string' || !value.label.trim() || value.label.length > 4096) throw new TypeError('Declared routes require nonempty labels of at most 4096 characters.');
            const ending = reference(value.ending);
            let required: readonly AuthoredReadReference[] | undefined;
            if (Object.hasOwn(value, 'required')) {
                if (!Array.isArray(value.required)) throw new TypeError('Declared route requirements must be an authored marker array.');
                required = Object.freeze(value.required.map(value => reference(value)));
            }
            return Object.freeze({ ending, id, label: value.label, ...(required ? { required } : {}) });
        });
        return Object.freeze({ status: 'ready', value: Object.freeze({ routes: Object.freeze(normalized) }) });
    } catch (error) {
        let message = 'Read analytics configuration is invalid.';
        try {
            const descriptor = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'message') : undefined;
            if (typeof descriptor?.value === 'string') message = descriptor.value.slice(0, 1024);
        } catch { message = 'Read analytics configuration is invalid.'; }
        return Object.freeze({ issues: Object.freeze([message]), status: 'invalid' });
    }
}

function record(input: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Read analytics declarations require own JSON objects.');
    const keys = Object.keys(input);
    if (!required.every(key => Object.hasOwn(input, key)) || keys.some(key => !required.includes(key) && !optional.includes(key))) throw new TypeError('Read analytics declaration contains missing or unknown fields.');
    return input as Record<string, unknown>;
}
