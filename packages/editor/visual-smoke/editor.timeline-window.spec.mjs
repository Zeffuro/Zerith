import { expect } from '@playwright/test';

import { dock, mountFixture, openFixture, readFixture, replaceJson, setup, test } from './authoringHelpers.mjs';

const timeline = page => page.getByRole('region', { name: 'Command Timeline', exact: true });
const row = (page, path) => timeline(page).locator(`[data-node-path="${path}"]`);

async function openScene(page, files, scene, forceView) {
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    await page.evaluate(async ({ forceView, path }) => {
        const { openProjectEntry } = await import('/src/services/openProjectEntry/index.ts');
        await openProjectEntry(path, path.split('/').at(-1), { forceView });
    }, { forceView, path: `${root}/${scene}` });
    await dock(page, 'editor');
}

test('large Writer Timeline bounds mounted rows across visits and reveals a selected far command', async ({ page }, testInfo) => {
    await setup(page);
    const files = await readFixture('the-last-table');
    const scene = 'scenes/closing.zerith';
    const source = Buffer.from(files[scene], 'base64').toString('utf8');
    const assignments = Array.from({ length: 1871 }, (_, index) => `set timeline_state_${index} = ${index}`);
    files[scene] = Buffer.from(source.replace('lyn: "Ready?"', `${assignments.join('\n')}\nlyn: "Ready?"`)).toString('base64');
    await openScene(page, files, scene, 'json');

    const sourceButton = page.getByRole('button', { exact: true, name: 'Source' });
    const timelineButton = page.getByRole('button', { exact: true, name: 'Timeline' });
    for (let visit = 0; visit < 3; visit++) {
        await sourceButton.click();
        await expect(page.locator('.monaco-editor')).toBeVisible();
        await timelineButton.click();
        await expect(timeline(page)).toHaveAttribute('data-command-count', '1900');
        await expect(row(page, '0')).toBeAttached();
        expect(await timeline(page).locator('[data-node-path]').count()).toBeLessThan(100);
    }

    const commandList = timeline(page).getByRole('region', { name: 'Timeline commands' });
    await commandList.evaluate(element => { element.scrollTop = element.scrollHeight / 2; });
    const visibleRow = row(page, '951');
    await expect(visibleRow).toBeAttached();
    await visibleRow.evaluate(element => {
        const scroll = element.closest('[aria-label="Timeline commands"]');
        scroll.scrollTop += element.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8;
    });
    await expect(visibleRow).toBeInViewport({ ratio: 1 });
    const scrollTop = await commandList.evaluate(element => element.scrollTop);
    await visibleRow.click({ position: { x: 8, y: 8 } });
    await expect(visibleRow.getByRole('button', { name: /set/u })).toHaveAttribute('aria-pressed', 'true');
    expect(await commandList.evaluate(element => element.scrollTop)).toBe(scrollTop);

    const lastAssignment = row(page, '1876');
    await expect(lastAssignment).toHaveCount(0);
    if (testInfo.project.name === 'chromium-desktop') {
        const minimap = timeline(page).getByTitle('Timeline minimap', { exact: true });
        const bounds = await minimap.boundingBox();
        await minimap.click({ position: { x: bounds.width / 2, y: bounds.height - 3 } });
        await expect(timeline(page).getByRole('button', { name: /Outside, John held the door/u })).toBeInViewport();
    }

    const search = timeline(page).getByPlaceholder('Search timeline...');
    await search.fill('timeline_state_1870');
    await expect(lastAssignment.getByRole('button', { name: /set.*timeline_state_1870/u })).toHaveAttribute('aria-pressed', 'true');
    await expect(lastAssignment).toHaveAttribute('draggable', 'false');
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await expect(lastAssignment).toBeInViewport();
    await expect(timeline(page)).toHaveAttribute('data-command-count', '1900');
    const revealGap = await lastAssignment.evaluate(element => {
        const scroll = element.closest('[aria-label="Timeline commands"]');
        return scroll.getBoundingClientRect().top + scroll.clientHeight - element.getBoundingClientRect().bottom;
    });
    expect(Math.abs(revealGap)).toBeLessThanOrEqual(1);

    const lastAssignmentButton = lastAssignment.getByRole('button', { name: /set.*timeline_state_1870/u });
    await lastAssignment.click({ button: 'right', position: { x: 8, y: 2 } });
    const copy = page.getByRole('group', { name: 'Command actions' }).getByRole('button', { name: 'Copy', exact: true });
    await expect(copy).toBeFocused();
    await commandList.evaluate(element => { element.scrollTop = 0; });
    await expect(row(page, '0')).toBeInViewport();
    await expect(lastAssignment).not.toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(lastAssignmentButton).toBeFocused();
});

test('large nested Timeline preserves indexed paths, branch collapse and keyboard navigation', async ({ page }) => {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    const commands = Array.from({ length: 180 }, (_, index) => ({ speaker: 'aria', text: `Nested command ${index}`, type: 'dialogue' }));
    commands[100] = { key: 'branch', onTrue: [{ speaker: 'aria', text: 'Distant branch child', type: 'dialogue' }], op: 'eq', type: 'if', value: true };
    replaceJson(files, 'scenes/intro.json', scene => ({
        ...scene,
        commands: [
            { options: [{ commands, label: 'Route' }], type: 'choice' },
            { key: 'remaining', type: 'set', value: 1 },
        ],
    }));
    await openScene(page, files, 'scenes/intro.json', 'timeline');

    const commandList = timeline(page).getByRole('region', { name: 'Timeline commands' });
    const collapse = timeline(page).getByRole('button', { name: /^Collapse branches/u });
    await collapse.click();
    await expect(timeline(page)).toHaveAttribute('data-command-count', '2');
    const expand = timeline(page).getByRole('button', { name: /^Expand branches/u });
    await expect(expand).toBeFocused();
    await expand.click();
    await expect(timeline(page)).toHaveAttribute('data-command-count', '183');
    await expect(commandList).toBeVisible();

    const first = row(page, '0.options.0.commands.0').getByRole('button', { name: /Nested command 0/u });
    await first.click();
    for (let index = 1; index <= 30; index++) {
        await page.keyboard.press('Tab');
        await expect(row(page, `0.options.0.commands.${index}`).getByRole('button', { name: /Nested command/u })).toBeFocused();
    }

    await commandList.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(row(page, '0.options.0.commands.179')).toBeAttached();
    await page.keyboard.press('Tab');
    await expect(row(page, '0.options.0.commands.31').getByRole('button', { name: /Nested command 31/u })).toBeFocused();

    await commandList.evaluate(element => { element.scrollTop = element.scrollHeight * 0.55; });
    const distantBranch = row(page, '0.options.0.commands.100');
    await distantBranch.getByRole('button', { name: /^Collapse branches/u }).click();
    await expect(distantBranch.getByRole('button', { name: /^Expand branches/u })).toBeInViewport();
    await expect(timeline(page)).toHaveAttribute('data-command-count', '182');

    const search = timeline(page).getByPlaceholder('Search timeline...');
    await search.fill('Nested command');
    await search.press('Shift+Enter');
    const last = row(page, '0.options.0.commands.179').getByRole('button', { name: /Nested command 179/u });
    await expect(last).toHaveAttribute('aria-pressed', 'true');
    await expect(last).toBeInViewport();
    await search.press('Escape');

    await last.focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('group', { name: 'Command actions' }).getByRole('button', { name: 'Copy', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(last).toBeFocused();

    const destination = row(page, '0.options.0.commands.178');
    const sourceRow = row(page, '0.options.0.commands.179');
    await expect(destination).toBeInViewport();
    await sourceRow.dragTo(destination, { sourcePosition: { x: 8, y: 8 }, targetPosition: { x: 8, y: 2 } });
    await expect(destination.getByRole('button', { name: /Nested command 179/u })).toBeAttached();
});
