import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import type { WorkbenchResourceKind } from '../types';

import { useProjectStore } from '../../storeBootstrap';
import { useWorkbenchStore } from '../../useWorkbenchStore';

const manifest = '/Game/game.json';
const locale = '/Game/locales/fr.json';
const workbench = useWorkbenchStore.getState;
const project = useProjectStore.getState;

function edit(path: string, kind: WorkbenchResourceKind = 'json') {
    const id = `${kind}::${path}`;
    workbench().openOrFocusTab({ id, kind, path, textContent: '{}', title: path });
    workbench().updateTabContent(id, 'unsaved');
    return id;
}

describe('dirty file ownership when tabs close', () => {
    beforeEach(() => {
        workbench().clearTabs();
        project().setProject('/Game', []);
    });

    it.each(['closeOthers', 'closeToRight'] as const)('%s retires only removed drafts', action => {
        const keep = edit(locale);
        edit(manifest, 'manifest');
        project().markFileDirty('/Game/unrelated.json');
        workbench()[action](keep);
        expect([...project().dirtyFiles]).toEqual([locale, '/Game/unrelated.json']);
        workbench().clearTabs();
        expect([...project().dirtyFiles]).toEqual(['/Game/unrelated.json']);
    });

    it('retains a second dirty editor until its own close', () => {
        const raw = edit(manifest);
        const visual = edit(manifest, 'manifest');
        workbench().closeTab(raw);
        expect(project().isFileDirty(manifest)).toBe(true);
        expect(workbench().activeTab()?.textContent).toBe('unsaved');
        workbench().closeTab(visual);
        expect(project().isFileDirty(manifest)).toBe(false);
    });

    it('keeps independent raw path keys and case-sensitive browser files separate', () => {
        const path = '/Game/data.json';
        const alias = '/Game/./data.json';
        project().setActiveFile('/Game/Data.json', []);
        const raw = edit(path);
        edit(alias);
        workbench().closeTab(raw);
        expect([...project().dirtyFiles]).toEqual([alias]);
        expect(project().activeFile).toBe('/Game/Data.json');
    });

    it.each(['script', 'macros'] as const)('retires a closed JSON %s but keeps Writer source ownership', kind => {
        const path = '/Game/data.json';
        project().setActiveFile(path, []);
        edit(path, kind);
        edit('/Game/story.zerith', 'script');
        workbench().clearTabs();
        expect(project().activeFile).toBeUndefined();
        expect([...project().dirtyFiles]).toEqual(['/Game/story.zerith']);
    });

    it('does not clear a draft opened synchronously by a close subscriber', () => {
        const original = edit(manifest);
        const unsubscribe = useWorkbenchStore.subscribe(state => {
            if (state.tabs.length === 0) edit(manifest);
        });
        try {
            workbench().closeTab(original);
            expect(project().isFileDirty(manifest)).toBe(true);
        } finally {
            unsubscribe();
        }
    });

    it('leaves a replacement project generation in control of the same path', () => {
        edit(manifest);
        const unsubscribe = useWorkbenchStore.subscribe(() => {
            project().setProject('/Game', []);
            project().markFileDirty(manifest);
        });
        try {
            workbench().clearTabs();
            expect(project().isFileDirty(manifest)).toBe(true);
        } finally {
            unsubscribe();
        }
    });
});
