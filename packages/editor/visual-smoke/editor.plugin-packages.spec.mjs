import { expect, test as baseTest } from '@playwright/test';
import { readFile } from 'node:fs/promises';

import { persistentContextFixture } from './testProfiles.mjs';

const test = baseTest.extend({
    context: [persistentContextFixture('plugin-package-'), { timeout: 45_000 }],
});

test.beforeEach(async ({ page }) => {
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ body: '', contentType: 'text/css' }));
    await page.goto('/');
});

async function installSample(page, includeSourceRecord) {
    return page.evaluate(async includeSourceRecord => {
        const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
        const { createEditorPluginInstallPlan, createEditorPluginSourceRecord, inspectEditorPluginManifestText, serializeEditorPluginSourceRecord } = await import('/src/plugins/pluginManifestInspection.ts');
        const { installEditorPluginSourceRecord } = await import('/src/plugins/pluginSourceInstaller.ts');
        const handle = await (await navigator.storage.getDirectory()).getDirectoryHandle(`plugins-${crypto.randomUUID()}`, { create: true });
        const root = fs.mountDirectory(handle);
        const source = `${root}/source`;
        const installed = `${root}/installed`;
        await fs.mkdir(`${source}/dist`, true);
        await fs.mkdir(installed, true);
        const manifest = { capabilities: ['commands'], entry: 'dist/index.js', id: 'sample.tools', name: 'Sample Tools', pluginApiVersion: 1, version: '1.0.0' };
        const code = `globalThis.samplePluginEvaluations = (globalThis.samplePluginEvaluations ?? 0) + 1;
            export default {
                manifest: ${JSON.stringify(manifest)},
                commands: [{ type: 'sample.marker', label: 'Sample Marker' }],
                activate() { globalThis.samplePluginActivations = (globalThis.samplePluginActivations ?? 0) + 1; return () => { globalThis.samplePluginCleanups = (globalThis.samplePluginCleanups ?? 0) + 1; }; },
                deactivate() { globalThis.samplePluginDeactivations = (globalThis.samplePluginDeactivations ?? 0) + 1; }
            };`;
        const manifestPath = `${source}/plugin.json`;
        await fs.writeTextFile(manifestPath, JSON.stringify(manifest));
        await fs.writeTextFile(`${source}/dist/index.js`, code);
        const inspection = inspectEditorPluginManifestText(JSON.stringify(manifest), manifestPath);
        const record = createEditorPluginSourceRecord(createEditorPluginInstallPlan(inspection)).record;
        const sourceRecordPath = `${source}/zerith.editorPluginSource.json`;
        const sourceText = serializeEditorPluginSourceRecord(record);
        if (includeSourceRecord) await fs.writeTextFile(sourceRecordPath, sourceText);
        const result = await installEditorPluginSourceRecord(record, { installRoot: installed });
        return {
            installed, result, code, source,
            evaluationCount: globalThis.samplePluginEvaluations ?? 0,
            retainedSource: await fs.readTextFile(`${source}/dist/index.js`) === code
                && (!includeSourceRecord || await fs.readTextFile(sourceRecordPath) === sourceText),
        };
    }, includeSourceRecord);
}

test('installs a package containing its source record without invalidating its hashes', async ({ page }) => {
    const sample = await installSample(page, true);
    expect(sample.evaluationCount).toBe(0);
    expect(sample.retainedSource).toBe(true);
    const verification = await page.evaluate(async recordPath => {
        const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
        const { inspectEditorPluginSourceRecordText } = await import('/src/plugins/pluginManifestInspection.ts');
        const { verifyEditorPluginPackageIntegrity } = await import('/src/plugins/pluginPackageIntegrity.ts');
        const inspection = inspectEditorPluginSourceRecordText(await fs.readTextFile(recordPath), recordPath);
        if (inspection.status !== 'ready') throw Error(inspection.reason);
        return verifyEditorPluginPackageIntegrity(inspection.record);
    }, sample.result.recordPath);
    expect(verification).toEqual({ checkedFiles: 2, status: 'verified' });
});

test('explicitly loads and deactivates an installed bundled module and blocks tampering', async ({ page }) => {
    const sample = await installSample(page, false);
    expect(sample.evaluationCount).toBe(0);
    expect(sample.retainedSource).toBe(true);
    const loaded = await page.evaluate(async installed => {
        const { loadInstalledEditorPluginPackages } = await import('/src/plugins/pluginPackageLoader.ts');
        const { getPlugin, registerEditorPlugin } = await import('/src/plugins/commandPlugins.tsx');
        const loaded = await loadInstalledEditorPluginPackages(installed, registerEditorPlugin);
        if (loaded.rejected.length) return { rejected: loaded.rejected };
        return { registered: loaded.registered.map(plugin => plugin.manifest.id), label: getPlugin('sample.marker').label };
    }, sample.installed);
    expect(loaded).toEqual({ registered: ['sample.tools'], label: 'Sample Marker' });
    await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openSettingsModal());
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Plugins', exact: true }).click();
    const plugin = settings.locator('article').filter({ hasText: 'Sample Tools' });
    await expect(plugin).toContainText('Active');
    await settings.getByRole('button', { name: 'Deactivate plugin Sample Tools' }).click();
    await expect(plugin).toContainText('Inactive');
    const result = await page.evaluate(async ({ installed, result, code }) => {
        const { loadInstalledEditorPluginPackages } = await import('/src/plugins/pluginPackageLoader.ts');
        const { getRegisteredEditorPlugins, registerEditorPlugin } = await import('/src/plugins/commandPlugins.tsx');
        const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
        await fs.writeTextFile(`${result.targetPath}/dist/index.js`, `${code}\nglobalThis.tamperedPluginRan = true;`);
        const tampered = await loadInstalledEditorPluginPackages(installed, registerEditorPlugin);
        return {
            active: getRegisteredEditorPlugins().find(plugin => plugin.manifest.id === 'sample.tools').active,
            evaluations: globalThis.samplePluginEvaluations, activations: globalThis.samplePluginActivations,
            cleanups: globalThis.samplePluginCleanups, deactivations: globalThis.samplePluginDeactivations,
            tamperedRegistrations: tampered.registered.length, tamperedRejections: tampered.rejected.length,
            tamperedRan: globalThis.tamperedPluginRan ?? false,
        };
    }, sample);
    expect(result).toEqual({
        active: false,
        evaluations: 1, activations: 1, cleanups: 1, deactivations: 1,
        tamperedRegistrations: 0, tamperedRejections: 1, tamperedRan: false,
    });
});

test('releases module URLs after syntax and package-relative import failures', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const { loadEditorPluginModule } = await import('/src/plugins/pluginModuleLoader.ts');
        const create = URL.createObjectURL;
        const revoke = URL.revokeObjectURL;
        const created = [], revoked = [], failures = [];
        URL.createObjectURL = blob => { const url = create(blob); created.push(url); return url; };
        URL.revokeObjectURL = url => { revoked.push(url); revoke(url); };
        try {
            for (const code of ['export default {', "import './helper.js'; globalThis.relativePluginRan = true;"]) {
                try { await loadEditorPluginModule('/sample/index.js', new TextEncoder().encode(code)); }
                catch (error) { failures.push(error.message); }
            }
            await loadEditorPluginModule('/sample/valid.js', new TextEncoder().encode('export default {};'));
            return { failures, created, revoked, relativeRan: globalThis.relativePluginRan ?? false };
        } finally { URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
    });
    expect(result.failures).toHaveLength(2);
    for (const failure of result.failures) expect(failure).toContain("Could not load plugin entry '/sample/index.js'");
    expect(result.created).toHaveLength(3);
    expect(result.revoked).toEqual(result.created);
    expect(result.relativeRan).toBe(false);
});

const shippedPackages = [
    { folder: 'editor-command', id: 'example.editor-marker', name: 'Editor Marker Starter', commands: [
        { label: 'Set Story Marker', summary: 'Arrival', data: { type: 'example.set-marker', value: 'Arrival' } },
    ] },
    { folder: 'hearing/editor', id: 'example.hearing-editor', name: 'Hall Key Hearing', commands: [
        { label: 'Observe Evidence', summary: 'key-log', data: { type: 'example.hearing.observe', evidenceId: 'key-log' } },
        { label: 'Record Statement', summary: 'key-return', data: { type: 'example.hearing.record-statement', statementId: 'key-return' } },
        { label: 'Check Challenge', summary: 'key-log against key-return', data: { type: 'example.hearing.check-challenge', evidenceId: 'key-log', statementId: 'key-return' } },
    ] },
];

for (const { folder, id, name, commands } of shippedPackages) test(`${name} installs, saves its commands, and deactivates`, async ({ page }) => {
    const starter = new URL(`../../../examples/plugins/${folder}/`, import.meta.url);
    const files = Object.fromEntries(await Promise.all(['plugin.json', 'index.mjs'].map(async name => [name, await readFile(new URL(name, starter), 'utf8')])));
    const root = await page.evaluate(async files => {
        const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
        const handle = await (await navigator.storage.getDirectory()).getDirectoryHandle(`sdk-${crypto.randomUUID()}`, { create: true });
        const root = fs.mountDirectory(handle);
        const source = `${root}/source`;
        await fs.mkdir(source, true);
        const installed = await handle.getDirectoryHandle('installed', { create: true });
        for (const [name, text] of Object.entries(files)) await fs.writeTextFile(`${source}/${name}`, text);
        globalThis.showDirectoryPicker = async () => installed;
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
            async writeText(text) { globalThis.sdkSourceRecordText = text; },
        } });
        return root;
    }, files);
    const openPlugins = async () => {
        await page.evaluate(async () => (await import('/src/store/useEditorStore.ts')).useEditorStore.getState().openSettingsModal());
        const settings = page.getByRole('dialog', { name: 'Settings' });
        await settings.getByRole('button', { name: 'Plugins', exact: true }).click();
        return settings;
    };
    const settings = await openPlugins();
    async function inspectFile(path) {
        await page.evaluate(async path => {
            const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
            const pick = fs.pickBinaryFiles;
            fs.pickBinaryFiles = async () => {
                fs.pickBinaryFiles = pick;
                return [{ path, name: path.split('/').at(-1), bytes: await fs.readBinaryFile(path) }];
            };
        }, path);
        await settings.getByRole('button', { name: 'Inspect Manifest...', exact: true }).click();
    }
    await inspectFile(`${root}/source/plugin.json`);
    await expect(settings.getByText('Ready to Install', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Copy Source Record', exact: true }).click();
    await expect(settings.getByText('Source record copied.', { exact: true })).toBeVisible();
    await page.evaluate(async root => {
        const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
        await fs.writeTextFile(`${root}/starter-source.json`, globalThis.sdkSourceRecordText);
    }, root);
    await inspectFile(`${root}/starter-source.json`);
    await expect(settings.getByText('Source Record Ready', { exact: true })).toBeVisible();
    await settings.getByRole('button', { name: 'Copy Package...', exact: true }).click();
    await expect(settings.getByRole('status').filter({ hasText: 'Copied package to' })).toContainText('(2 files)');
    const prepared = await page.evaluate(async ({ root, id, types }) => {
        const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
        const { getAllPlugins, getRegisteredEditorPlugins } = await import('/src/plugins/commandPlugins.tsx');
        const record = JSON.parse(await fs.readTextFile(`${root}/installed/${id}/zerith.editorPluginSource.json`));
        return {
            entries: record.packageIntegrity.files.map(file => file.path),
            beforeLoad: getRegisteredEditorPlugins().some(plugin => plugin.manifest.id === id),
            hasCommand: getAllPlugins().some(command => types.includes(command.type)),
        };
    }, { root, id, types: commands.map(command => command.data.type) });
    expect(prepared).toEqual({ beforeLoad: false, entries: ['index.mjs', 'plugin.json'], hasCommand: false });
    const row = settings.locator('article').filter({ hasText: name });
    await settings.getByRole('button', { name: 'Load Folder...', exact: true }).click();
    await expect(row).toContainText('Active');
    await page.evaluate(() => globalThis.__ZERITH_EDITOR_VISUAL_SMOKE__.closeSettingsModal());
    await page.evaluate(() => globalThis.__ZERITH_EDITOR_VISUAL_SMOKE__.openProjectFixture({
        entryPath: 'scenes/intro.json', rootName: 'sdk-example-project',
        files: {
            'game.json': JSON.stringify({ schemaVersion: 2, title: 'Plugin example project', startScene: 'intro', scenes: { intro: '/scenes/intro.json' } }),
            'scenes/intro.json': JSON.stringify({ schemaVersion: 2, commands: [] }),
        },
    }));

    async function findCommand({ label, data }) {
        await page.getByRole('button', { name: '+ Add Command', exact: true }).click();
        await page.getByPlaceholder('Search commands...').fill(data.type);
        return page.getByRole('button', { name: `${label} (${data.type})` });
    }
    for (const command of commands) {
        await (await findCommand(command)).click();
        await expect(page.getByRole('button', { name: `${command.data.type}${command.summary}`, exact: true })).toBeVisible();
    }
    const authored = commands.map(command => command.data);
    const current = () => page.evaluate(() => globalThis.__ZERITH_EDITOR_VISUAL_SMOKE__.readEditingState().script);
    await expect.poll(current).toEqual(authored);
    await page.keyboard.press('Control+s');
    const saved = () => page.evaluate(async () => JSON.parse(await globalThis.__ZERITH_EDITOR_VISUAL_SMOKE__.readFixtureFile('scenes/intro.json')).commands);
    await expect.poll(saved).toEqual(authored);

    await openPlugins();
    await settings.getByRole('button', { name: `Deactivate plugin ${name}`, exact: true }).click();
    await expect(row).toContainText('Inactive');
    await page.evaluate(() => globalThis.__ZERITH_EDITOR_VISUAL_SMOKE__.closeSettingsModal());
    for (const command of commands) {
        await expect(await findCommand(command)).toHaveCount(0);
        await page.keyboard.press('Escape');
    }
    expect(await current()).toEqual(authored);
    expect(await saved()).toEqual(authored);
});
