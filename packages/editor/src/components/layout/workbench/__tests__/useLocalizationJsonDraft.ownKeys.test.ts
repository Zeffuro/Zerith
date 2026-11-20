import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { WorkbenchTab } from '../../../../store/useWorkbenchStore';

const mocks = vi.hoisted(() => ({
    project: { localePaths: {}, locales: {}, projectGeneration: 1, projectPath: '/Game' },
    save: vi.fn<(path: string) => Promise<void>>(),
    tabs: [] as WorkbenchTab[],
    update: vi.fn<(id: string, text: string, options?: { markDirty?: boolean }) => void>(),
}));
vi.mock('react', () => ({ useCallback: (callback: unknown) => callback }));
vi.mock('../../../../store/storeBootstrap', () => ({ useProjectStore: Object.assign((selector: (state: typeof mocks.project) => unknown) => selector(mocks.project), { getState: () => mocks.project }) }));
vi.mock('../../../../services/localizationDrafts', () => ({ saveLocalizationFileDraft: mocks.save }));
vi.mock('../../../../store/useWorkbenchStore', () => ({ useWorkbenchStore: { getState: () => ({ tabs: mocks.tabs, updateTabContent: mocks.update }) } }));

import { useLocalizationJsonDraft } from '../useLocalizationJsonDraft';

const tab = { id: 'manifest', kind: 'manifest' as const, path: '/Game/game.json', title: 'game.json' };

beforeEach(() => {
    Object.assign(mocks.project, { localePaths: {}, locales: {}, projectGeneration: 1, projectPath: '/Game' });
    mocks.tabs = [tab];
    mocks.save.mockReset().mockResolvedValue();
    mocks.update.mockReset();
});

describe('shared localization JSON draft identity', () => {
    it.each(['__proto__', 'constructor'])('recognizes the manifest backing a special locale (%s)', async locale => {
        mocks.project.locales = Object.fromEntries([[locale, { locale, namespaces: {} }]]);
        mocks.project.localePaths = {};
        const result = useLocalizationJsonDraft(tab, true);
        expect(result.shared).toBe(true);
        await result.save();
        expect(mocks.save).toHaveBeenCalledWith(tab.path);
    });

    it('uses the canonical raw manifest with only external locale bundles and follows its refreshed text', async () => {
        const bundle = { en: { locale: 'en', namespaces: {} } };
        const localePath = '/Game/locales/en.json';
        const external = { id: 'external-locale', kind: 'json' as const, path: localePath, title: 'en.json' };
        const other = { ...tab, id: 'nested-game', path: '/Game/examples/game.json' };
        const raw = { ...tab, kind: 'json' as const, path: '/Game/./game.json', savedTextContent: '{}', textContent: '{}' };
        Object.assign(mocks.project, { localePaths: { en: localePath }, locales: bundle });
        mocks.tabs = [raw, external, other];
        const result = useLocalizationJsonDraft(raw, true);
        expect(result.shared).toBe(true);
        expect(useLocalizationJsonDraft(external, true).shared).toBe(true);
        expect(useLocalizationJsonDraft(other, true).shared).toBe(false);
        expect(useLocalizationJsonDraft(raw, false).shared).toBe(false);

        result.setContent('{broken');
        expect(mocks.update).toHaveBeenCalledWith(raw.id, '{broken', { markDirty: true });
        const text = '{"localization":{"profiles":{"en":{"font":{"assetUrl":"assets/font.woff2","family":"English"}}}}}';
        mocks.tabs[0] = { ...raw, savedTextContent: text, textContent: text };
        expect(result.getContent()).toBe(text);
        await result.save();
        expect(mocks.save).toHaveBeenCalledWith(raw.path);

        mocks.project.projectGeneration++;
        expect(result.getContent()).toBeUndefined();
        await expect(result.save()).rejects.toThrow('Localization editor changed');
        expect(mocks.save).toHaveBeenCalledTimes(1);
    });
});
