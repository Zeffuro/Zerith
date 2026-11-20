import { expect, test } from '@playwright/test';

test('the custom host checks evidence, resets and retires the hearing handlers', async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('/');
    const status = page.getByRole('status');
    const visitorSheet = page.getByRole('button', { name: 'Inspect visitor sheet' });
    const keyLog = page.getByRole('button', { name: 'Inspect signed key log' });
    const record = page.getByRole('button', { name: 'Hear Rowan' });
    const evidence = page.getByLabel('Evidence to present');
    const challenge = page.getByRole('button', { name: 'Check against Rowan’s statement' });
    const reset = page.getByRole('button', { name: 'Restart hearing' });
    const deactivate = page.getByRole('button', { name: 'Deactivate plugin' });

    await expect(status).toHaveText('The committee is ready to hear the case.');
    await page.keyboard.press('Tab');
    await expect(visitorSheet).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(keyLog).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(record).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(evidence).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(challenge).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(status).toContainText('Hear Rowan’s statement');

    await record.press('Enter');
    await expect(page.locator('#testimony')).toContainText('before six');
    await challenge.press('Enter');
    await expect(status).toContainText('Inspect the visitor sheet');
    await visitorSheet.press('Enter');
    await expect(status).toContainText('a delivery at 6:20 p.m.');
    await challenge.press('Enter');
    await expect(status).toContainText('Challenge unsupported');
    await keyLog.press('Enter');
    await expect(status).toContainText('its chipped green tag');
    await evidence.press('End');
    await expect(evidence).toHaveValue('key-log');
    await challenge.press('Enter');
    await expect(status).toContainText('Challenge supported. The signed log puts the return at 6:40 p.m.');
    await expect(page.locator('#testimony')).toContainText('before six');
    await expect(page.locator('#observations li')).toHaveCount(2);

    await reset.press('Enter');
    await expect(status).toHaveText('The hearing has restarted.');
    await expect(page.locator('#testimony')).toHaveText('No testimony recorded yet.');
    await expect(page.locator('#observations li')).toHaveText('No evidence inspected yet.');
    await expect(evidence).toHaveValue('visitor-sheet');
    await keyLog.press('Enter');
    await expect(status).toContainText('its chipped green tag');
    await deactivate.press('Enter');
    await expect(status).toHaveText('Hearing plugin inactive.');
    await expect(status).toBeFocused();
    for (const control of [record, keyLog, visitorSheet, evidence, challenge, reset, deactivate]) {
        await expect(control).toBeDisabled();
    }
    await expect(page.locator('#observations li')).toHaveText(/chipped green tag/u);
    expect(errors).toEqual([]);
});
