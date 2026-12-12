import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));

test('release checksums include Editor bundles and signatures without packaging tools', async t => {
    const parent = await realpath(os.tmpdir());
    const directory = await mkdtemp(path.join(parent, 'zerith-checksums-'));
    t.after(async () => {
        assert.equal(path.dirname(directory), parent);
        assert.equal(await realpath(directory), directory);
        await rm(directory, { recursive: true });
    });
    const bundles = [
        'appimage/Zerith Editor_0.2.0_amd64.AppImage', 'deb/Zerith Editor_0.2.0_amd64.deb',
        'rpm/Zerith Editor-0.2.0-1.x86_64.rpm', 'macos/Zerith Editor.app.tar.gz',
        'msi/Zerith Editor_0.2.0_x64_en-US.msi', 'nsis/Zerith Editor_0.2.0_x64-setup.exe',
    ].flatMap(file => [file, file + '.sig']);
    bundles.push('dmg/Zerith Editor_0.2.0_aarch64.dmg');
    const tools = ['appimage/linuxdeploy-07333c6-x86_64.AppImage',
        'appimage/linuxdeploy-plugin-appimage-x86_64.AppImage', 'nsis/tools/Zerith Editor_helper.exe'];
    for (const name of [...bundles, ...tools]) {
        const file = path.join(directory, 'target/release/bundle', name);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, name);
    }
    const result = spawnSync(process.execPath, [
        path.join(root, 'scripts/create-editor-release-checksums.mjs'), '--bundleDir', 'target', '--out', 'sums.txt',
    ], { cwd: directory, encoding: 'utf8', windowsHide: true });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const sums = await readFile(path.join(directory, 'sums.txt'), 'utf8');
    assert.deepEqual(sums.trim().split('\n').sort(), bundles.map(name =>
        createHash('sha256').update(name).digest('hex') + '  ' + path.basename(name)).sort());
});

test('release gate rejects missing, false and nonboolean signed-version protection', async (t) => {
    const temporaryRoot = await realpath(os.tmpdir());
    const directory = await mkdtemp(path.join(temporaryRoot, 'zerith-updater-policy-'));
    t.after(async () => {
        assert.equal(path.dirname(directory), temporaryRoot);
        assert.equal(await realpath(directory), directory);
        await rm(directory, { recursive: true, force: true });
    });
    for (const relative of ['packages/editor/src', '.github/workflows']) {
        await mkdir(path.dirname(path.join(directory, relative)), { recursive: true });
        await cp(path.join(root, relative), path.join(directory, relative), { recursive: true });
    }
    for (const relative of [
        'packages/editor/package.json', 'packages/editor/src-tauri/tauri.conf.json',
        'packages/editor/src-tauri/Cargo.toml', 'packages/editor/src-tauri/src/lib.rs',
        'packages/editor/src-tauri/capabilities/default.json',
    ]) {
        await mkdir(path.dirname(path.join(directory, relative)), { recursive: true });
        await cp(path.join(root, relative), path.join(directory, relative));
    }
    const configPath = path.join(directory, 'packages/editor/src-tauri/tauri.conf.json');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    for (const value of [true, undefined, false, 'true']) {
        if (value === undefined) delete config.plugins.updater.requireSignedVersion;
        else config.plugins.updater.requireSignedVersion = value;
        await writeFile(configPath, JSON.stringify(config));
        const result = spawnSync(process.execPath, [path.join(root, 'scripts/report-editor-updater.mjs'), '--json'], {
            cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 30_000,
        });
        assert.ifError(result.error);
        assert.equal(result.stderr, '');
        const report = JSON.parse(result.stdout);
        const check = report.checks.find((entry) => entry.id === 'signedUpdateVersion');
        assert.equal(check?.status, value === true ? 'ready' : 'blocked');
        assert.equal(report.status, value === true ? 'ready' : 'blocked');
        assert.equal(result.status, value === true ? 0 : 1);
    }
});
