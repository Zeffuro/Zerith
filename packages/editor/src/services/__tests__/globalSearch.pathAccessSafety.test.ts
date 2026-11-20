import { describe, expect, it, vi } from 'vitest';

import { getAtPath, setAtPath } from '../globalSearch/pathAccess';

describe('replacement path ownership', () => {
    it('refuses inherited intermediate and leaf properties without mutating prototypes', () => {
        const prototype = { label: 'hero', nested: { text: 'hero' } };
        const target: unknown = Object.create(prototype);
        expect(getAtPath(target, ['label'])).toBeUndefined();
        expect(getAtPath(target, ['nested', 'text'])).toBeUndefined();
        expect(setAtPath(target, ['label'], 'changed')).toBe(false);
        expect(setAtPath(target, ['nested', 'text'], 'changed')).toBe(false);
        expect(setAtPath({}, ['constructor', 'prototype', 'replacementProbe'], 'changed')).toBe(false);
        expect(prototype).toEqual({ label: 'hero', nested: { text: 'hero' } });
    });

    it('preserves valid own JSON __proto__ and constructor fields', () => {
        const target: unknown = JSON.parse('{"__proto__":{"text":"hero"},"constructor":{"prototype":{"text":"hero"}}}');
        expect(getAtPath(target, ['__proto__', 'text'])).toBe('hero');
        expect(setAtPath(target, ['__proto__', 'text'], 'changed')).toBe(true);
        expect(setAtPath(target, ['constructor', 'prototype', 'text'], 'changed')).toBe(true);
        expect(getAtPath(target, ['constructor', 'prototype', 'text'])).toBe('changed');
        expect(Object.getPrototypeOf(target)).toBe(Object.prototype);
    });

    it('does not invoke getters or setters while checking a path', () => {
        const getter = vi.fn(() => ({ text: 'hero' }));
        const setter = vi.fn();
        const target = Object.defineProperty({}, 'field', { get: getter, set: setter });
        expect(getAtPath(target, ['field'])).toBeUndefined();
        expect(setAtPath(target, ['field'], 'changed')).toBe(false);
        expect(setAtPath(target, ['field', 'text'], 'changed')).toBe(false);
        expect(getter).not.toHaveBeenCalled(); expect(setter).not.toHaveBeenCalled();
    });

    it('refuses array holes, invalid indices and read-only data leaves', () => {
        const target: string[] = [];
        target.length = 2;
        expect(getAtPath(target, [0])).toBeUndefined();
        expect(setAtPath(target, [0], 'changed')).toBe(false);
        expect(setAtPath(['hero'], [0.5], 'changed')).toBe(false);
        expect(setAtPath(Object.freeze({ text: 'hero' }), ['text'], 'changed')).toBe(false);
    });
});
