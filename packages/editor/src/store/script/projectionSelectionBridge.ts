let resetSelection: (() => void) | undefined;

export function registerProjectionSelectionReset(reset: () => void): void {
    resetSelection = reset;
}

export function resetProjectionSelection(): void {
    resetSelection?.();
}
