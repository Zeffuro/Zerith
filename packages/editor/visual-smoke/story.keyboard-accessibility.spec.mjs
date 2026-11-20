import { expect } from '@playwright/test';

import { mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const line = text => ({ instant: true, speaker: '', text, type: 'dialogue' });
const story = [
    line('The station clock has stopped.'),
    { options: [
        { commands: [line('A brass compass clicks open.')], label: 'Open the brass compass' },
        { commands: [line('A distant train bell sounds.')], label: 'Wait for the train' },
    ], type: 'choice' },
];

async function tabTo(page, locator, limit = 20) {
    for (let step = 0; step < limit; step++) {
        if (await locator.evaluate(element => element === document.activeElement)) return;
        await page.keyboard.press('Tab');
    }
    await expect(locator).toBeFocused();
}

async function chooseStoryBranch(page, continueStory, choices, announcement, advanceKey = 'Enter') {
    await page.keyboard.press('Tab');
    await expect(continueStory).toBeFocused();
    await page.keyboard.press(advanceKey);
    const compass = choices.getByRole('button', { name: 'Open the brass compass' });
    const train = choices.getByRole('button', { name: 'Wait for the train' });
    await expect(compass).toBeFocused();
    const stale = await compass.elementHandle();
    await page.keyboard.press('Tab');
    await expect(train).toBeFocused();
    await page.keyboard.press('Space');
    await expect(announcement).toHaveText('Narrator: A distant train bell sounds.');
    await expect(continueStory).toBeFocused();
    await expect(choices).toHaveCount(0);
    await stale.evaluate(button => button.click());
    await expect(announcement).toHaveText('Narrator: A distant train bell sounds.');
}

test('Player exposes native story actions and restores Game menu focus after Resume', async ({ page }) => {
    await page.route('**/game.json', route => route.fulfill({ json: {
        id: 'story-keyboard-check', scenes: { intro: '/story-keyboard.json' },
        schemaVersion: 2, startScene: 'intro', title: 'Story keyboard check',
    } }));
    await page.route('**/story-keyboard.json', route => route.fulfill({ json: [
        { altText: 'A silver lantern lights the station.', assetUrl: '/station.svg', type: 'background' }, ...story,
    ] }));
    await page.route('**/station.svg', route => route.fulfill({
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>', contentType: 'image/svg+xml',
    }));
    await page.route('**/engine.config.json', route => route.fulfill({ json: {
        accessibility: { captions: true }, audio: { defaultBlipUrl: null }, input: { loadKey: 'PageDown', saveKey: 'Enter' }, schemaVersion: 2,
    } }));
    await page.goto('http://127.0.0.1:1423/');
    const newGame = page.getByRole('button', { exact: true, name: 'New Game' });
    await expect(newGame).toBeFocused();
    await page.keyboard.press('Enter');
    const canvas = page.getByRole('region', { name: 'Story keyboard check' });
    await expect(canvas).toBeFocused();
    const announcement = page.locator('[role="status"][aria-live="polite"]').filter({ visible: true });
    await expect(announcement).toHaveText('A silver lantern lights the station. Narrator: The station clock has stopped.');
    const archive = page.getByRole('log', { name: 'Visual descriptions' });
    await expect(archive).toHaveCount(0);
    const controls = page.getByRole('group', { name: 'Story controls' });
    const continueStory = controls.getByRole('button', { name: 'Continue story' });
    await chooseStoryBranch(page, continueStory, controls.getByRole('group', { name: 'Choose an option' }), announcement, 'Space');
    const menu = controls.getByRole('button', { name: 'Game menu' });
    await page.keyboard.press('Tab');
    await expect(menu).toBeFocused();
    await page.keyboard.press('Space');
    const resume = page.getByRole('button', { name: 'Resume', exact: true });
    await expect(resume).toBeFocused();
    await expect(controls).toHaveCount(0);
    await page.keyboard.press('Space');
    await expect(menu).toBeFocused();
    const descriptions = controls.locator('summary').filter({ hasText: 'Visual descriptions' });
    await page.keyboard.press('Tab');
    await expect(descriptions).toBeFocused();
    await page.keyboard.press('Space');
    await expect(archive).toHaveAttribute('aria-live', 'off');
    await expect(archive).toHaveText('A silver lantern lights the station.');
    await expect(announcement).toHaveText('Narrator: A distant train bell sounds.');
    await page.keyboard.press('Tab');
    await expect(archive).toBeFocused();
    await page.keyboard.press('PageDown');
    await expect(archive).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(descriptions).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(archive).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(menu).toBeFocused();
    await page.keyboard.press('Space');
    await tabTo(page, page.getByRole('button', { exact: true, name: 'Return to title' }));
    await page.keyboard.press('Enter');
    await tabTo(page, page.getByRole('button', { exact: true, name: 'Confirm' }));
    await page.keyboard.press('Enter');
    await expect(newGame).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(canvas).toBeFocused();
    await expect(archive).toHaveCount(0);
});

test('Editor Preview announces dialogue and supports a complete keyboard choice', async ({ page }) => {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'scenes/intro.json', scene => ({ ...scene, commands: story }));
    replaceJson(files, 'engine.config.json', config => ({ ...config, accessibility: { captions: true }, audio: { defaultBlipUrl: null } }));
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await page.evaluate(async root => {
        const { openProjectEntry } = await import('/src/services/openProjectEntry/index.ts');
        await openProjectEntry(`${root}/scenes/intro.json`, 'intro.json');
    }, root);
    const play = page.getByRole('button', { exact: true, name: 'Play Preview' });
    await play.focus();
    await page.keyboard.press('Enter');
    const preview = page.getByRole('application', { name: 'Game preview playback' });
    const stage = page.locator('#zerith-game-preview-stage');
    const announcement = stage.locator('[role="status"][aria-atomic="true"]');
    await expect(announcement).toHaveText('Narrator: The station clock has stopped.');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Focus Preview' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(preview).toBeFocused();
    const controls = stage.getByRole('group', { name: 'Story controls' });
    await chooseStoryBranch(page, controls.getByRole('button', { name: 'Continue story' }), controls.getByRole('group', { name: 'Choose an option' }), announcement);
    const stop = page.getByRole('button', { exact: true, name: 'Stop Preview' });
    await stop.focus();
    await page.keyboard.press('Enter');
    await expect(controls).toHaveCount(0);
    await expect(announcement).toBeEmpty();
});
