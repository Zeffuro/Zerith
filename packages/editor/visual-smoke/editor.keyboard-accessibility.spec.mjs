import { expect } from '@playwright/test';

import { mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

async function tabTo(page, locator, bound = 120) {
    await expect(locator).toBeAttached();
    for (let step = 0; step < bound; step += 1) {
        if (await locator.evaluate(element => element === document.activeElement)) return;
        await page.keyboard.press('Tab');
    }
    await expect(locator).toBeFocused();
}

async function openKeyboardFixture(page) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    replaceJson(files, 'scenes/intro.json', scene => ({
        ...scene,
        commands: [
            { key: 'chapter', type: 'set', value: 'intro' },
            { options: [{ commands: [{ speaker: 'aria', text: 'Nested dialogue', type: 'dialogue' }], label: 'Route' }], type: 'choice' },
        ],
    }));
    files['keyboard.txt'] = Buffer.from('Viewer keyboard test').toString('base64');
    await openFixture(page, await mountFixture(page, files));
}

test('keyboard opens Explorer entries, restores context and confirmation focus, switches tabs and exits Monaco', async ({ page }) => {
    await openKeyboardFixture(page);

    const root = page.getByRole('button', { name: /^Project actions for/u });
    await tabTo(page, root);
    await page.keyboard.press('Space');
    const rootActions = page.getByRole('group', { name: /^Actions for authoring/u });
    await expect(rootActions.getByRole('button', { name: 'New Scene Script...' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(root).toBeFocused();

    const file = page.getByRole('button', { exact: true, name: 'keyboard.txt' });
    await tabTo(page, file);
    await page.keyboard.press('F2');
    const rename = page.getByRole('textbox', { name: 'Rename keyboard.txt' });
    await expect(rename).toBeFocused();
    await expect(rename).toHaveValue('keyboard.txt');
    await page.keyboard.insertText('-draft');
    await page.keyboard.press('Escape');
    await expect(file).toBeFocused();
    await expect(file).toHaveCSS('outline-style', 'solid');

    await page.keyboard.press('Shift+F10');
    const actions = page.getByRole('group', { name: 'Actions for keyboard.txt' });
    await expect(actions.getByRole('button', { exact: true, name: 'Open' })).toBeFocused();
    await tabTo(page, actions.getByRole('button', { exact: true, name: 'Delete...' }), 15);
    await page.keyboard.press('Enter');
    const confirmation = page.getByRole('dialog', { name: 'Delete item?' });
    const cancel = confirmation.getByRole('button', { name: 'Cancel' });
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(confirmation.getByRole('button', { name: 'Delete' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(confirmation).toHaveCount(0);
    await expect(file).toBeFocused();

    await page.keyboard.press('Enter');
    const tabs = page.getByRole('tablist', { name: 'Open files' });
    const textTab = tabs.getByRole('tab', { name: 'keyboard.txt' });
    await expect(textTab).toHaveAttribute('aria-selected', 'true');
    const codeEditor = page.locator('.monaco-editor');
    const editor = codeEditor.getByRole('textbox');
    await expect(codeEditor).toBeVisible();
    await tabTo(page, editor);
    await page.keyboard.press('Control+m');
    await page.keyboard.press('Tab');
    await expect(editor).not.toBeFocused();
    expect(await page.locator('.monaco-editor:focus-within').count()).toBe(0);

    const config = page.getByRole('button', { exact: true, name: 'engine.config.json' });
    await tabTo(page, config);
    await page.keyboard.press('Enter');
    const configTab = tabs.getByRole('tab', { name: 'Engine Config' });
    await expect(configTab).toHaveAttribute('aria-selected', 'true');
    await tabTo(page, configTab);
    await page.keyboard.press('ArrowLeft');
    await expect(textTab).toBeFocused();
    await expect(textTab).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Shift+F10');
    const tabActions = page.getByRole('group', { name: 'Open file actions' });
    await expect(tabActions.getByRole('button', { exact: true, name: 'Close' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(textTab).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await tabTo(page, tabActions.getByRole('button', { exact: true, name: 'Move Tab Right' }), 6);
    await page.keyboard.press('Enter');
    await expect(tabs.getByRole('tab').first()).toHaveText('Engine Config');
    await expect(textTab).toBeFocused();
    await page.keyboard.press('Delete');
    await expect(textTab).toHaveCount(0);
    await expect(configTab).toBeFocused();
});

test('keyboard reaches Preview controls and keeps focus across playback changes', async ({ page }) => {
    await openKeyboardFixture(page);
    const controls = page.getByRole('group', { name: 'Preview controls' });
    const play = controls.getByRole('button', { exact: true, name: 'Play Preview' });
    await tabTo(page, play);
    await page.keyboard.press('Enter');

    const pause = controls.getByRole('button', { exact: true, name: 'Pause Preview' });
    const resume = controls.getByRole('button', { exact: true, name: 'Resume Preview' });
    await expect(pause).toBeEnabled();
    await expect(play).toBeFocused();
    const stop = controls.getByRole('button', { exact: true, name: 'Stop Preview' });
    await tabTo(page, pause);
    await page.keyboard.press('Space');
    await expect(resume).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(pause).toBeFocused();

    await tabTo(page, stop);
    await page.keyboard.press('Enter');
    await expect(stop).toBeFocused();
    await expect(pause).toBeDisabled();
});

test('keyboard selects nested Timeline commands, reaches Inspector, and returns from a stacked dialog', async ({ page }) => {
    await openKeyboardFixture(page);
    const scenes = page.getByRole('button', { exact: true, name: 'scenes' });
    await tabTo(page, scenes);
    if (await scenes.getAttribute('aria-expanded') !== 'true') await page.keyboard.press('Enter');
    await expect(scenes).toHaveAttribute('aria-expanded', 'true');
    const intro = page.getByRole('button', { exact: true, name: 'intro.json' });
    await tabTo(page, intro);
    await page.keyboard.press('Enter');

    const timeline = page.getByRole('region', { name: 'Command Timeline' });
    const nested = timeline.getByRole('button', { name: /dialogue.*Nested dialogue/u });
    await expect(nested).toBeVisible();
    await tabTo(page, nested);
    await expect(nested).toBeInViewport();
    await page.keyboard.press('Space');
    await expect(nested).toHaveAttribute('aria-pressed', 'true');
    const inspector = page.getByRole('tab', { exact: true, name: 'Inspector' });
    await tabTo(page, inspector);
    await page.keyboard.press('Enter');
    const dialogue = page.getByRole('tabpanel', { name: 'Inspector' }).getByRole('textbox', { exact: true, name: 'Text' });
    await tabTo(page, dialogue);
    await expect(dialogue).toHaveValue('Nested dialogue');
    await expect(dialogue).toHaveCSS('outline-style', 'solid');

    await tabTo(page, nested);
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('group', { name: 'Command actions' });
    await expect(menu.getByRole('button', { name: 'Copy', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(nested).toBeFocused();

    await page.keyboard.press('Control+Alt+s');
    const settings = page.getByRole('dialog', { exact: true, name: 'Settings' });
    const reset = settings.getByRole('button', { name: 'Reset All Settings' });
    await tabTo(page, reset);
    await page.keyboard.press('Enter');
    const confirmation = page.getByRole('dialog', { name: /Reset All Settings/u });
    await expect(confirmation.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(confirmation).toHaveCount(0);
    await expect(reset).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(nested).toBeFocused();

    const fileMenu = page.getByRole('button', { exact: true, name: 'File' });
    await tabTo(page, fileMenu);
    await page.keyboard.press('Enter');
    await tabTo(page, page.getByRole('menuitem', { name: /^Settings/u }));
    await page.keyboard.press('Enter');
    await expect(settings).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(fileMenu).toBeFocused();
});
