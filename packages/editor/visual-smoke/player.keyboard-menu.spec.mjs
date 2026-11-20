import { expect, test } from '@playwright/test';

const dialog = page => page.getByRole('dialog');
const control = (page, name, exact = true) => dialog(page).getByRole('button', { exact, name });
const press = (page, key) => page.keyboard.press(key);
const firstLine = 'Every classic visual novel starts with a room, a choice, and a promise.';

async function openTitle(page) {
    await page.route('**/engine.config.json', async route => {
        const response = await route.fetch();
        const config = await response.json();
        config.accessibility = { ...config.accessibility, captions: true, reducedMotion: true };
        config.input = { ...config.input, backKeys: ['Escape'], confirmKeys: ['Enter', 'j'], menuKey: 'p' };
        config.player = { actionLabels: { 'new-game': 'Start the story', settings: 'Preferences' }, saveSlots: 2 };
        await route.fulfill({ response, json: config });
    });
    await page.goto('http://127.0.0.1:1423/');
    await expect(control(page, 'Start the story')).toBeFocused();
}

async function tabTo(page, locator, maxTabs) {
    for (let i = 0; i < maxTabs; i++) {
        await press(page, 'Tab');
        if (await locator.evaluate(node => node === document.activeElement)) break;
    }
    await expect(locator).toBeFocused();
}

test('keyboard settings preserve native inputs, trap Tab and return to the authored title action', async ({ page }) => {
    await openTitle(page);
    await expect(control(page, 'Continue')).toBeDisabled();
    await press(page, 'Tab');
    await expect(control(page, 'Load')).toBeFocused();
    await press(page, 'Enter');
    await expect(control(page, 'Back')).toBeFocused();
    await expect(control(page, 'Slot 1', false)).toBeDisabled();
    await press(page, 'Tab');
    await expect(control(page, 'Back')).toBeFocused();
    await press(page, 'Escape');
    await expect(control(page, 'Load')).toBeFocused();
    await press(page, 'Tab');
    await expect(control(page, 'Preferences')).toBeFocused();
    await press(page, 'j');
    await expect(control(page, 'Back')).toBeFocused();
    await press(page, 'Tab');
    const master = dialog(page).getByRole('slider', { name: 'Master volume' });
    await expect(master).toBeFocused();
    await press(page, 'Home');
    await press(page, 'ArrowUp');
    await expect(master).toHaveValue('0.05');
    await expect(master).toBeFocused();

    const mute = dialog(page).getByRole('checkbox', { name: 'Mute audio' });
    await tabTo(page, mute, 4);
    await press(page, 'Space');
    await expect(mute).toBeChecked();
    await expect(mute).toBeFocused();
    const skipMode = dialog(page).getByRole('combobox', { name: 'Skip mode' });
    await tabTo(page, skipMode, 18);
    await expect(skipMode).toHaveValue('read');
    await press(page, 'ArrowDown');
    await expect(skipMode).toHaveValue('all');
    await expect(skipMode).toBeFocused();
    await press(page, 'r');
    await expect(skipMode).toHaveValue('read');
    await expect(skipMode).toBeFocused();

    const reset = control(page, 'Reset settings');
    await tabTo(page, reset, 16);
    await press(page, 'Enter');
    await expect(reset).toBeFocused();
    await expect(master).toHaveValue('1');
    await press(page, 'Tab');
    await expect(control(page, 'Back')).toBeFocused();
    await press(page, 'Shift+Tab');
    await expect(reset).toBeFocused();
    await press(page, 'Escape');
    await expect(control(page, 'Preferences')).toBeFocused();
});

test('keyboard save, confirmation and history return focus to their originating controls after errors', async ({ page }) => {
    await openTitle(page);
    await press(page, 'Enter');
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByRole('status').filter({ hasText: firstLine })).toBeVisible();
    await press(page, 'p');
    await expect(control(page, 'Resume')).toBeFocused();
    await press(page, 'Tab');
    await expect(control(page, 'Save')).toBeFocused();
    await press(page, 'Enter');
    await expect(control(page, 'Back')).toBeFocused();
    await press(page, 'Tab');
    await press(page, 'Tab');
    const slot = control(page, 'Slot 2', false);
    await expect(slot).toBeFocused();
    await press(page, 'Enter');
    await expect(dialog(page).getByRole('status')).toHaveText('Saved to slot 2.');
    await expect(slot).toBeFocused();
    await press(page, 'Enter');
    await expect(dialog(page)).toHaveAccessibleDescription('Replace the save in slot 2?');
    await expect(control(page, 'Cancel')).toBeFocused();
    await press(page, 'Escape');
    await expect(slot).toBeFocused();

    await page.evaluate(() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key.endsWith(':zerith_save_2')) throw new DOMException('Storage is full.', 'QuotaExceededError');
            return write.call(this, key, value);
        };
    });
    await press(page, 'Enter');
    await press(page, 'Tab');
    await press(page, 'Enter');
    await expect(dialog(page).getByRole('status')).toHaveText('Storage is full.');
    await expect(control(page, 'Confirm')).toBeFocused();
    await press(page, 'Escape');
    await expect(slot).toBeFocused();
    await press(page, 'Escape');
    await expect(control(page, 'Save')).toBeFocused();
    await press(page, 'Tab');
    await press(page, 'Enter');
    await expect(dialog(page).getByRole('heading', { level: 1 })).toHaveText('Load game');
    await press(page, 'Tab');
    await expect(slot).toBeFocused();
    await press(page, 'Enter');
    await expect(control(page, 'Cancel')).toBeFocused();
    await press(page, 'Escape');
    await expect(slot).toBeFocused();
    await press(page, 'Escape');
    await expect(control(page, 'Load')).toBeFocused();

    await press(page, 'Tab');
    await expect(control(page, 'History')).toBeFocused();
    await press(page, 'Enter');
    await expect(dialog(page).getByText(firstLine, { exact: true })).toBeVisible();
    await press(page, 'Escape');
    await expect(control(page, 'History')).toBeFocused();
    await tabTo(page, control(page, 'Return to title'), 4);
    await press(page, 'Enter');
    await expect(control(page, 'Cancel')).toBeFocused();
    await press(page, 'Escape');
    await expect(control(page, 'Return to title')).toBeFocused();
    await press(page, 'Enter');
    await press(page, 'Tab');
    await press(page, 'Enter');
    await expect(control(page, 'Start the story')).toBeFocused();
    await press(page, 'Tab');
    await expect(control(page, 'Continue')).toBeFocused();
    await press(page, 'Enter');
    await expect(dialog(page)).toBeHidden();
    await press(page, 'p');
    await expect(control(page, 'Resume')).toBeFocused();
});
