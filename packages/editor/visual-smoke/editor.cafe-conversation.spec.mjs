import { expect } from '@playwright/test';

import { test } from './authoringHelpers.mjs';
import { chooseDialogueOption, dialogueState, expectDialogueLine, nextDialogue, openDialogueFixture, reachDialogueChoice, startDialogueScene } from './dialogueRuntimeHelpers.mjs';

const firstChoice = ['Give her time.', 'Admit you were nervous too.'];
const letterChoice = ['Ask to read the letter.', 'Let her say it in her own words.'];
const afterwards = ['Stay a little longer (replay).', 'Return to the showcase.'];
const opening = 'The café has stacked its spare chairs. Nora has ordered two cups and touched neither.';
const hiddenThought = 'There are a hundred clever answers. For once, none of them seem useful.';
const firstBranches = [
    ['We have until they ask us to leave. Possibly a little longer if we look apologetic.',
        'That is an extremely specific amount of time.', 'Her shoulders drop. Only a fraction, but enough to see.'],
    ['I walked past the door twice. I thought you might have changed your mind.',
        'I watched you do it. I thought you were checking the street number.', 'I was hoping that was what it looked like.'],
];
const letterBranches = [
    ['May I read it? All of it. Even the inventive parts.', 'Especially those. They took work.',
        'The paper is soft along the folds. Halfway down, the anger runs out and becomes a list of things she wanted to tell you.',
        'I would like to hear the rest of these.', 'You can start by answering your messages.'],
    ['You can keep the letter. I would rather listen to you now.', 'That version has fewer edits.',
        'I can manage a rough draft.', 'Then: I missed you. And I would rather not have to do it again.'],
];
const tails = ['Thank you for letting me get there slowly.', 'Next time, come through the door on the first try.'];

test.describe('authored cafe workflows', () => {
    // Full artwork fixture I/O and a complete story tour share this workflow budget.
    test.setTimeout(process.env.CI ? 180_000 : 60_000);

    for (const first of [0, 1]) {
        for (const letter of [0, 1]) {
            test(`cafe conversation plays ${firstChoice[first]} / ${letterChoice[letter]}`, async ({ page }, info) => {
                await openDialogueFixture(page, 'example-game');
                await startDialogueScene(page, 'cafe_conversation');
                await expectDialogueLine(page, opening);
                if (first === 0 && letter === 0) {
                    const canvas = page.getByRole('application', { name: /^Game preview(?: playback)?$/ }).locator('canvas');
                    await canvas.screenshot({ path: info.outputPath('cafe-conversation.png') });
                }
                await reachDialogueChoice(page, firstChoice);
                await chooseDialogueOption(page, first);
                await expectDialogueLine(page, firstBranches[first][0]);
                if (first === 0 && letter === 0) {
                    const saved = await page.evaluate(async () => {
                        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
                        const engine = useEngineBridgeStore.getState().engine;
                        engine.saves.save(1);
                        return engine.saves.load(1);
                    });
                    expect(saved.continuation.replay.command.text).toBe(firstBranches[0][0]);
                    await nextDialogue(page);
                    await expectDialogueLine(page, firstBranches[0][1]);
                    await page.evaluate(async saved => {
                        const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
                        await useEngineBridgeStore.getState().engine.applySaveState(saved);
                    }, saved);
                    await expectDialogueLine(page, firstBranches[0][0]);
                    expect((await dialogueState(page)).history.filter(text => text === firstBranches[0][0])).toHaveLength(1);
                }
                await reachDialogueChoice(page, letterChoice);
                await chooseDialogueOption(page, letter);
                await expectDialogueLine(page, letterBranches[letter][0]);
                const result = await reachDialogueChoice(page, afterwards);
                expect(result.variables).toMatchObject({ cafe_patient: first === 0, cafe_read_letter: letter === 0 });
                expect(result.history).toEqual(expect.arrayContaining([...firstBranches[first], ...letterBranches[letter], tails[first]]));
                for (const excluded of [...firstBranches[1 - first], ...letterBranches[1 - letter], tails[1 - first], hiddenThought]) {
                    expect(result.history).not.toContain(excluded);
                }
                expect(result.background).toBe('/assets/bg/cafe-night.webp');
                expect(result.sprites.juno).toMatchObject({ pose: 'normal', animation: undefined });
                expect(result.sprites.nora).toMatchObject({ pose: 'happy', animation: undefined });
                expect(result.actors.map(actor => actor.label).sort()).toEqual(['zerith-sprite:juno', 'zerith-sprite:nora']);
                for (const actor of result.actors) {
                    expect(actor.width).toBeGreaterThan(0);
                    expect(actor.height).toBeGreaterThan(0);
                }
                await chooseDialogueOption(page, 1);
                await expect.poll(async () => (await dialogueState(page)).scene).toBe('intro');
            });
        }
    }

    test('showcase menu enters the cafe and replay returns from night to the opening', async ({ page }) => {
        await openDialogueFixture(page, 'example-game');
        await page.getByRole('application', { name: /^Game preview(?: playback)?$/ }).click();
        expect(await page.evaluate(() => navigator.userActivation.hasBeenActive)).toBe(true);
        await startDialogueScene(page, 'intro');
        await expect.poll(async () => (await dialogueState(page)).background).toBe('/assets/bg/office.png');
        await expect.poll(async () => (await dialogueState(page)).actors.map(actor => actor.label).sort())
            .toEqual(['zerith-sprite:juno', 'zerith-sprite:nora']);
        await expect.poll(async () => (await dialogueState(page)).texts.some(text => text.includes('Zerith Example'))).toBe(true);
        await page.evaluate(async () => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const { useEngineBridgeStore } = await import('/src/store/useEngineBridgeStore.ts');
            useEngineBridgeStore.getState().engine.events.emit('input:confirm');
        });
        await reachDialogueChoice(page, ['Weather and layers', 'Logic and records', 'Staging and presentation', 'A quiet conversation']);
        await chooseDialogueOption(page, 3);
        await expectDialogueLine(page, opening);
        expect((await dialogueState(page)).variables.selected_route).toBe('cafe');
        await reachDialogueChoice(page, firstChoice);
        await chooseDialogueOption(page, 1);
        await expectDialogueLine(page, firstBranches[1][0]);
        await reachDialogueChoice(page, letterChoice);
        await chooseDialogueOption(page, 1);
        await expectDialogueLine(page, letterBranches[1][0]);
        const ending = await reachDialogueChoice(page, afterwards);
        expect(ending.background).toBe('/assets/bg/cafe-night.webp');
        expect(ending.history).toContain(tails[1]);
        expect(ending.history).not.toContain(hiddenThought);
        await chooseDialogueOption(page, 0);
        await expectDialogueLine(page, opening);
        const replay = await dialogueState(page);
        expect(replay.scene).toBe('cafe_conversation');
        expect(replay.background).toBe('/assets/bg/cafe-evening.webp');
        expect(replay.history.filter(text => text === opening)).toHaveLength(2);
    });
});
