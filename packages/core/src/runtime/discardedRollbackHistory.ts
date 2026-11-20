const discarded = new WeakSet<object>();

export function hasDiscardedRollbackHistory(save: object): boolean { return discarded.has(save); }

export function markDiscardedRollbackHistory(save: object): void { discarded.add(save); }
