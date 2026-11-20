import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { normalizeNode, normalizeScript } from '../helpers';

const defaultType = 'plugin.normalize-own-default';
afterEach(() => { delete SchemaRegistry.schemas[defaultType]; });

function createLegacyIfNode(children: unknown[] = []): Record<string, unknown> {
    return JSON.parse(`{"type":"if","then":${JSON.stringify(children)}}`) as Record<string, unknown>;
}

describe('normalizeNode', () => {
    it('keeps command-shaped plugin payloads and unrelated leaf fields opaque', () => {
        const payload = { body: [{ step: 0, type: 'for' }], onFalse: [{ type: 'while' }], onTrue: [createLegacyIfNode()] };
        const plugin = { ...payload, type: 'plugin.payload' };
        const leaf = { ...payload, speaker: '', text: 'Line', type: 'dialogue' };
        expect(normalizeNode(plugin)).toEqual(plugin);
        expect(normalizeNode(leaf)).toEqual(leaf);
    });

    it('normalizes actual block children without modifying the caller', () => {
        const node = { commands: [createLegacyIfNode()], type: 'block' };
        const before = structuredClone(node);
        expect(normalizeNode(node)).toEqual({ commands: [{ onFalse: [], onTrue: [], type: 'if' }], type: 'block' });
        expect(node).toEqual(before);
    });

    it('materializes own special schema defaults without inherited reads or setters', () => {
        SchemaRegistry.register(defaultType, z.looseObject({ ['__proto__']: z.string().default('Own prototype field'), constructor: z.string().default('Own constructor field'), type: z.literal(defaultType) }));
        const normalized = normalizeNode({ type: defaultType }) as Record<string, unknown>;
        expect(Object.hasOwn(normalized, '__proto__')).toBe(true);
        expect(normalized.__proto__).toBe('Own prototype field');
        expect(Object.hasOwn(normalized, 'constructor')).toBe(true);
        expect(normalized.constructor).toBe('Own constructor field');
        expect(Object.getPrototypeOf(normalized)).toBe(Object.prototype);
    });

    it('migrates legacy if branches and normalizes nested branch commands', () => {
        const nestedIf = createLegacyIfNode([{ duration: 1, type: 'wait' }]);
        const legacyRoot = createLegacyIfNode([{ body: [nestedIf], from: 1, step: 0, to: 3, type: 'for' }]);
        legacyRoot.else = [{ type: 'while' }];
        const normalized = normalizeNode(legacyRoot) as Record<string, unknown>;

        expect(normalized.then).toBeUndefined();
        expect(normalized.else).toBeUndefined();
        expect(Array.isArray(normalized.onTrue)).toBe(true);
        expect(Array.isArray(normalized.onFalse)).toBe(true);

        const normalizedFor = (normalized.onTrue as Array<Record<string, unknown>>)[0];
        expect(normalizedFor.iterator).toBe('i');
        expect(normalizedFor.step).toBe(1);

        const nestedIfCommand = (normalizedFor.body as Array<Record<string, unknown>>)[0];
        expect(Array.isArray(nestedIfCommand.onTrue)).toBe(true);
        expect(Array.isArray(nestedIfCommand.onFalse)).toBe(true);

        const normalizedWhile = (normalized.onFalse as Array<Record<string, unknown>>)[0];
        expect(normalizedWhile.body).toEqual([]);
        expect(normalizedWhile.op).toBe('eq');
        expect(normalizedWhile.source).toBe('variable');
    });

    it('normalizes choice options and ensures commands arrays are present', () => {
        const normalized = normalizeNode({
            options: [
                { commands: [createLegacyIfNode()], label: 'A' },
                { label: 'B' },
            ],
            type: 'choice',
        }) as Record<string, unknown>;

        const options = normalized.options as Array<Record<string, unknown>>;
        expect(options).toHaveLength(2);
        expect(options[1].commands).toEqual([]);

        const firstOptionFirstCommand = (options[0].commands as Array<Record<string, unknown>>)[0];
        expect(firstOptionFirstCommand.onTrue).toEqual([]);
        expect(firstOptionFirstCommand.onFalse).toEqual([]);
    });

    it('returns non-record values as-is', () => {
        expect(normalizeNode(42)).toBe(42);
        expect(normalizeNode('text')).toBe('text');
        expect(normalizeNode(false)).toBe(false);
    });

    it('normalizes each node when normalizing a script array', () => {
        const normalized = normalizeScript([
            createLegacyIfNode() as never,
            { type: 'while' },
        ]);

        expect(normalized).toHaveLength(2);
        expect((normalized[0] as Record<string, unknown>).onTrue).toEqual([]);
        expect((normalized[0] as Record<string, unknown>).onFalse).toEqual([]);
        expect((normalized[1] as Record<string, unknown>).body).toEqual([]);
    });
});

