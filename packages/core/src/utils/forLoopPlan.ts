export const MAX_FOR_COMMANDS = 50_000;

export interface ForLoopBounds {
    from?: unknown;
    step?: unknown;
    to?: unknown;
}

export function planForLoop(bounds: ForLoopBounds, bodyLength: number, spendStep: () => boolean = () => true) {
    const from = bounds.from === undefined ? 0 : bounds.from;
    const to = bounds.to === undefined ? 0 : bounds.to;
    const step = bounds.step === undefined ? 1 : bounds.step;
    if (typeof from !== 'number' || typeof to !== 'number' || typeof step !== 'number'
        || !Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(step) || step === 0) {
        throw new Error('For loop bounds and step must be finite numbers, with a nonzero step.');
    }
    let iterations = 0;
    for (let cursor = from; step > 0 ? cursor <= to : cursor >= to;) {
        if (!spendStep() || ++iterations * (bodyLength + 1) > MAX_FOR_COMMANDS) {
            throw new Error(`For loop expansion exceeds the ${MAX_FOR_COMMANDS} command budget.`);
        }
        const next = cursor + step;
        if (!Number.isFinite(next) || next === cursor) {
            throw new Error('For loop step must make finite numeric progress.');
        }
        cursor = next;
    }
    return { from, iterations, step };
}
