import { describe, expect, it, vi } from 'vitest';

import { captureEngineRestoreOwner, isEngineRestoreOwnerCurrent, registerEngineRestoreOwner } from '../engineRestoreOwnership';

function fixture() {
    const owner = { destroyed: false, manifest: { characters: { guide: { pose: 'normal' } } }, resolver: () => 'old', sequence: 1 };
    registerEngineRestoreOwner(owner, ['destroyed', 'manifest', 'resolver', 'sequence']);
    return owner;
}

describe('registered Engine restore ownership', () => {
    it('refuses preparation by a destroyed Engine', () => {
        const owner = fixture(); owner.destroyed = true;
        expect(() => captureEngineRestoreOwner(owner)).toThrow('destroyed');
    });

    it('refuses unregistered, foreign and forged ownership', () => {
        expect(() => captureEngineRestoreOwner({ manifest: {} })).toThrow('does not support');
        expect(isEngineRestoreOwnerCurrent({})).toBe(false);
        const owner = fixture();
        expect(isEngineRestoreOwnerCurrent(captureEngineRestoreOwner(owner))).toBe(true);
        expect(() => registerEngineRestoreOwner(owner, [])).toThrow('already exists');
    });

    it.each(['destroyed', 'resolver', 'sequence', 'manifest'] as const)('retires an owner after %s replacement', field => {
        const owner = fixture(); const token = captureEngineRestoreOwner(owner);
        Object.defineProperty(owner, field, { value: {} });
        expect(isEngineRestoreOwnerCurrent(token)).toBe(false);
    });

    it('rejects in-place manifest changes and newly introduced accessors without invoking them', () => {
        const owner = fixture(); const token = captureEngineRestoreOwner(owner);
        owner.manifest.characters.guide.pose = 'changed';
        expect(isEngineRestoreOwnerCurrent(token)).toBe(false);
        owner.manifest.characters.guide.pose = 'normal';
        const getter = vi.fn(() => 'normal');
        Object.defineProperty(owner.manifest.characters.guide, 'pose', { enumerable: true, get: getter });
        expect(isEngineRestoreOwnerCurrent(token)).toBe(false);
        expect(getter).not.toHaveBeenCalled();
    });
});
