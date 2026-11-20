import { expect } from '@playwright/test';

import { replaceJson, test } from './authoringHelpers.mjs';
import { dialogueState, expectDialogueLine, nextDialogue, openDialogueFixture, startDialogueScene } from './dialogueRuntimeHelpers.mjs';

const unicodeLine = '<b>👩‍🚀e\u0301🇯🇵 &amp; ready</b>';

for (const multiplier of [0, 0.25]) {
    test(`dialogue expressions, hidden history and Unicode save replay at speed multiplier ${multiplier}`, async ({ page }) => {
        await openDialogueFixture(page, 'classic-vn-starter', files => {
            replaceJson(files, 'engine.config.json', config => ({ ...config,
                accessibility: { ...config.accessibility, reducedMotion: false, typewriterSpeedMultiplier: multiplier },
            }));
            replaceJson(files, 'data/characters.json', characters => ({ ...characters, aria: { ...characters.aria,
                displayName: 'Aria Vale', name: 'ari', talkAnimation: 'talk',
                animations: { talk: { frames: ['/assets/sprites/aria-normal.svg', '/assets/sprites/aria-smile.svg'], loop: true, speed: 15 } },
            } }));
            replaceJson(files, 'scenes/intro.json', scene => ({ ...scene, commands: [
                { action: 'show', id: 'aria', pose: 'normal', type: 'sprite' },
                { instant: true, speaker: 'aria', text: 'Ready.', type: 'dialogue' },
                { expressionRef: 'aria.smile', speaker: 'ari', text: unicodeLine, type: 'dialogue' },
                { backlogVisibility: 'hide', expressionRef: 'aria.normal', instant: true, speaker: 'ari', text: 'Hidden thought.', type: 'dialogue' },
                { instant: true, speaker: 'Aria Vale', text: 'After the thought.', type: 'dialogue' },
            ] }));
        });
        await startDialogueScene(page, 'intro');
        await expectDialogueLine(page, 'Ready.');
        const initial = await dialogueState(page);
        await page.evaluate(async () => {
            const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
            const engine = useEngineBridgeStore.getState().engine;
            let message;
            const visit = node => {
                if (node.text === 'Ready.') message = node;
                for (const child of node.children ?? []) visit(child);
            };
            visit(engine.display.getLayer('ui'));
            if (!message) throw new Error('Rendered dialogue text was not found.');
            let prototype = message;
            let descriptor;
            while (prototype && !descriptor) {
                descriptor = Object.getOwnPropertyDescriptor(prototype, 'text');
                prototype = Object.getPrototypeOf(prototype);
            }
            if (!descriptor?.set || !descriptor?.get) throw new Error('Rendered text accessor is unavailable.');
            globalThis.__dialogueFrames = [];
            Object.defineProperty(message, 'text', {
                configurable: true,
                get() { return descriptor.get.call(this); },
                set(value) { globalThis.__dialogueFrames.push(value); descriptor.set.call(this, value); },
            });
        });
        await nextDialogue(page);
        await expectDialogueLine(page, unicodeLine);
        const frames = await page.evaluate(() => globalThis.__dialogueFrames.filter(Boolean));
        expect(frames.every(frame => frame.isWellFormed())).toBe(true);
        expect(frames).not.toContain('<b>👩‍🚀e</b>');
        expect(frames.some(frame => /&(?:a|am|amp)?<\/b>$/u.test(frame))).toBe(false);
        if (multiplier === 0) expect(frames).toEqual([unicodeLine]);
        else expect(frames).toEqual(expect.arrayContaining(['<b>👩‍🚀</b>', '<b>👩‍🚀e\u0301</b>', '<b>👩‍🚀e\u0301🇯🇵</b>']));
        const expression = await dialogueState(page);
        expect(expression.sprites.aria).toMatchObject({ animation: undefined, pose: 'smile' });
        expect(expression.actors).toEqual(initial.actors);
        expect(await page.evaluate(async () => {
            const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
            const engine = useEngineBridgeStore.getState().engine;
            const expected = await engine.assets.load(engine.manifest.characters.aria.poses.smile);
            return engine.display.getLayer('sprites').children.find(node => node.label === 'zerith-sprite:aria').texture === expected;
        })).toBe(true);
        const saved = await page.evaluate(async () => {
            const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
            const engine = useEngineBridgeStore.getState().engine;
            engine.saves.save(1);
            return engine.saves.load(1);
        });
        expect(saved.system.history.map(entry => entry.text)).toEqual(['Ready.', unicodeLine]);
        await nextDialogue(page);
        await expectDialogueLine(page, 'Hidden thought.');
        expect((await dialogueState(page)).history).toEqual(['Ready.', unicodeLine]);
        await nextDialogue(page);
        await expectDialogueLine(page, 'After the thought.');
        await page.evaluate(async saved => {
            const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
            await useEngineBridgeStore.getState().engine.applySaveState(saved);
        }, saved);
        await expectDialogueLine(page, unicodeLine);
        expect((await dialogueState(page)).history).toEqual(['Ready.', unicodeLine]);
        await nextDialogue(page);
        await expectDialogueLine(page, 'Hidden thought.');
        await nextDialogue(page);
        await expectDialogueLine(page, 'After the thought.');
        const result = await dialogueState(page);
        expect(result.history).toEqual(['Ready.', unicodeLine, 'After the thought.']);
        expect(result.sprites.aria).toMatchObject({ animation: undefined, pose: 'normal' });
        expect(result.actors).toEqual(initial.actors);
    });
}
