import { describe, expect, it, vi } from 'vitest';

import { buildDebugSourceTargets } from '../debugSourceTargets';

const line = (lineId?: string) => ({ lineId, type: 'dialogue' });
const unit = (commands: unknown[], name = 'A', kind: 'macro' | 'scene' = 'scene') => ({ commands, kind, name });
function ready(input: unknown) {
    const result = buildDebugSourceTargets(input); expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected available target index.');
    return result;
}

describe('pure authored debug target index', () => {
    it('separates scene/macro identities and normalized IDs while retaining exact paths', () => {
        const result = ready([unit([line(' shared ')], 'A'), unit([line('shared')], 'A', 'macro')]);
        expect(result.targets.map(target => [target.unit.kind, target.selector.value, target.path])).toEqual([['scene', 'shared', [0]], ['macro', 'shared', [0]]]);
        expect(new Set(result.targets.map(target => target.key)).size).toBe(2);
    });
    it('refuses both occurrences of a same-unit normalized ID while preserving another unique target', () => {
        const result = ready([unit([line('same'), { commands: [line(' same '), line('unique')], type: 'block' }])]);
        expect(result.targets.map(target => target.selector.value)).toEqual(['unique']);
        expect(result.counts.ambiguous).toBe(2); expect(result.diagnostics[0]).toMatchObject({ code: 'ambiguous-lineId', selector: { kind: 'lineId', value: 'same' } });
    });
    it('indexes only executable label.name exactly, including empty and whitespace names', () => {
        const result = ready([unit([{ name: '', type: 'label' }, { name: ' X ', type: 'label' }, { name: 'X', type: 'label' }, { name: 'x', type: 'label' }, { options: [{ label: 'fake', labelId: 'fake' }], type: 'choice' }])]);
        expect(result.targets.map(target => target.selector.value)).toEqual(['', ' X ', 'X', 'x']);
        expect(result.targets.every(target => target.selector.kind === 'label')).toBe(true);
    });
    it('keeps label and dialogue selectors distinct and diagnoses duplicate executable labels', () => {
        const result = ready([unit([line('same'), { name: 'same', type: 'label' }, { name: 'dup', type: 'label' }, { name: 'dup', type: 'label' }])]);
        expect(result.targets).toHaveLength(2); expect(result.targets[0].key).not.toBe(result.targets[1].key);
        expect(result.diagnostics[0].code).toBe('ambiguous-label');
    });
    it('retains known choice/block/branch/loop paths without expanding repeated occurrences', () => {
        const loop = { body: [{ body: [line('deep')], type: 'while' }], type: 'for' };
        const branch = { onTrue: [loop], type: 'if' };
        const block = { commands: [branch], type: 'block' };
        const result = ready([unit([{ options: [{ commands: [block] }], type: 'choice' }])]);
        expect(result.targets[0].path).toEqual([0, 'options', 0, 'commands', 0, 'commands', 0, 'onTrue', 0, 'body', 0, 'body', 0]);
        expect(result.targets).toHaveLength(1);
    });
    it('uses authored macro identity for a queued tail after jump B and grants no runtime capability', () => {
        const result = ready([unit([{ to: 'B', type: 'jump' }, line('tail')], 'inner/猫:unit', 'macro'), unit([line('tail')], 'B')]);
        expect(result.targets[0]).toMatchObject({ path: [1], unit: { kind: 'macro', name: 'inner/猫:unit' } });
        expect(Object.keys(result.targets[0]).toSorted()).toEqual(['key', 'path', 'selector', 'unit']);
    });
    it('ignores plugin-shaped child arrays/getters and option label IDs', () => {
        const getter = vi.fn(); const plugin = { type: 'custom' }; Object.defineProperty(plugin, 'commands', { get: getter });
        const result = ready([unit([plugin, { body: [line('fake')], type: 'plugin' }, line('real'), { options: [{ labelId: 'real' }], type: 'choice' }])]);
        expect(result.targets.map(target => target.selector.value)).toEqual(['real']); expect(getter).not.toHaveBeenCalled(); expect(result.counts.opaque).toBe(2);
    });
    it('supports reserved names and tuple keys without delimiter collisions', () => {
        const result = ready([unit([line('__proto__')], 'a:b'), unit([line('b:__proto__')], 'a'), unit([{ name: 'constructor', type: 'label' }], '__proto__')]);
        expect(new Set(result.targets.map(target => target.key)).size).toBe(3);
    });
    it('reports missing/blank/oversize IDs as unidentified instead of first-match targets', () => {
        const result = ready([unit([line(), line('  '), line('x'.repeat(513))])]);
        expect(result.targets).toHaveLength(0); expect(result.counts.unidentified).toBe(3); expect(result.diagnostics).toHaveLength(1); expect(result.diagnostics[0]).toMatchObject({ code: 'unidentified-dialogue', count: 3, path: [0] });
    });
    it('freezes detached DTOs while preserving caller mutability and original bytes', () => {
        const source = unit([line(' x ')]); const result = ready([source]);
        expect(Object.isFrozen(result.targets[0].path)).toBe(true); expect(Object.isFrozen(result.targets[0].unit)).toBe(true); expect(Object.isFrozen(result.diagnostics)).toBe(true);
        expect(Object.isFrozen(source)).toBe(false); source.name = 'changed'; source.commands.push(line('later'));
        expect(result.targets[0].unit.name).toBe('A'); expect(result.targets[0].selector.value).toBe('x'); expect(source.commands[0]).toEqual(line(' x '));
    });
    it.each(['child-accessor', 'id-accessor', 'type-accessor', 'option-accessor', 'sparse', 'cycle', 'block-missing', 'bad-options', 'bad-unit', 'duplicate-unit'])('fails whole index for %s without hiding earlier duplicates', failure => {
        const getter = vi.fn(); const commands: unknown[] = [line('good')]; let input: unknown = [unit(commands)];
        if (failure === 'child-accessor') { const c = { type: 'block' }; Object.defineProperty(c, 'commands', { get: getter }); commands.push(c); }
        if (failure === 'id-accessor' || failure === 'type-accessor') { const c = { type: 'dialogue' }; Object.defineProperty(c, failure === 'id-accessor' ? 'lineId' : 'type', { get: getter }); commands.push(c); }
        if (failure === 'option-accessor') { const option = {}; Object.defineProperty(option, 'commands', { get: getter }); commands.push({ options: [option], type: 'choice' }); }
        if (failure === 'sparse') commands.length = 2;
        if (failure === 'cycle') commands.push({ commands, type: 'block' });
        if (failure === 'block-missing') commands.push({ type: 'block' });
        if (failure === 'bad-options') commands.push({ options: {}, type: 'choice' });
        if (failure === 'bad-unit') input = [unit(commands, '')];
        if (failure === 'duplicate-unit') input = [unit(commands), unit([line('same')])];
        const result = buildDebugSourceTargets(input); expect(result.status).toBe('unavailable'); expect(result).not.toHaveProperty('targets'); expect(getter).not.toHaveBeenCalled();
    });
    it.each(['units', 'commands', 'depth', 'targets', 'diagnostics', 'strings'])('rejects bounded %s overflow as a whole operation', bound => {
        let input: unknown = [unit([])];
        if (bound === 'units') input = Array.from({ length: 10_001 }, (_, index) => unit([], String(index)));
        if (bound === 'commands') input = [unit(Array.from({ length: 200_001 }, () => ({ type: 'custom' })))];
        if (bound === 'targets') input = [unit(Array.from({ length: 10_001 }, (_, index) => line(String(index))))];
        if (bound === 'diagnostics') input = Array.from({ length: 257 }, (_, index) => unit([line()], String(index)));
        if (bound === 'strings') input = [unit([line(' '.repeat(8 * 1024 * 1024))])];
        if (bound === 'depth') { let commands: unknown[] = [line('deep')]; for (let index = 0; index < 65; index++) commands = [{ commands, type: 'block' }]; input = [unit(commands)]; }
        expect(buildDebugSourceTargets(input).status).toBe('unavailable');
    });
    it('accepts exact unit/ID/depth/target boundary values', () => {
        const result = ready([unit(Array.from({ length: 10_000 }, (_, index) => line(index === 0 ? 'x'.repeat(512) : String(index))))]);
        expect(result.targets).toHaveLength(10_000);
        expect(ready([unit([line('id')], '猫'.repeat(4096))]).targets[0].unit.name).toHaveLength(4096);
        let commands: unknown[] = [line('deep')]; for (let index = 0; index < 64; index++) commands = [{ commands, type: 'block' }];
        expect(ready([unit(commands)]).targets[0].path).toHaveLength(129);
    });
    it('accepts the exact command and diagnostic limits without output growth per opaque command', () => {
        expect(ready([unit(Array.from({ length: 200_000 }, () => ({ type: 'custom' })))]).counts.commands).toBe(200_000);
        expect(ready(Array.from({ length: 256 }, (_, index) => unit([line()], String(index)))).diagnostics).toHaveLength(256);
    });
    it('bounds copied tuple-key strings even when the input unit name is shared', () => {
        expect(buildDebugSourceTargets([unit(Array.from({ length: 2100 }, (_, index) => line(String(index))), 'x'.repeat(4096))]).status).toBe('unavailable');
    });
    it('never invokes inherited serialization hooks while creating structured keys', () => {
        const getter = vi.fn(); let result: ReturnType<typeof buildDebugSourceTargets>;
        Object.defineProperty(Array.prototype, 'toJSON', { configurable: true, get: getter });
        try { result = buildDebugSourceTargets([unit([line('id')], 'A')]); } finally { Reflect.deleteProperty(Array.prototype, 'toJSON'); }
        expect(getter).not.toHaveBeenCalled(); expect(result.status).toBe('ready');
    });

    it('keeps a unique executable label available in a normal chapter with 300 unidentified dialogue lines', () => {
        const source = [unit([...Array.from({ length: 300 }, () => line()), { name: 'work in progress', type: 'label' }])];
        const result = ready(source);
        expect(result.targets.map(target => target.selector.value)).toEqual(['work in progress']);
        expect(result.counts.unidentified).toBe(300);
        expect(result.diagnostics).toHaveLength(1); expect(result.diagnostics[0]).toMatchObject({ code: 'unidentified-dialogue', count: 300, path: [0] });
    });

    it('keeps walking after 300 unidentified lines to detect nested duplicate IDs and a later malformed collection', () => {
        const commands = [...Array.from({ length: 300 }, () => line()), line('duplicate'), { commands: [line(' duplicate '), { name: 'label', type: 'label' }], type: 'block' }];
        const result = ready([unit(commands)]);
        expect(result.targets.map(target => target.selector.value)).toEqual(['label']); expect(result.counts.ambiguous).toBe(2);
        expect(result.diagnostics.map(issue => issue.code)).toEqual(['unidentified-dialogue', 'ambiguous-lineId']);
        expect(buildDebugSourceTargets([unit([...commands, { commands: {}, type: 'block' }])]).status).toBe('unavailable');
    });

});
