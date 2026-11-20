import { z } from 'zod';

import { authoringRecord } from './authoringData';

export function ownAuthoringRecord<T>(schema: z.ZodType<T>): z.ZodType<Record<string, T>> {
    return z.unknown().transform((input, context) => {
        if (!authoringRecord(input)) { context.addIssue({ code: 'custom', message: 'Expected a record object.' }); return z.NEVER; }
        const result: Record<string, T> = {};
        for (const key of Reflect.ownKeys(input)) {
            const descriptor = Object.getOwnPropertyDescriptor(input, key)!;
            if (typeof key !== 'string' || !Object.hasOwn(descriptor, 'value')) {
                context.addIssue({ code: 'custom', message: 'Expected own string data fields.' }); return z.NEVER;
            }
            if (!descriptor.enumerable) continue;
            const parsed = schema.safeParse(descriptor.value);
            if (parsed.success) {Object.defineProperty(result, key, { configurable: true, enumerable: true, value: parsed.data, writable: true });} else {
                for (const issue of parsed.error.issues) context.addIssue({ code: 'custom', message: issue.message, path: [key, ...issue.path] });
            }
        }
        return result;
    });
}
