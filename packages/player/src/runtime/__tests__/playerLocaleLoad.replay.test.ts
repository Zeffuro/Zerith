import { createRuntimeLocalization } from '@zeffuro/zerith-core/utils/Localization';
import { describe, expect, it, vi } from 'vitest';

import { EventBus } from '../../../../core/src/managers/EventBus';
import { FlowManager } from '../../../../core/src/managers/FlowManager';
import { SceneManager } from '../../../../core/src/managers/SceneManager';
import { createPlayerLocaleLoader } from '../playerLocaleLoad';

async function fixture() {
    const events = new EventBus();
    const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const scripts = { A: [1, 2].map(index => ({ lineId: `line${index}`, speaker: '', text: `Source ${index}`, type: 'dialogue' })) };
    const localization = createRuntimeLocalization({ defaultLocale: 'en', locales: Object.fromEntries(['en', 'fr'].map(locale => [locale, { locale, namespaces: { 'scene.A': { line1: `First ${locale}`, line2: `Second ${locale}` } } }])), scenes: scripts });
    const scenes = new SceneManager({ assets: { preloadSceneAssets: async () => {} }, events, logger });
    scenes.loadScenes(scripts); await scenes.jumpToScene('A');
    const flow = new FlowManager({ events, handlers: new Map(), logger: logger as never, scenes });
    const displayed: string[] = [];
    flow.registerHandler({ autoNext: false, execute: (command, context) => { displayed.push(localization.resolve({ kind: 'dialogue', lineId: String(command.lineId), source: String(command.text) }, context)); }, type: 'dialogue' });
    const loader = createPlayerLocaleLoader(localization, () => flow.acquireSuspension());
    flow.start(); await settle();
    return { displayed, flow, loader, localization, scenes };
}
async function settle() { for (let index = 0; index < 40; index++) await Promise.resolve(); }

describe('locale load commits with the default runtime suspension', () => {
    it('holds restored replay across reset until the staged locale has committed successfully', async () => {
        const h = await fixture();
        const save = h.flow.captureSaveContinuation();
        expect(h.displayed).toEqual(['First en']);
        await h.loader.load({ kind: 'locale', locale: 'fr' }, async () => {
            h.flow.stop();
            const prepared = await h.scenes.prepareSaveRestore('A', 0, save);
            h.scenes.commitSaveRestore(prepared); h.flow.restoreSaveContinuation(save); h.flow.start();
            await settle();
            expect(h.displayed).toEqual(['First en']);
            expect(h.localization.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
        });
        await settle();
        expect(h.displayed).toEqual(['First en', 'First fr']);
        h.flow.stop(); h.loader.dispose();
    });

    it('keeps following lines in the old active language after a required-content validation failure', async () => {
        const h = await fixture();
        await expect(h.loader.load({ kind: 'locale', locale: 'fr' }, () => Promise.reject(new Error('Required scene asset missing')))).rejects.toThrow('Required scene asset missing');
        await h.flow.playNext();
        expect(h.displayed).toEqual(['First en', 'Second en']);
        h.flow.stop(); h.loader.dispose();
    });
});
