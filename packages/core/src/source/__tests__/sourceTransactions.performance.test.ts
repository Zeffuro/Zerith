import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { SchemaRegistry } from '../../schemas';
import { parseSceneSource } from '../sceneSource';
import { editSceneSource } from '../sourceEdits';
import { materializeSceneSourceIds } from '../sourceIds';

const type = 'plugin.transaction-work';
const marker = `command {"type":"${type}","payload":{"commands":[{"type":"dialogue","lineId":"opaque"}]}}\n`;

function parsed(source: string) {
    const result = parseSceneSource(source, { format: 'zerith', path: 'chapter.zerith' });
    if (!result.success) throw new Error(JSON.stringify(result.diagnostics));
    return result;
}

afterEach(() => {
    delete SchemaRegistry.schemas[type];
    delete SchemaRegistry.schemas['plugin.temporary'];
});

describe('bounded writer transaction compilation', () => {
    it('validates input and output once and reuses unchanged validated source', () => {
        const schema = z.looseObject({ type: z.literal(type) });
        SchemaRegistry.register(type, schema);
        const work = vi.spyOn(schema, 'safeParse');
        const initial = parsed(marker + 'aria: "Old" [lineId="line"]\n');
        work.mockClear();
        const result = editSceneSource(initial.document, [{ kind: 'set-field', path: [1, 'text'], value: 'New' }]);
        expect(result.success && result.sourceText).toBe(initial.document.sourceText.replace('Old', 'New'));
        expect(work).toHaveBeenCalledTimes(2);
        work.mockClear();
        expect(editSceneSource(initial.document, []).success).toBe(true);
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('returns after one validation when IDs are complete and validates only twice when assigning them', () => {
        const schema = z.looseObject({ type: z.literal(type) });
        SchemaRegistry.register(type, schema);
        const work = vi.spyOn(schema, 'safeParse');
        const initial = parsed(marker + 'aria: "Old" [lineId="line"]\n');
        const allocate = vi.fn(() => 'new.line');
        work.mockClear();
        const unchanged = materializeSceneSourceIds(initial.document, allocate);
        expect(unchanged.success && unchanged.sourceText).toBe(initial.document.sourceText);
        expect(allocate).not.toHaveBeenCalled();
        expect(work).toHaveBeenCalledTimes(1);
        const missing = parsed(marker + 'aria: "Old"\n');
        work.mockClear();
        const assigned = materializeSceneSourceIds(missing.document, allocate);
        expect(assigned.success && assigned.sourceText).toBe(marker + 'aria: "Old" [lineId="new.line"]\n');
        expect(allocate).toHaveBeenCalledTimes(1);
        expect(work).toHaveBeenCalledTimes(2);
    });

    it('revalidates mutable refinement state instead of trusting an older result', () => {
        let allowed = true;
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).refine(() => allowed));
        const initial = parsed(marker);
        allowed = false;
        expect(editSceneSource(initial.document, []).success).toBe(false);
        expect(materializeSceneSourceIds(initial.document, () => 'unused').success).toBe(false);
    });

    it.each(['edit', 'IDs'])('rejects %s when a refinement mutates and restores the exposed registry', operation => {
        let mutate = false;
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).refine(() => {
            if (mutate) {
                SchemaRegistry.getRegistry()['plugin.temporary'] = z.object({ type: z.literal('plugin.temporary') });
                delete SchemaRegistry.schemas['plugin.temporary'];
            }
            return true;
        }));
        const initial = parsed(marker);
        mutate = true;
        const result = operation === 'edit' ? editSceneSource(initial.document, []) : materializeSceneSourceIds(initial.document, () => 'unused');
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('schemas changed');
    });

    it('tracks direct assignment, defineProperty and delete without replacing the live registry', () => {
        const registry = SchemaRegistry.getRegistry();
        const revision = SchemaRegistry.revision;
        registry[type] = z.object({ type: z.literal(type) });
        expect(SchemaRegistry.revision).toBeGreaterThan(revision);
        const assignedRevision = SchemaRegistry.revision;
        Object.defineProperty(registry, type, { configurable: true, enumerable: true, value: z.object({ type: z.literal(type) }), writable: true });
        expect(SchemaRegistry.revision).toBeGreaterThan(assignedRevision);
        const definedRevision = SchemaRegistry.revision;
        delete registry[type];
        expect(SchemaRegistry.revision).toBeGreaterThan(definedRevision);
        expect(SchemaRegistry.getRegistry()).toBe(registry);
        expect(SchemaRegistry.schemas).toBe(registry);
    });

    it('reports thrown schema refinements as failed transactions without source output', () => {
        const initial = parsed(marker);
        SchemaRegistry.register(type, z.looseObject({ type: z.literal(type) }).refine(() => { throw new Error('refinement failed'); }));
        for (const result of [editSceneSource(initial.document, []), materializeSceneSourceIds(initial.document, () => 'unused')]) {
            expect(result).toEqual({ error: 'refinement failed', success: false });
        }
    });
});
