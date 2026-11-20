import { describe, expect, it, vi } from 'vitest';

import type { WorkbenchTab } from '../../store/workbench/types';

import { createJsonEditorDraftSessions } from '../../components/layout/workbench/jsonEditorDraftSessions';

vi.mock('../../store/useWorkbenchStore', () => ({ useWorkbenchStore: {} }));

const tab = (id: string): WorkbenchTab => ({ id, kind: 'json', path: `/Game/${id}.json`, title: id });

describe('JSON editor draft model lifetimes', () => {
    it('retains inactive draft tokens while both tabs remain open', () => {
        const a = tab('a'), b = tab('b'), owner = createJsonEditorDraftSessions();
        const first = owner.get(a), second = owner.get(b);
        expect(owner.synchronize([a, b]).size).toBe(0);
        expect(owner.get(a)).toBe(first); expect(owner.current(first, [a, b])).toBe(true);
        expect(owner.current(second, [a, b])).toBe(true); expect(owner.owns(first.token)).toBe(true);
    });
    it('rejects a closed model and allocates a fresh key on same-id reopen', () => {
        const a = tab('a'), owner = createJsonEditorDraftSessions();
        const first = owner.get(a);
        expect(owner.synchronize([]).has(first.token)).toBe(true);
        const reopened = owner.get({ ...a });
        expect(reopened.key).not.toBe(first.key); expect(reopened.token).not.toBe(first.token);
        expect(owner.current(first, [a])).toBe(false); expect(owner.current(reopened, [a])).toBe(true);
    });
    it.each(['path', 'kind'] as const)('retires a changed %s before the model can be adopted again', field => {
        const a = tab('a'), owner = createJsonEditorDraftSessions();
        const first = owner.get(a);
        const changed = { ...a, [field]: field === 'path' ? '/Game/other.json' : 'script' };
        expect(owner.synchronize([changed]).has(first.token)).toBe(true);
        expect(owner.current(first, [changed])).toBe(false); expect(owner.get(changed)).not.toBe(first);
    });
    it('keeps ordinary tab content object churn in the same model lifetime', () => {
        const a = tab('a'), owner = createJsonEditorDraftSessions();
        const changed = { ...a, dirty: true, textContent: 'new' }, first = owner.get(a);
        expect(owner.synchronize([changed]).size).toBe(0); expect(owner.get(changed)).toBe(first);
    });
    it('blocks callbacks after unmount and supports the same mount effect replay', () => {
        const a = tab('a'), owner = createJsonEditorDraftSessions();
        const first = owner.get(a);
        owner.dispose(); expect(owner.current(first, [a])).toBe(false);
        owner.activate(); expect(owner.current(first, [a])).toBe(true);
    });
});
