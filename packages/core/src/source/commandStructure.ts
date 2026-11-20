const CHILD_KEYS = new Map<string, readonly string[]>([
    ['block', ['commands']],
    ['for', ['body']],
    ['if', ['onFalse', 'onTrue']],
    ['while', ['body']],
]);

export function commandChildKeys(type: string): readonly string[] {
    return CHILD_KEYS.get(type) ?? [];
}
