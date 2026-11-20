import type { ExecutionContext, Script } from '@zeffuro/zerith-core';

import { parseSceneSource } from '@zeffuro/zerith-core/source';
import { describe, expect, it, vi } from 'vitest';

import { cloneNarrativeData, describeNarrativeOrigin, diffNarrativeVariables, narrativeVariableSignature, readNarrativeCommand, resolveNarrativeLocation } from '../narrativeDebugModel';

const execution: ExecutionContext = { commandType: 'dialogue', executionScene: 'B', generation: 1, occurrence: 5,
    provenance: { frames: [{ id: 1, macro: 'inner' }], iterations: [], origin: { address: { path: [0, 'options', 0, 'commands', 0], unit: { kind: 'macro', name: 'inner' } }, kind: 'authored' } } };

describe('narrative debug snapshots', () => {
    it('reads the exact macro path rather than the execution scene or first matching ID', () => {
        const command = { lineId: 'shared', text: 'Exact macro source', type: 'dialogue' };
        const read = vi.fn(() => [{ options: [{ commands: [command] }], type: 'choice' }] as Script);
        expect(readNarrativeCommand(execution, read)).toMatchObject({ commandType: 'dialogue', execution, lineId: 'shared', sourceText: 'Exact macro source' });
        expect(read).toHaveBeenCalledExactlyOnceWith({ kind: 'macro', name: 'inner' });
        expect(describeNarrativeOrigin(execution)).toBe('macro inner / 0 / options / 0 / commands / 0');
    });

    it.each(['unknown', 'generated'] as const)('does not infer an authored location for %s commands', kind => {
        const context: ExecutionContext = { ...execution, provenance: { ...execution.provenance, origin: { kind, reason: 'No authored entry' } } };
        const read = vi.fn();
        expect(readNarrativeCommand(context, read)).toEqual({ commandType: 'dialogue', execution: context });
        expect(read).not.toHaveBeenCalled();
        expect(describeNarrativeOrigin(context)).toContain('No authored entry');
    });

    it('does not read inherited path entries or execute accessors', () => {
        const getter = vi.fn();
        const script = [{ options: [{ commands: [Object.defineProperty({ type: 'dialogue' }, 'text', { get: getter })] }], type: 'choice' }] as Script;
        expect(readNarrativeCommand(execution, () => script).sourceText).toBeUndefined();
        expect(getter).not.toHaveBeenCalled();
        expect(readNarrativeCommand(execution, () => Object.create({ 0: script[0] }) as Script).lineId).toBeUndefined();
    });

    it('resolves writer spans only for the exact bound unit and unchanged command', () => {
        const result = parseSceneSource('scene A\n: "Line" [lineId="shared"]\n', { format: 'zerith' });
        if (!result.success) throw new Error('Invalid fixture');
        const context: ExecutionContext = { ...execution, provenance: { ...execution.provenance, origin: { address: { path: [0], unit: { kind: 'scene', name: 'preview' } }, kind: 'authored' } } };
        const command = readNarrativeCommand(context, () => result.scene.commands, '/project/scenes/A.zerith');
        const document = vi.fn(() => result);
        const input = { document, previewSourceFile: '/project/scenes/A.zerith', scenePaths: { B: '/project/scenes/B.zerith' } };
        expect(resolveNarrativeLocation(command, input)).toMatchObject({ file: '/project/scenes/A.zerith', path: [0], span: { start: { line: 2 } } });
        expect(resolveNarrativeLocation(readNarrativeCommand(context, () => result.scene.commands), input)).toBeUndefined();
        const changed = parseSceneSource('scene A\n: "Other line" [lineId="shared"]\n', { format: 'zerith' });
        expect(resolveNarrativeLocation(command, { ...input, document: () => changed })).toBeUndefined();
        expect(resolveNarrativeLocation(command, { ...input, document: () => {} })).toBeUndefined();
    });

    it('keeps a queued scene A tail located in A after execution jumps to B', () => {
        const result = parseSceneSource('scene A\n: "Tail"\n', { format: 'zerith' });
        if (!result.success) throw new Error('Invalid fixture');
        const context: ExecutionContext = { ...execution, provenance: { ...execution.provenance, origin: { address: { path: [0], unit: { kind: 'scene', name: 'A' } }, kind: 'authored' } } };
        const command = readNarrativeCommand(context, () => result.scene.commands, '/A.zerith');
        expect(resolveNarrativeLocation(command, { document: () => result, previewSourceFile: '/B.zerith', scenePaths: { A: '/A.zerith', B: '/B.zerith' } })?.file).toBe('/A.zerith');
        expect(resolveNarrativeLocation(command, { document: () => result, scenePaths: Object.create({ A: '/wrong.zerith' }) as Record<string, string> })?.file).toBe('/A.zerith');
    });

    it('detaches mutable values and preserves own special keys without setters', () => {
        const value = JSON.parse('{"__proto__":{"value":1},"constructor":[1,2]}') as { __proto__: { value: number }; constructor: number[] };
        const copied = cloneNarrativeData(value) as Record<string, unknown>;
        value.__proto__.value = 7;
        expect(Object.hasOwn(copied, '__proto__')).toBe(true);
        expect(copied.__proto__).toEqual({ value: 1 });
        expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
    });

    it('detects value, added and deleted variables despite mutations of the same source object', () => {
        const state = { added: undefined, changing: { score: 1 }, removed: true } as unknown as Record<string, import('@zeffuro/zerith-core').Serializable>;
        delete state.added;
        const before = narrativeVariableSignature(state);
        (state.changing as { score: number }).score = 2;
        delete state.removed;
        state.added = 'New';
        expect(diffNarrativeVariables(before, narrativeVariableSignature(state))).toEqual([
            { after: '"New"', before: undefined, key: 'added' },
            { after: '{"score":2}', before: '{"score":1}', key: 'changing' },
            { after: undefined, before: 'true', key: 'removed' },
        ]);
    });

    it('rejects unsupported or over-budget data without invoking getters or toJSON', () => {
        const getter = vi.fn();
        const cycle: unknown[] = []; cycle.push(cycle);
        for (const value of [cycle, Number.NaN, { x: undefined }, new Date(), Object.defineProperty({}, 'x', { get: getter })]) expect(() => cloneNarrativeData(value)).toThrow();
        expect(getter).not.toHaveBeenCalled();
        expect(() => cloneNarrativeData([1, 2], 2)).toThrow('limits');
        expect(() => cloneNarrativeData(Array.from({ length: 1 }))).toThrow();
        const sparse = [1, 2]; Reflect.deleteProperty(sparse, '0');
        expect(() => cloneNarrativeData(sparse)).toThrow('holes');
    });
});


it('keeps a selected synthetic preview descriptor immutable when equal-text A/B paths are replaced', () => {
    const source = parseSceneSource('scene A\n: "Same"\n', { format: 'zerith' });
    if (!source.success) throw new Error('Invalid fixture');
    const context: ExecutionContext = { ...execution, provenance: { ...execution.provenance, origin: { address: { path: [0], unit: { kind: 'scene', name: 'preview' } }, kind: 'authored' } } };
    const command = readNarrativeCommand(context, () => source.scene.commands, '/A.zerith');
    const document = vi.fn(() => source);
    expect(resolveNarrativeLocation(command, { document, previewSourceFile: '/B.zerith', scenePaths: { preview: '/B.zerith' } })?.file).toBe('/A.zerith');
    expect(document).toHaveBeenCalledExactlyOnceWith('/A.zerith');
    const unbound = readNarrativeCommand(context, () => source.scene.commands);
    expect(resolveNarrativeLocation(unbound, { document, previewSourceFile: '/B.zerith', scenePaths: { preview: '/B.zerith' } })).toBeUndefined();
});
