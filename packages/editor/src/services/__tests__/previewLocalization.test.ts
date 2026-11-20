import type { Engine, ExecutionContext, Script } from '@zeffuro/zerith-core';

import { describe, expect, it, vi } from 'vitest';

import { authoredProvenance } from '../../../../core/src/runtime/commandProvenance';
import { bindPreviewLocalization, capturePreviewLocalization, createPreviewLocalizationGateway, previewLocalizationSnapshot, refreshStoppedPreviewLocalization } from '../previewLocalization';

const line = { lineId: 'shared', speaker: '', text: 'Source', type: 'dialogue' };
const text = { kind: 'dialogue' as const, lineId: 'shared', source: 'Source' };
const execution: ExecutionContext = { executionScene: 'preview', generation: 1, occurrence: 1, provenance: authoredProvenance('scene', 'preview', [0]) };
function input() {
    return { activeFile: '/Game/A.json', defaultLocale: 'fr', fontFamilies: { fr: 'owned-preview-font' }, locales: { fr: { locale: 'fr', namespaces: { customA: { shared: 'A translation' }, customB: { shared: 'B translation' }, 'scene.preview': { shared: 'Never guess' } } } }, profiles: { fr: { font: { assetUrl: 'fr.woff2', family: 'Requested' }, images: { 'a.png': 'fr.png' }, voices: { customA: { shared: 'a.ogg' }, customB: { shared: 'b.ogg' } } } }, sceneNamespaces: { A: 'customA', B: 'customB' }, scenePaths: { A: '/Game/A.json', B: '/Game/B.json' }, scenes: { A: [line], B: [line] } };
}

describe('owned preview localization gateway', () => {
    it('captures the mounted locale across refresh, including equal-content refresh and rebinding', () => {
        const current = input();
        const gateway = createPreviewLocalizationGateway(script => previewLocalizationSnapshot(current, script), () => true);
        const engine = {} as Engine;
        const unbind = bindPreviewLocalization(engine, gateway);
        gateway.refresh([line]);
        const original = capturePreviewLocalization(engine)!;
        expect(original.signature).toContain('A translation');
        expect(original.signature).not.toContain('owned-preview-font');
        current.locales.fr.namespaces.customA.shared = 'Different';
        expect(capturePreviewLocalization(engine)?.signature).toBe(original.signature);
        gateway.refresh([line]);
        const updated = capturePreviewLocalization(engine)!;
        expect(original.current()).toBe(false);
        expect(updated.signature).toContain('Different');
        gateway.refresh([line]);
        expect(updated.current()).toBe(false);
        const refreshed = capturePreviewLocalization(engine)!;
        expect(refreshed.signature).toBe(updated.signature);
        const unbindAgain = bindPreviewLocalization(engine, gateway);
        unbind();
        expect(refreshed.current()).toBe(false);
        expect(capturePreviewLocalization(engine)?.signature).toBe(updated.signature);
        unbindAgain();
    });

    it('freezes the synthetic preview binding until a stopped playback refresh across tabs with shared IDs', () => {
        const current = input();
        const read = vi.fn<(script?: Script) => ReturnType<typeof previewLocalizationSnapshot>>(script => previewLocalizationSnapshot(current, script));
        const gateway = createPreviewLocalizationGateway(read, () => true);
        const engine = { flow: { isBusy: false, isStarted: false } };
        const unbind = bindPreviewLocalization(engine as unknown as Engine, gateway);
        expect(refreshStoppedPreviewLocalization(engine as unknown as Engine, [line])).toBe(true);
        expect(gateway.resolve(text, execution)).toBe('A translation');
        expect(gateway.resources.voice({ lineId: 'shared', source: 'Source' }, execution)).toEqual({ assetUrl: 'a.ogg' });
        current.activeFile = '/Game/B.json';
        expect(gateway.resolve(text, execution)).toBe('A translation');
        expect(gateway.resources.voice({ lineId: 'shared', source: 'Source' }, execution)).toEqual({ assetUrl: 'a.ogg' });
        expect(read).toHaveBeenCalledOnce();
        engine.flow.isStarted = true;
        expect(refreshStoppedPreviewLocalization(engine as unknown as Engine, [line])).toBe(false);
        expect(gateway.resolve(text, execution)).toBe('A translation');
        expect(gateway.resources.voice({ lineId: 'shared', source: 'Source' }, execution)).toEqual({ assetUrl: 'a.ogg' });
        engine.flow.isStarted = false;
        expect(refreshStoppedPreviewLocalization(engine as unknown as Engine, [line])).toBe(true);
        expect(gateway.resolve(text, execution)).toBe('B translation');
        expect(gateway.resources.voice({ lineId: 'shared', source: 'Source' }, execution)).toEqual({ assetUrl: 'b.ogg' });
        expect(gateway.resources.font()?.renderFamily).toBe('owned-preview-font');
        unbind();
    });

    it('falls back to source for an unknown or ambiguous file binding rather than guessing a preview namespace', () => {
        const current = input();
        current.activeFile = '/Game/unregistered.json';
        const gateway = createPreviewLocalizationGateway(script => previewLocalizationSnapshot(current, script), () => true);
        gateway.refresh([line]);
        expect(gateway.resolve(text, execution)).toBe('Source');
        current.activeFile = '/Game/A.json';
        current.scenePaths.B = '/Game/A.json';
        gateway.refresh([line]);
        expect(gateway.resolve(text, execution)).toBe('Source');
    });

    it('indexes the canonical draft once and keeps registered macros available from an unbound preview', () => {
        const current = { ...input(), macroNamespaces: { spoken: 'spoken' }, macros: { spoken: [line] },
            voiceInventory: ['assets/voice/customA/shared.wav', 'assets/voice/spoken/shared.wav'],
            voiceMatching: { directory: 'assets/voice', extension: 'wav' } };
        const draft = previewLocalizationSnapshot(current, [{ ...line, text: 'Draft' }]).catalog.autoVoice;
        expect(draft?.previewScene).toBe('A');
        const draftIndex = draft?.index;
        expect(draftIndex?.status === 'ready' && draftIndex.entries.filter(entry => entry.unit.kind === 'scene' && entry.unit.name === 'A')).toEqual([
            { assetUrl: 'assets/voice/customA/shared.wav', lineId: 'shared', path: [0], status: 'matched', unit: { kind: 'scene', name: 'A' } },
        ]);
        const scratch = previewLocalizationSnapshot({ ...current, activeFile: '/Game/unregistered.json' }, [line]).catalog;
        expect(scratch.scenes).not.toHaveProperty('preview');
        expect(scratch.autoVoice?.previewScene).toBeUndefined();
        const index = scratch.autoVoice?.index;
        expect(index?.status === 'ready' && index.lookup({ path: [0], unit: { kind: 'macro', name: 'spoken' } }, 'shared')).toMatchObject({ assetUrl: 'assets/voice/spoken/shared.wav', status: 'matched' });
    });

    it('rejects retired project ownership and prevents an older binding cleanup from removing the newer owner', () => {
        let owned = true;
        const gateway = createPreviewLocalizationGateway(script => previewLocalizationSnapshot(input(), script), () => owned);
        gateway.refresh([line]);
        const image = gateway.resources.captureImages();
        expect(image('a.png')).toBe('fr.png');
        owned = false;
        expect(image('a.png')).toBe('a.png');
        expect(gateway.resources.font()).toBeUndefined();
        expect(gateway.resolve(text, execution)).toBe('Source');
        expect(gateway.refresh([line])).toBe(false);
        const engine = { flow: { isBusy: false, isStarted: false } } as unknown as Engine;
        const releaseOld = bindPreviewLocalization(engine, gateway);
        const newer = { refresh: vi.fn(() => true), resolve: () => 'New' };
        const releaseNew = bindPreviewLocalization(engine, newer);
        releaseOld();
        expect(refreshStoppedPreviewLocalization(engine, [line])).toBe(true);
        expect(newer.refresh).toHaveBeenCalledOnce();
        releaseNew();
    });
});
