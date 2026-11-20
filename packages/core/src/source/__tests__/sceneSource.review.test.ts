import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { SchemaRegistry } from '../../schemas';
import { parseSceneSource, patchSceneSourceFields } from '../index';

describe('source frontend integrity', () => {
    it.each(['__proto__', 'constructor', 'toString'])('treats unregistered inherited names as opaque commands: %s', type => {
        const result = parseSceneSource(JSON.stringify([{ type }]), { format: 'json' });
        expect(result.success).toBe(true);
    });

    it('can register a reserved-looking command without changing the registry prototype', () => {
        const prototype = Object.getPrototypeOf(SchemaRegistry.schemas) as unknown;
        const schema = z.object({ type: z.literal('__proto__') });
        try {
            SchemaRegistry.register('__proto__', schema);
            expect(SchemaRegistry.get('__proto__')).toBe(schema);
            expect(Object.getPrototypeOf(SchemaRegistry.schemas)).toBe(prototype);
            expect(SchemaRegistry.get('toString')).toBeUndefined();
        } finally {
            delete SchemaRegistry.schemas.__proto__;
        }
    });

    it('preserves opaque plugin payloads whose fields resemble narrative command collections', () => {
        const command = { body: ['not a command'], commands: [{ type: 'metadata' }], options: [{ commands: [1, 2] }], type: 'plugin.step' };
        const text = `command ${JSON.stringify(command)}`;
        const result = parseSceneSource(text, { format: 'zerith' });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('Expected opaque command preservation.');
        expect(result.scene.commands).toEqual([command]);
        expect(result.document.mappings.filter(mapping => mapping.kind === 'command').map(mapping => mapping.path)).toEqual([[0]]);
        expect(patchSceneSourceFields(result.document, [])).toEqual({ sourceText: text, success: true });
    });

    it('cannot claim a successful bare-identifier patch that changes the requested scalar meaning', () => {
        const result = parseSceneSource('aria: "Old" [lineId="id"]', { format: 'zerith' });
        expect(result.success).toBe(true);
        expect(patchSceneSourceFields(result.document, [{ expectedText: 'aria', path: [0, 'speaker'], value: '"new"' }]).success).toBe(false);
        const changed = patchSceneSourceFields(result.document, [{ expectedText: 'aria', path: [0, 'speaker'], value: 'nora' }]);
        expect(changed.success).toBe(true);
        if (!changed.success) throw new Error('Expected a plain identifier patch.');
        const parsed = parseSceneSource(changed.sourceText, { format: 'zerith' });
        expect(parsed.success && parsed.scene.commands[0].speaker).toBe('nora');
    });

    it('maps toggle keys and preserves comments between empty condition branches', () => {
        const result = parseSceneSource('if flag == true :\n# keep this note\nelse:\n  set flag toggle\n', { format: 'zerith' });
        expect(result.success).toBe(true);
        const changed = patchSceneSourceFields(result.document, [{ expectedText: 'flag', path: [0, 'onFalse', 0, 'key'], value: 'other' }]);
        expect(changed).toEqual({ sourceText: 'if flag == true :\n# keep this note\nelse:\n  set other toggle\n', success: true });
    });

    it('reports a long sequence of orphan else statements without recursive stack growth', () => {
        const result = parseSceneSource('else:\n'.repeat(5000), { format: 'zerith' });
        expect(result.success).toBe(false);
        expect(result.diagnostics).toHaveLength(5000);
    });

    it('maps and bulk-patches a chapter-sized source without rescanning every source token per command', () => {
        const text = Array.from({ length: 2000 }, (_, index) => `aria: "Line ${index}" [lineId="id.${index}"]`).join('\n');
        const result = parseSceneSource(text, { format: 'zerith' });
        expect(result.success).toBe(true);
        expect(result.document.mappings.filter(mapping => mapping.kind === 'command')).toHaveLength(2000);
        const changed = patchSceneSourceFields(result.document, Array.from({ length: 2000 }, (_, index) => ({
            expectedText: `"Line ${index}"`, path: [index, 'text'], value: `Changed ${index}`,
        })));
        expect(changed.success).toBe(true);
        if (!changed.success) throw new Error('Expected scalar chapter edits.');
        const parsed = parseSceneSource(changed.sourceText, { format: 'zerith' });
        expect(parsed.success && parsed.scene.commands[1999].text).toBe('Changed 1999');
    });
});
