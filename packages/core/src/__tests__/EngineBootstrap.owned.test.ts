import { describe, expect, it, vi } from 'vitest';

vi.mock('@pixi/sound', async () => {
    const { createPixiSoundMock } = await import('../test-utils/pixiSoundMock');
    return { sound: createPixiSoundMock() };
});
vi.mock('../managers/DisplayManager', async () => {
    const { createDisplayManagerMock } = await import('../test-utils/audioHarness');
    return { DisplayManager: class { constructor() { return createDisplayManagerMock(); } } };
});
vi.mock('../managers/InputManager', () => ({ InputManager: class { attach() {} destroy() {} detach() {} } }));

import { bootstrapEngine } from '../EngineBootstrap';

// eslint-disable-next-line unicorn/no-null -- Null explicitly disables fallback blips.
const disabledBlip = null;

async function settle() { for (let index = 0; index < 100; index++) await Promise.resolve(); }
function storage() {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key), removeItem: (key: string) => { values.delete(key); }, setItem: (key: string, value: string) => { values.set(key, value); } };
}

describe('default owned bootstrap with locale presentation', () => {
    it('routes host scene exclusions and authored-only storage through default handlers', async () => {
        const provider = storage();
        const engine = await bootstrapEngine({ authoredReadStorageKey: 'editor:project-A', canvas: {} as HTMLCanvasElement,
            config: { storage: provider }, defaultBlipUrl: disabledBlip, macros: { inner: [{ instant: true, lineId: 'shared', speaker: '', text: 'Macro', type: 'dialogue' }] },
            scenes: { preview: [{ instant: true, lineId: 'shared', speaker: '', text: 'Synthetic', type: 'dialogue' }, { name: 'inner', type: 'call' }] },
            untrackedReadScenes: ['preview'] });
        try {
            await engine.scenes.jumpToScene('preview'); engine.start(); await settle();
            expect(engine.stateManager.system.dialogue?.text).toBe('Synthetic'); expect(engine.readProgress.getAllAuthored?.()).toEqual([]);
            await engine.flow.playNext(); await settle();
            expect(engine.stateManager.system.dialogue?.text).toBe('Macro');
            expect(engine.readProgress.getAllAuthored?.()).toEqual([{ lineId: 'shared', unit: { kind: 'macro', name: 'inner' } }]);
            expect(provider.getItem('editor:project-A')).toContain('"macro","inner","shared"');
            expect(provider.getItem('zerith_read_progress:Game')).toBeUndefined();
        } finally { engine.destroy(); }
    });

    it('keeps preview and checkpoints usable when the host disables authored tracking', async () => {
        const provider = storage();
        const engine = await bootstrapEngine({ authoredReadTracking: false, canvas: {} as HTMLCanvasElement,
            config: { storage: provider }, defaultBlipUrl: disabledBlip,
            macros: { inner: [{ instant: true, lineId: 'shared', speaker: '', text: 'Macro', type: 'dialogue' }] },
            scenes: { preview: [{ instant: true, lineId: 'shared', speaker: '', text: 'Synthetic', type: 'dialogue' }, { name: 'inner', type: 'call' }] } });
        try {
            await engine.scenes.jumpToScene('preview'); engine.start(); await settle(); await engine.flow.playNext(); await settle();
            expect(engine.stateManager.system.dialogue?.text).toBe('Macro'); expect(engine.flow.currentPresentationSettled).toBe(true);
            expect(engine.checkpoints.list()).toHaveLength(2); expect(engine.readProgress.getAllAuthored?.()).toEqual([]); expect(engine.readProgress.getAll()).toEqual([]);
            expect(provider.getItem('zerith_read_progress:Game:authored-v2')).toBeUndefined();
        } finally { engine.destroy(); }
    });

    it('captures interactions automatically before first start and restores a localized chapter from a macro point', async () => {
        const scenes = { A: [{ instant: true, lineId: 'first', speaker: '', text: 'First', type: 'dialogue' }, { name: 'inner', type: 'call' }] };
        const macros = { inner: [{ instant: true, lineId: 'inner', speaker: '', text: 'Inner', type: 'dialogue' }] };
        const before = JSON.stringify({ macros, scenes });
        const engine = await bootstrapEngine({ canvas: {} as HTMLCanvasElement, config: { storage: storage() }, defaultBlipUrl: disabledBlip,
            locales: { fr: { locale: 'fr', namespaces: { 'macro.inner': { inner: 'Intérieur' }, 'scene.A': { first: 'Premier' } } } },
            macros, manifest: { localization: { defaultLocale: 'fr' } }, scenes });
        try {
            expect(Object.hasOwn(engine, 'destroy')).toBe(false); expect(engine.checkpoints.list()).toEqual([]);
            expect(engine.scenes.getOwnedContent?.()).toBeDefined();
            await engine.scenes.jumpToScene('A'); engine.start(); await settle();
            expect(engine.stateManager.system.dialogue?.text).toBe('Premier');
            const first = engine.checkpoints.list()[0]; expect(first).toBeDefined();
            await engine.flow.playNext(); await settle();
            expect(engine.stateManager.system.dialogue?.text).toBe('Intérieur');
            expect(engine.flow.currentPresentationContext?.provenance.origin).toMatchObject({ address: { unit: { kind: 'macro', name: 'inner' } } });
            expect(engine.checkpoints.list().at(-1)?.metadata.scene).toBe('A');
            await engine.restoreCheckpoint(first.handle); await settle();
            expect(engine.stateManager.system.dialogue?.text).toBe('Premier');
            expect(engine.scenes.currentSceneName).toBe('A'); expect(engine.checkpoints.list()).toHaveLength(1);
            expect(JSON.stringify({ macros, scenes })).toBe(before);
        } finally { engine.destroy(); }
    });

    it('refuses oversized raw content at the default owned admission boundary', async () => {
        await expect(bootstrapEngine({ canvas: {} as HTMLCanvasElement, config: { storage: storage() }, defaultBlipUrl: disabledBlip,
            scenes: { A: [{ speaker: '', text: 'x'.repeat(4 * 1024 * 1024), type: 'dialogue' }] } })).rejects.toThrow(/budget/);
    });
});
