import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { GameManifestSchema, parseSceneFile, SchemaRegistry, validateScript } from '../schemas';
import { parseSceneSource } from '../source/sceneSource';
import { BuiltInCommandTypes } from '../types';

const saved = new Map(Object.entries(SchemaRegistry.schemas));
afterEach(() => {
    for (const key of Object.keys(SchemaRegistry.schemas)) if (!saved.has(key)) delete SchemaRegistry.schemas[key];
    for (const [key, schema] of saved) if (SchemaRegistry.get(key) !== schema) SchemaRegistry.register(key, schema);
    vi.restoreAllMocks();
});
const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

function fixture() {
    return json('{"commands":[{"type":"dialogue","speaker":"","text":"Line","lineId":" line ","opaque":{"keep":true},"__proto__":{"keep":true},"all":[{"type":"for","step":0}],"voice":{"assetUrl":" voice.ogg ","cue":" cue ","__proto__":{"keep":true},"opaque":{"type":"for","step":0}}},{"type":"block","commands":[{"type":"choice","options":[{"label":"Choose","labelId":" label ","__proto__":{"option":true},"opaque":[1,2],"all":[{"key":"flag","value":{"type":"for","step":0},"__proto__":{"condition":true}}],"commands":[{"type":"wait","duration":1,"opaque":{"child":true}}]}],"opaque":{"choice":true}}],"opaque":{"block":true}},{"type":"item","action":"update","id":"x","changes":{"__proto__":{"type":"for","step":0},"constructor":"keep"}},{"type":"plugin.opaque","__proto__":{"keep":true},"commands":[{"type":"for","step":0}],"body":["opaque"],"options":[{"commands":[false]}]}],"id":" intro ","localeNamespace":" story.intro ","__proto__":{"envelope":true},"graph":{"__proto__":{"node":true}},"opaque":{"metadata":[1,2]}}');
}

describe('forward-preserving JSON authoring normalization', () => {
    it('retains builtin/child/option/voice/condition/opaque data and own special keys while normalizing known scalar fields', () => {
        const source = fixture();
        const baseline = JSON.stringify(source);
        const result = parseSceneFile(source);
        const expected = JSON.parse(baseline) as { commands: Record<string, unknown>[]; id: string; localeNamespace: string };
        expected.id = 'intro'; expected.localeNamespace = 'story.intro';
        expected.commands[0].lineId = 'line';
        (expected.commands[0].voice as Record<string, unknown>).assetUrl = 'voice.ogg';
        (expected.commands[0].voice as Record<string, unknown>).cue = 'cue';
        const choice = (expected.commands[1].commands as Record<string, unknown>[])[0];
        (choice.options as Record<string, unknown>[])[0].labelId = 'label';
        const { commands, ...metadata } = expected;
        expect(result.commands).toEqual(commands);
        expect(result.metadata).toEqual(metadata);
        expect(Object.hasOwn(result.commands[0], '__proto__')).toBe(true);
        expect(Object.hasOwn(result.metadata, '__proto__')).toBe(true);
        expect(Object.hasOwn(result.metadata.graph!, '__proto__')).toBe(true);
        expect(JSON.stringify(source)).toBe(baseline);
        expect(Object.getPrototypeOf(result.commands[0])).toBe(Object.prototype);
    });

    it('keeps unknown plugin children opaque and strict source AST data exact, including envelope fields', () => {
        const value = fixture();
        const text = JSON.stringify(value);
        const result = parseSceneSource(text, { format: 'json' });
        expect(result.success).toBe(true);
        if (!result.success) throw new Error('Expected valid source');
        expect(result.scene).toEqual({ ...value, id: 'intro', localeNamespace: 'story.intro' });
        expect(result.document.mappings.filter(mapping => mapping.kind === 'command').some(mapping => JSON.stringify(mapping.path).startsWith('[3,"commands"'))).toBe(false);
        expect(parseSceneSource('[{"type":"wait"}]', { format: 'json' }).success).toBe(false);
    });

    it('uses complete registered transform/default output without reattaching old fields or guessing reordered child identities', () => {
        SchemaRegistry.register('custom.reorder', z.object({ type: z.literal('custom.reorder'), values: z.array(z.object({ id: z.string(), number: z.number().default(4) })) })
            .transform(command => ({ ...command, values: command.values.toReversed() })));
        const input = { opaque: 'intentionally stripped', type: 'custom.reorder', values: [{ id: 'a', opaque: 'first' }, { id: 'b', number: 7, opaque: 'second' }] };
        expect(validateScript([input])[0]).toEqual({ type: 'custom.reorder', values: [{ id: 'b', number: 7 }, { id: 'a', number: 4 }] });
        const schema = z.object({ commands: z.array(z.object({ duration: z.number(), type: z.literal('wait') })), type: z.literal('block') }).transform(command => ({ ...command, commands: command.commands.toReversed() }));
        SchemaRegistry.register('block', schema);
        expect(validateScript([{ commands: [{ duration: 1, opaque: 'a', type: 'wait' }, { duration: 2, opaque: 'b', type: 'wait' }], opaque: 'strip', type: 'block' }])[0]).toEqual({ commands: [{ duration: 2, type: 'wait' }, { duration: 1, type: 'wait' }], type: 'block' });
    });

    it('normalizes registered children once, snapshots batch schema references, and propagates thrown refinement callbacks', () => {
        const second = z.object({ type: z.literal('custom.second'), value: z.string().default('old') });
        SchemaRegistry.register('custom.second', second);
        const calls = vi.fn();
        SchemaRegistry.register('custom.first', z.object({ type: z.literal('custom.first') }).superRefine(() => {
            calls(); SchemaRegistry.register('custom.second', z.object({ type: z.literal('custom.second'), value: z.string().default('new') }));
        }));
        const result = validateScript([{ commands: [{ type: 'custom.first' }, { type: 'custom.second' }], type: 'block' }, { type: 'custom.second' }]);
        expect((result[0].commands as Record<string, unknown>[])[1].value).toBe('old'); expect(result[1].value).toBe('old');
        expect(calls).toHaveBeenCalledOnce();
        expect(validateScript([{ type: 'custom.second' }])[0].value).toBe('new');
        const failure = new Error('Refinement callback failed');
        SchemaRegistry.register('custom.throw', z.object({ type: z.literal('custom.throw') }).superRefine(() => { throw failure; }));
        expect(() => validateScript([{ type: 'custom.throw' }])).toThrow(failure);
    });

    it('detaches plain authored data before callbacks without discarding deliberate callback output', () => {
        SchemaRegistry.register('custom.mutate', z.object({ payload: z.unknown(), type: z.literal('custom.mutate') }).superRefine(command => {
            (command.payload as { value: number }).value = 2;
        }));
        const source = { payload: { value: 1 }, type: 'custom.mutate' };
        expect(validateScript([source])[0].payload).toEqual({ value: 2 });
        expect(source.payload.value).toBe(1);
    });

    it('retains legacy invalid-root warn/raw identity fallback, including nested failures and unsupported accessor inputs', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const invalid = { type: 'wait' };
        const nested = { commands: [invalid], opaque: 'keep', type: 'block' };
        expect(validateScript([invalid, nested])).toEqual([invalid, nested]);
        expect(validateScript([invalid])[0]).toBe(invalid);
        expect(validateScript([nested])[0]).toBe(nested);
        const getter = vi.fn();
        const accessor = Object.defineProperty({ type: 'plugin.opaque' }, 'metadata', { enumerable: true, get: getter });
        expect(validateScript([accessor])[0]).toBe(accessor);
        expect(getter).not.toHaveBeenCalled(); expect(warn).toHaveBeenCalled();
    });

    it('handles deep opaque metadata iteratively without classifying its command-like values or storing quadratic paths', () => {
        const payload: Record<string, unknown> = {};
        let current = payload;
        for (let index = 0; index < 10_000; index++) { const next = {}; current.child = next; current = next; }
        current.type = 'for'; current.step = 0;
        const result = validateScript([{ payload, speaker: '', text: 'Text', type: 'dialogue' }]);
        let copied = result[0].payload as Record<string, unknown>;
        for (let index = 0; index < 10_000; index++) copied = copied.child as Record<string, unknown>;
        expect(copied).toEqual({ step: 0, type: 'for' }); expect(result[0].payload === payload).toBe(false);
    });

    it('retains all 24 builtin schema objects and the 110-field generated-reference introspection contract', () => {
        const schemas = BuiltInCommandTypes.map(type => SchemaRegistry.get(type));
        expect(schemas).toHaveLength(24);
        expect(schemas.every(schema => schema instanceof z.ZodObject)).toBe(true);
        expect(schemas.reduce((count, schema) => count + Object.keys((schema as z.ZodObject).shape).filter(key => key !== 'type').length, 0)).toBe(110);
    });
});


describe('strict builtin-only inline manifest boundaries', () => {
    it('keeps command/option metadata and own scene/macro/envelope keys with legacy scalar normalization', () => {
        const command = json('{"type":"dialogue","speaker":"","text":"Line","lineId":" line ","__proto__":{"command":true},"opaque":{"metadata":true}}');
        const envelope = json('{"commands":[],"__proto__":{"scene":true},"graph":{"__proto__":{"node":true}},"id":" scene "}');
        const input = { macros: Object.fromEntries<unknown>([['__proto__', [command]]]), scenes: Object.fromEntries<unknown>([['__proto__', [command]], ['constructor', envelope]]) };
        const before = JSON.stringify(input);
        const output = GameManifestSchema.parse(input);
        if (!output.macros || typeof output.macros === 'string') throw new Error('Expected inline macro map');
        expect(Object.hasOwn(output.scenes!, '__proto__')).toBe(true);
        expect(Object.hasOwn(output.macros, '__proto__')).toBe(true);
        expect((output.scenes!.__proto__ as Record<string, unknown>[])[0]).toEqual({ ...command, lineId: 'line' });
        expect(output.macros.__proto__[0]).toEqual({ ...command, lineId: 'line' });
        expect(output.scenes!.constructor).toEqual({ ...envelope, id: 'scene' });
        expect(JSON.stringify(input)).toBe(before);
    });

    it('keeps old inline array strict rejection and envelope leniency, with no registered custom callbacks at manifest stage', () => {
        const callback = vi.fn();
        const original = SchemaRegistry.get('dialogue')!;
        SchemaRegistry.register('dialogue', z.object({ speaker: z.string(), text: z.string(), type: z.literal('dialogue') }).transform(command => { callback(); return { ...command, text: 'Custom' }; }));
        const manifest = GameManifestSchema.parse({ macros: { hello: [{ speaker: '', text: 'Macro', type: 'dialogue' }] }, scenes: { intro: [{ opaque: true, speaker: '', text: 'Original', type: 'dialogue' }] } });
        expect(callback).not.toHaveBeenCalled();
        expect((manifest.scenes!.intro as Record<string, unknown>[])[0].text).toBe('Original');
        expect(parseSceneFile(manifest.scenes!.intro).commands[0].text).toBe('Custom'); expect(callback).toHaveBeenCalledOnce();
        expect(GameManifestSchema.safeParse({ scenes: { intro: [{ type: 'wait' }] } }).success).toBe(false);
        expect(GameManifestSchema.safeParse({ macros: { hello: [{ type: 'plugin.unknown' }] } }).success).toBe(false);
        expect(GameManifestSchema.safeParse({ scenes: { intro: { commands: [{ type: 'wait' }] } } }).success).toBe(true);
        SchemaRegistry.register('dialogue', original);
    });
});
