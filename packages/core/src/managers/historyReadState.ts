import type { AuthoredReadReference } from '../runtime/authoredReadReference';

import { normalizeAuthoredReadReference } from '../runtime/authoredReadReference';

export type HistoryReadState = { lineId: string; wasRead: boolean } & (
    { namespace: string; unit?: never } | { namespace?: never; unit: AuthoredReadReference['unit'] }
);

export function normalizeHistoryReadState(value: unknown): HistoryReadState | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const own = (key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;
    const lineId = own('lineId'), namespace = own('namespace'), wasRead = own('wasRead');
    if (typeof wasRead !== 'boolean') return;
    if (Object.hasOwn(value, 'unit')) {
        if (Object.hasOwn(value, 'namespace')) return;
        const reference = normalizeAuthoredReadReference({ lineId, unit: own('unit') });
        return reference ? { ...reference, wasRead } : undefined;
    }
    if (typeof lineId !== 'string' || !lineId.trim() || lineId.length > 512 || typeof namespace !== 'string' || namespace.length > 512) return;
    return { lineId: lineId.trim(), namespace: namespace.trim(), wasRead };
}
