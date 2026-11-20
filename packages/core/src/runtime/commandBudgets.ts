import type { ContinuationWorkBudget } from '../managers/flowContinuation';
import type { BaseCommand } from '../types/Commands';

import { commandChildKeys } from '../source/commandStructure';
import { planForLoop } from '../utils/forLoopPlan';

type Task = { command: unknown; depth: number } | { leave: object };

export function validateCommandBudgets(commands: readonly BaseCommand[], work?: ContinuationWorkBudget): { commandCount: number } | undefined {
    const initial = work?.spent ?? 0;
    if (!Number.isSafeInteger(initial) || initial < 0 || initial > 200_000) return;
    let spent = 0;
    let commandCount = 0;
    const spend = () => ++spent + initial <= 200_000;
    const active = new Set<object>();
    const tasks: Task[] = [];
    const add = (value: unknown, depth: number): boolean => {
        if (value === undefined) return true;
        if (!Array.isArray(value) || value.length > 50_000) return false;
        for (let index = value.length - 1; index >= 0; index--) {
            if (!spend() || ++commandCount > 50_000) return false;
            tasks.push({ command: own(value, String(index)), depth });
        }
        return true;
    };
    try {
        if (!Array.isArray(commands) || !add(commands, 0)) return;
        while (tasks.length > 0) {
            const task = tasks.pop()!;
            if ('leave' in task) { active.delete(task.leave); continue; }
            if (task.depth > 64) return;
            const command = task.command;
            if (!command || typeof command !== 'object' || Array.isArray(command) || active.has(command)) return;
            const type = own(command, 'type');
            if (typeof type !== 'string') return;
            active.add(command);
            tasks.push({ leave: command });
            if (type === 'for') {
                const body = own(command, 'body');
                planForLoop({ from: own(command, 'from'), step: own(command, 'step'), to: own(command, 'to') }, Array.isArray(body) ? body.length : 0, spend);
            }
            if (type === 'while') {
                const count = own(command, 'maxIterations');
                if (count !== undefined && (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0 || count > 50_000)) return;
            }
            for (const key of commandChildKeys(type)) if (!add(own(command, key), task.depth + 1)) return;
            if (type === 'choice') {
                const options = own(command, 'options');
                if (options !== undefined) {
                    if (!Array.isArray(options) || options.length > 50_000) return;
                    for (let index = options.length - 1; index >= 0; index--) {
                        if (!spend()) return;
                        const option = own(options, String(index));
                        if (!option || typeof option !== 'object' || Array.isArray(option) || !add(own(option, 'commands'), task.depth + 1)) return;
                    }
                }
            }
        }
        return { commandCount };
    } catch { return; }
    finally { if (work) work.spent = initial + spent; }
}

function own(value: object, key: string): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && !Object.hasOwn(descriptor, 'value')) throw new Error('Executable command data cannot contain accessors.');
    return descriptor?.value;
}
