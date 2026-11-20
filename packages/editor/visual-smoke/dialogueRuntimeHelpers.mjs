import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup } from './authoringHelpers.mjs';

export async function openDialogueFixture(page, name, prepare) {
    await setup(page);
    const files = await readFixture(name);
    replaceJson(files, 'engine.config.json', config => ({ ...config,
        accessibility: { ...config.accessibility, reducedMotion: true, typewriterSpeedMultiplier: 0 },
        audio: { ...config.audio, defaultBlipUrl: null },
    }));
    prepare?.(files);
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await dock(page, 'preview');
    await expect.poll(() => page.evaluate(async root => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        return !!engine && engine.stateManager.getPersistent('projectPath') === root && engine.display.app.ticker?.started;
    }, root)).toBe(true);
    return root;
}

export async function startDialogueScene(page, scene) {
    await page.evaluate(async scene => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        engine.flow.stop();
        engine.clear();
        await engine.scenes.jumpToScene(scene);
        engine.start();
    }, scene);
}

export async function dialogueState(page) {
    return page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        const engine = useEngineBridgeStore.getState().engine;
        const texts = [];
        const visit = node => {
            if (typeof node.text === 'string') texts.push(node.text);
            for (const child of node.children ?? []) visit(child);
        };
        visit(engine.display.getLayer('ui'));
        const actors = engine.display.getLayer('sprites').children
            .filter(node => node.label?.startsWith('zerith-sprite:'))
            .map(node => ({ label: node.label, width: node.width, height: node.height, x: node.x, y: node.y }));
        return { actors, background: engine.stateManager.system.background, busy: engine.flow.isBusy,
            history: engine.history.getAll().map(entry => entry.text), message: engine.stateManager.system.dialogue?.text,
            scene: engine.currentSceneName, sprites: engine.stateManager.system.sprites, texts, variables: engine.stateManager.state };
    });
}

export async function expectDialogueLine(page, text) {
    await expect.poll(async () => {
        const state = await dialogueState(page);
        return state.message === text && !state.busy && state.texts.includes(text);
    }).toBe(true);
}

export async function nextDialogue(page) {
    await page.evaluate(async () => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        void useEngineBridgeStore.getState().engine.playNext();
    });
}

export async function reachDialogueChoice(page, labels) {
    for (let index = 0; index < 40; index++) {
        await expect.poll(async () => {
            const state = await dialogueState(page);
            return !state.busy || labels.every(label => state.texts.includes(label));
        }).toBe(true);
        const state = await dialogueState(page);
        if (labels.every(label => state.texts.includes(label))) return state;
        await nextDialogue(page);
    }
    throw new Error(`Did not reach choice: ${labels.join(' / ')}`);
}

export async function chooseDialogueOption(page, index) {
    await page.evaluate(async index => {
        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
        useEngineBridgeStore.getState().engine.events.emit('input:choose', index);
    }, index);
}
