import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { BaseCommand } from '../../types';

import { isBoundedContinuationJson, parseFlowContinuation } from '../../managers/flowContinuation';
import { SchemaRegistry } from '../../schemas';
import { validateCommandBudgets } from '../commandBudgets';

const primary = (command: BaseCommand) => ({ injectedCommands: [], nextIndex: 0, runtimeScript: [{ command, kind: 'original', originalIndex: 0 }], sourceFingerprint: 'fixture' });

describe('separate finite data and executable command budgets', () => {
    it('retains opaque plugin/item/leaf metadata shaped like unsafe loops in valid primary continuations', () => {
        const payload = { body: [{ maxIterations: 0, type: 'while' }], step: 0, type: 'for' };
        for (const command of [{ commands: [payload], payload, type: 'plugin.opaque' }, { payload, speaker: '', text: 'Line', type: 'dialogue' }, { action: 'update', changes: payload, id: 'x', type: 'item' }]) {
            expect(isBoundedContinuationJson(primary(command))).toBe(true);
            expect(validateCommandBudgets([command])).toEqual({ commandCount: 1 });
            expect(parseFlowContinuation(primary(command))?.runtimeScript[0].command).toEqual(command);
        }
    });

    it('charges actual known child commands and eager loop steps without schema callbacks', () => {
        const schema = vi.spyOn(SchemaRegistry, 'getCommandSchema');
        const work = { spent: 10 };
        const commands = [{ commands: [{ body: [{ duration: 1, type: 'wait' }], from: 0, to: 2, type: 'for' }, { options: [{ commands: [{ body: [], maxIterations: 2, type: 'while' }], label: 'Go' }], type: 'choice' }], type: 'block' }];
        expect(validateCommandBudgets(commands, work)).toEqual({ commandCount: 5 });
        expect(work.spent).toBe(19); expect(schema).not.toHaveBeenCalled(); schema.mockRestore();
    });

    it.each([{ step: 0, type: 'for' }, { from: 1, to: 1e9, type: 'for' }, { from: 1e16, step: 1, to: 1e16, type: 'for' }, { maxIterations: 0, type: 'while' }])('refuses actual unsafe loop %j at root, nested branch and replay', command => {
        expect(validateCommandBudgets([command])).toBeUndefined();
        expect(parseFlowContinuation(primary(command))).toBeUndefined();
        expect(parseFlowContinuation(primary({ key: 'flag', onTrue: [command], type: 'if' }))).toBeUndefined();
    });

    it('bounds work/count/depth/cycles and refuses getters without executing them', () => {
        const getter = vi.fn();
        expect(validateCommandBudgets([Object.defineProperty({}, 'type', { get: getter }) as BaseCommand])).toBeUndefined();
        expect(getter).not.toHaveBeenCalled();
        const cyclic: BaseCommand = { type: 'block' }; cyclic.commands = [cyclic];
        expect(validateCommandBudgets([cyclic])).toBeUndefined();
        expect(validateCommandBudgets(Array.from({ length: 50_001 }, () => ({ duration: 1, type: 'wait' })))).toBeUndefined();
        expect(validateCommandBudgets([{ duration: 1, type: 'wait' }], { spent: 200_000 })).toBeUndefined();
        let nested: BaseCommand = { duration: 1, type: 'wait' };
        for (let index = 0; index < 66; index++) nested = { commands: [nested], type: 'block' };
        expect(validateCommandBudgets([nested])).toBeUndefined();
    });

    it('keeps malformed or over-budget optional provenance from consuming valid primary fallback allowance', () => {
        const command = { payload: { step: 0, type: 'for' }, type: 'plugin.opaque' };
        const work = { spent: 0 };
        const discard = vi.fn();
        const parsed = parseFlowContinuation({ ...primary(command), provenance: { invalid: 'x'.repeat(4 * 1024 * 1024 + 1) } }, discard, work);
        expect(parsed?.runtimeScript[0].command).toEqual(command);
        expect(parsed?.provenance).toBeUndefined(); expect(discard).toHaveBeenCalledOnce();
        expect(work.spent).toBeGreaterThan(0); expect(work.spent).toBeLessThan(100);
    });
});


it('retries primary data+executable work when optional JSON alone fits but combined loop planning exceeds its allowance', () => {
    const command = { body: [], from: 0, to: 19_999, type: 'for' };
    const discard = vi.fn();
    const work = { spent: 0 };
    const saved = parseFlowContinuation({ ...primary(command), provenance: Array.from({ length: 185_000 }, () => false) }, discard, work);
    expect(saved?.runtimeScript[0].command).toEqual(command);
    expect(saved?.provenance).toBeUndefined(); expect(discard).toHaveBeenCalledOnce();
    expect(work.spent).toBeGreaterThan(20_000); expect(work.spent).toBeLessThan(21_000);
    expect(parseFlowContinuation({ ...primary({ step: 0, type: 'for' }), provenance: Array.from({ length: 185_000 }, () => false) })).toBeUndefined();
});


it.each(['value', 'accessor', 'registry'] as const)('rejects schema callback primary %s mutation without rerunning callbacks or evaluating installed accessors', mutation => {
    const original = SchemaRegistry.get('block')!;
    const getter = vi.fn();
    const callback = vi.fn();
    const input = primary({ commands: [], type: 'block' });
    SchemaRegistry.register('block', z.object({ commands: z.unknown(), type: z.literal('block') }).superRefine(command => {
        callback();
        if (mutation === 'value') (command.commands as unknown[]).push({ step: 0, type: 'for' });
        if (mutation === 'accessor') Object.defineProperty(input, 'sourceFingerprint', { enumerable: true, get: getter });
        if (mutation === 'registry') SchemaRegistry.register('wait', z.object({ duration: z.number(), type: z.literal('wait') }));
    }));
    const wait = SchemaRegistry.get('wait')!;
    try {
        expect(parseFlowContinuation(input)).toBeUndefined();
        expect(callback).toHaveBeenCalledOnce(); expect(getter).not.toHaveBeenCalled();
    } finally { SchemaRegistry.register('block', original); SchemaRegistry.register('wait', wait); }
});


it('discards callback-mutated optional accessors without running them or rejecting a valid primary', () => {
    const original = SchemaRegistry.get('block')!;
    const getter = vi.fn();
    const provenance = { injected: [], occurrence: 0, runtime: [], units: [], version: 1 };
    const input = { ...primary({ commands: [], type: 'block' }), provenance };
    SchemaRegistry.register('block', z.object({ commands: z.unknown(), type: z.literal('block') }).superRefine(() => {
        Object.defineProperty(provenance, 'version', { enumerable: true, get: getter });
    }));
    try {
        const discard = vi.fn();
        const work = { proofSpent: 0, spent: 0 };
        const result = parseFlowContinuation(input, discard, work);
        expect(result?.runtimeScript[0].command).toEqual({ commands: [], type: 'block' });
        expect(result?.provenance).toBeUndefined(); expect(getter).not.toHaveBeenCalled(); expect(discard).toHaveBeenCalledOnce();
        expect(work.proofSpent).toBeGreaterThan(0);
    } finally { SchemaRegistry.register('block', original); }
});

it('accounts cumulative proof traversal in its own bounded phase without consuming data/control geometry', () => {
    const work = { proofSpent: 199_999, spent: 0 };
    expect(parseFlowContinuation(primary({ duration: 1, type: 'wait' }), () => {}, work)).toBeUndefined();
    expect(work.proofSpent).toBeGreaterThan(200_000);
    expect(work.spent).toBeLessThan(100);
    expect(parseFlowContinuation(primary({ duration: 1, type: 'wait' }), () => {}, { proofSpent: Number.NaN, spent: 0 })).toBeUndefined();
});


it.each(['value', 'accessor', 'registry'] as const)('fences the final diagnostic callback %s mutation after optional rejection', mutation => {
    const input = { ...primary({ duration: 1, type: 'wait' }), provenance: { invalid: true } };
    const getter = vi.fn(); const original = SchemaRegistry.get('wait')!;
    try {
        const result = parseFlowContinuation(input, () => {
            if (mutation === 'value') input.sourceFingerprint = 'changed';
            if (mutation === 'accessor') Object.defineProperty(input, 'sourceFingerprint', { enumerable: true, get: getter });
            if (mutation === 'registry') SchemaRegistry.register('wait', z.object({ duration: z.number(), type: z.literal('wait') }));
        });
        expect(result).toBeUndefined(); expect(getter).not.toHaveBeenCalled();
    } finally { SchemaRegistry.register('wait', original); }
});


it('bounds scheduled descriptor reads and pending work on a deep aliased fanout graph', () => {
    let reads = 0;
    let command: BaseCommand = { duration: 1, type: 'wait' };
    for (let depth = 0; depth < 64; depth++) {
        const children = new Proxy(Array.from({ length: 5000 }, () => command), { getOwnPropertyDescriptor: (target, key) => {
            if (typeof key === 'string' && /^\d+$/u.test(key)) reads++;
            return Reflect.getOwnPropertyDescriptor(target, key);
        } });
        command = { commands: children, type: 'block' };
    }
    const work = { spent: 0 };
    expect(validateCommandBudgets([command], work)).toBeUndefined();
    expect(reads).toBeLessThanOrEqual(50_000);
    expect(work.spent).toBeLessThanOrEqual(50_001);
});
