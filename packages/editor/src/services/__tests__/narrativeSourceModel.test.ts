import type { ExecutionContext, GameManifest, Script } from '@zeffuro/zerith-core';

import { SchemaRegistry, validateScript } from '@zeffuro/zerith-core/schemas';
import { parseSceneSource } from '@zeffuro/zerith-core/source';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { narrativeDataSignature, readNarrativeCommand } from '../narrativeDebugModel';
import { findNarrativeJsonRange } from '../narrativeJsonRanges';
import { describeNarrativeBacking, type NarrativeSourceDescriptor } from '../narrativeSourceBacking';
import { resolveNarrativeSource } from '../narrativeSourceModel';

const dialogue = (text = '猫 🐈', lineId = 'shared') => ({ lineId, speaker: '', text, type: 'dialogue' });
const context = (kind: 'macro' | 'scene' = 'scene', name = 'A', path: (number | string)[] = [0]): ExecutionContext => ({ commandType: 'dialogue', executionScene: 'B', generation: 1, occurrence: 10,
    provenance: { frames: kind === 'macro' ? [{ id: 1, macro: name }, { id: 2, macro: name }] : [], iterations: [], origin: { address: { path, unit: { kind, name } }, kind: 'authored' } } });
function descriptor(container: NarrativeSourceDescriptor['container'], name = 'A'): NarrativeSourceDescriptor {
    let prefix: string[] = [];
    if (container === 'inline-scene') prefix = ['scenes', name];
    if (container === 'inline-macro') prefix = ['macros', name];
    if (container === 'external-macro') prefix = [name];
    return { container, file: '/Game/source.json', format: 'json', prefix, unit: { kind: container.endsWith('macro') ? 'macro' : 'scene', name } };
}
const plugin = 'debug.transform';
afterEach(() => { delete SchemaRegistry.schemas[plugin]; });

describe('exact authored source spans', () => {
    it.each(['array', 'envelope', 'inline-array', 'inline-envelope', 'macro', 'inline-macro'] as const)('locates %s with punctuation, CRLF and Unicode', shape => {
        const name = 'a.b/"c:猫';
        const script = [dialogue('First', 'first'), dialogue()];
        const envelope = Object.fromEntries<unknown>([['meta', { commands: script }], ['commands', script]]);
        let container: NarrativeSourceDescriptor['container'] = 'external-scene';
        let value: unknown = script;
        if (shape === 'envelope') value = envelope;
        if (shape === 'macro') { container = 'external-macro'; value = { [name]: script }; }
        if (shape === 'inline-macro') { container = 'inline-macro'; value = { macros: { [name]: script } }; }
        if (shape.startsWith('inline') && shape !== 'inline-macro') { container = 'inline-scene'; value = { scenes: { [name]: shape === 'inline-array' ? script : envelope } }; }
        const source = JSON.stringify(value, undefined, 2).replaceAll('\n', '\r\n');
        const backing = descriptor(container, name);
        const execution = context(backing.unit.kind, name, [1]);
        const command = readNarrativeCommand(execution, () => script);
        const found = resolveNarrativeSource(command, backing, source)!;
        expect(found).toBeDefined();
        expect(JSON.parse(source.slice(found.span.start.offset, found.span.end.offset))).toEqual(script[1]);
        expect(found.span.start.line).toBe(source.slice(0, found.span.start.offset).split('\n').length);
        const jsonPath = [...backing.prefix, ...(['envelope', 'inline-envelope'].includes(shape) ? ['commands'] : []), 1];
        expect(found.span.start.offset).toBe(findNarrativeJsonRange(source, jsonPath)?.start);
        expect(found.path.at(-1)).toBe(1);
        if (shape.includes('envelope')) expect(found.span.start.offset).toBeGreaterThan(source.indexOf('"commands"') + 10);
    });

    it('uses actual known nested option/if keys rather than opaque command-shaped metadata', () => {
        const target = dialogue();
        const script = [{ options: [{ commands: [{ condition: 'true', onTrue: [target], type: 'if' }], label: 'Choose', labelId: 'choose' }], type: 'choice' }];
        const execution = context('scene', 'A', [0, 'options', 0, 'commands', 0, 'onTrue', 0]);
        const source = JSON.stringify(Object.fromEntries<unknown>([['meta', { commands: [target] }], ['commands', script]]), undefined, 2);
        const found = resolveNarrativeSource(readNarrativeCommand(execution, () => script), descriptor('external-scene'), source)!;
        expect(JSON.parse(source.slice(found.span.start.offset, found.span.end.offset))).toEqual(target);
        expect(found.span.start.offset).toBe(source.lastIndexOf('{\n                  "lineId"'));
        const opaque = [{ commands: [target], type: 'plugin.opaque' }];
        expect(resolveNarrativeSource(readNarrativeCommand(context('scene', 'A', [0, 'commands', 0]), () => opaque), descriptor('external-scene'), JSON.stringify(opaque))).toBeUndefined();
    });

    it('preserves exact repeated-macro source address and a queued A tail under execution B', () => {
        for (const kind of ['macro', 'scene'] as const) {
            const execution = context(kind, 'A');
            const script = [dialogue()];
            const backing = descriptor(kind === 'macro' ? 'external-macro' : 'external-scene');
            const source = JSON.stringify(kind === 'macro' ? { A: script, B: [dialogue('Different shared ID')] } : script);
            expect(resolveNarrativeSource(readNarrativeCommand(execution, () => script), backing, source)?.file).toBe('/Game/source.json');
            expect(resolveNarrativeSource(readNarrativeCommand(context(kind, 'B'), () => script), backing, source)).toBeUndefined();
        }
    });

    it('allows comment-only writer changes without altering captured authored data', () => {
        const before = parseSceneSource('scene A\n: "Exact" [lineId="stable"]\n', { format: 'zerith' });
        if (!before.success) throw new Error('Invalid fixture');
        const command = readNarrativeCommand(context(), () => before.scene.commands);
        const backing = { ...descriptor('external-scene'), file: '/A.zerith', format: 'zerith' as const };
        const source = '# retained comment\r\nscene A\r\n: "Exact" [lineId="stable"]\r\n';
        expect(resolveNarrativeSource(command, backing, source)?.span.start.line).toBe(3);
        expect(JSON.stringify(before.scene.commands)).toBe(command.unitSignature);
    });

    it('refuses registered transforms/reordering instead of guessing raw array correspondence', () => {
        const raw = [{ payload: [dialogue('A', 'a'), dialogue('B', 'b')], type: plugin }];
        SchemaRegistry.register(plugin, z.looseObject({ payload: z.array(z.unknown()), type: z.literal(plugin) }).transform(value => ({ ...value, payload: value.payload.toReversed() })));
        const transformed = validateScript(raw);
        expect(transformed[0].payload).toEqual(raw[0].payload.toReversed());
        expect(resolveNarrativeSource(readNarrativeCommand(context(), () => transformed), descriptor('external-scene'), JSON.stringify(raw))).toBeUndefined();
        const changed = [dialogue('Changed')];
        expect(resolveNarrativeSource(readNarrativeCommand(context(), () => changed), descriptor('external-scene'), JSON.stringify([dialogue()]))).toBeUndefined();
    });

    it('refuses invalid source, duplicate keys and missing paths without ancestor fallback', () => {
        expect(findNarrativeJsonRange('{"opaque":{"commands":[1]},"commands":[2]}', ['commands', 0])).toEqual({ end: 40, start: 39 });
        expect(findNarrativeJsonRange('{"a":[1]}', ['a', 9])).toBeUndefined();
        expect(() => findNarrativeJsonRange('{"a":1,"a":2}', ['a'])).toThrow('Duplicate');
        const command = readNarrativeCommand(context(), () => [dialogue()]);
        expect(() => resolveNarrativeSource(command, descriptor('external-scene'), '[broken')).toThrow();
        expect(resolveNarrativeSource(command, descriptor('external-scene'), '[{"type":"dialogue"}]')).toBeUndefined();
    });

    it('does not invoke inherited serialization hooks or reuse a shallow-frozen mutable unit signature', () => {
        const hooks: unknown[] = [];
        let signature: string;
        Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, value() { hooks.push(true); return 'forged'; } });
        try { signature = narrativeDataSignature([dialogue()]); }
        finally { Reflect.deleteProperty(Object.prototype, 'toJSON'); }
        expect(hooks).toHaveLength(0);
        expect(JSON.parse(signature!)).toEqual([dialogue()]);
        const script = Object.freeze([dialogue()]) as unknown as Script;
        const before = readNarrativeCommand(context(), () => script);
        script[0].text = 'Changed';
        expect(readNarrativeCommand(context(), () => script).unitSignature).not.toBe(before.unitSignature);
    });

    it('bounds exact JSON indexing by source length, depth and performed node visits', () => {
        expect(() => findNarrativeJsonRange(' '.repeat(8 * 1024 * 1024 + 1), [])).toThrow('limits');
        expect(() => findNarrativeJsonRange(`${'['.repeat(129)}0${']'.repeat(129)}`, [])).toThrow('limits');
        expect(() => findNarrativeJsonRange(`[${'0,'.repeat(200_000)}0]`, [])).toThrow('limits');
    });
});

describe('selection-time backing descriptors', () => {
    it('uses exact own manifest fields for special unit names and never first-ID/execution-scene fallback', () => {
        const manifest = JSON.parse('{"scenes":{"constructor":"scenes/ctor.json","all":[]},"macros":{"__proto__":[]}}') as GameManifest;
        const project = { manifest, projectPath: '/Game', scenePaths: { constructor: '/Game/scenes/ctor.json' } as unknown as Record<string, string> };
        expect(describeNarrativeBacking(context('scene', 'constructor'), project)?.file).toBe('/Game/scenes/ctor.json');
        expect(describeNarrativeBacking(context('macro', '__proto__'), project)?.prefix).toEqual(['macros', '__proto__']);
        expect(describeNarrativeBacking(context('scene', 'toString'), project)).toBeUndefined();
        expect(describeNarrativeBacking(context('macro', 'toString'), project)).toBeUndefined();
        expect(describeNarrativeBacking(context('scene', 'all'), project)?.prefix).toEqual(['scenes', 'all']);
    });

    it('binds synthetic preview to its captured file while retaining an actual authored scene named preview', () => {
        const project = { manifest: { scenes: { preview: 'actual.json' } } as GameManifest, projectPath: '/Game', scenePaths: { preview: '/Game/actual.json' } };
        expect(describeNarrativeBacking(context('scene', 'preview'), project)?.file).toBe('/Game/actual.json');
        const captured = describeNarrativeBacking(context('scene', 'preview'), project, '/Game/A.json')!;
        expect(captured.file).toBe('/Game/A.json');
        expect(Object.isFrozen(captured)).toBe(true);
    });
});
