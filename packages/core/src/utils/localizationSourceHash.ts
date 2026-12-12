import { sha256Bytes } from './sha256';

// Hash decoded display text and kind; authored metadata does not change a translation.
export function localizationSourceHash(kind: 'choice-option' | 'dialogue', text: string): string {
    return `sha256-v1:${sha256Bytes(new TextEncoder().encode(JSON.stringify([kind, text])))}`;
}

export function recognizedLocalizationSourceHash(value: unknown): value is string {
    return typeof value === 'string' && /^sha256-v1:[a-f\d]{64}$/u.test(value);
}
