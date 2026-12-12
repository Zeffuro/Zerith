import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, setup, test } from './authoringHelpers.mjs';

test('previews the saved Writer asset token without renaming the asset', async ({ page }) => {
    await setup(page);
    const files = await readFixture('the-last-table');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await dock(page, 'explorer');
    const exactButton = (target, name) => target.getByRole('button', { exact: true, name });
    const explorer = page.getByRole('tabpanel', { name: 'Explorer' });
    await exactButton(explorer, 'assets').click();
    await exactButton(explorer, 'bg').click();
    const asset = exactButton(explorer, 'cafe-evening.webp');
    await asset.press('Shift+F10');
    await exactButton(page, 'Preview Asset Move or Rename...').click();
    const dialog = page.getByRole('dialog', { name: 'Preview Asset Move or Rename' });
    await expect(dialog.getByLabel('Destination asset path')).toBeFocused();
    await dialog.getByLabel('Destination asset path').fill('/assets/bg/cafe-day.webp');
    await exactButton(dialog, 'Preview changes').click();
    await expect(dialog.getByRole('status')).toHaveText('1 reference in 1 file.');
    await dialog.getByText('scenes/closing.zerith (1)', { exact: true }).click();
    await expect(dialog.locator('code')).toHaveText('"/assets/bg/cafe-evening.webp" → "/assets/bg/cafe-day.webp"');
    await exactButton(dialog, 'Close').click();
    await expect(asset).toBeFocused();
    const saved = await page.evaluate(async root => {
        const { fsReadDirectory, fsReadTextFile } = await import('/src/services/fs/index.ts');
        return {
            files: (await fsReadDirectory(`${root}/assets/bg`)).map(entry => entry.name),
            scene: await fsReadTextFile(`${root}/scenes/closing.zerith`),
        };
    }, root);
    expect(saved.files).toContain('cafe-evening.webp');
    expect(saved.files).not.toContain('cafe-day.webp');
    expect(saved.scene).toBe(Buffer.from(files['scenes/closing.zerith'], 'base64').toString('utf8'));
});
