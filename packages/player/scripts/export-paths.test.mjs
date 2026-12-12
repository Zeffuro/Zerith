import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { unzipSync } from 'fflate';

import { assertExportPaths, projectExportFiles } from './export-paths.mjs';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const repository = path.resolve(scripts, '../../..');
const viteConfig = path.resolve(scripts, '../vite.config.ts');

function fixture(t) {
    const root = fs.realpathSync(os.tmpdir());
    const directory = fs.mkdtempSync(path.join(root, 'zerith-export-paths-'));
    const identity = fs.lstatSync(directory, { bigint: true });
    t.after(() => {
        const current = fs.lstatSync(directory, { bigint: true });
        assert.equal(path.dirname(directory), root);
        assert.ok(current.isDirectory() && !current.isSymbolicLink());
        assert.equal(current.dev, identity.dev);
        assert.equal(current.ino, identity.ino);
        assert.equal(fs.realpathSync(directory), directory);
        fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    const game = path.join(directory, 'game');
    fs.mkdirSync(game);
    const manifest = '{"title":"Destination fixture","scenes":{}}';
    fs.writeFileSync(path.join(game, 'game.json'), manifest);
    fs.writeFileSync(path.join(game, 'sentinel.bin'), Buffer.from([0, 1, 2, 255]));
    return { directory, game, manifest };
}

function assertPreserved({ game, manifest }) {
    assert.equal(fs.readFileSync(path.join(game, 'game.json'), 'utf8'), manifest);
    assert.deepEqual(fs.readFileSync(path.join(game, 'sentinel.bin')), Buffer.from([0, 1, 2, 255]));
    assert.deepEqual(fs.readdirSync(game).sort(), ['game.json', 'sentinel.bin']);
}

function cli(script, args, options = {}) {
    return spawnSync(process.execPath, [path.join(scripts, script), ...args], {
        cwd: repository, encoding: 'utf8', windowsHide: true, timeout: 60_000,
        ...options, env: { ...process.env, INIT_CWD: options.cwd ?? repository, ...options.env },
    });
}

test('asset move staging is private and pending recovery blocks the inventory', t => {
    const { game } = fixture(t);
    const staging = path.join(game, '.zerith-asset-refactor');
    fs.mkdirSync(path.join(staging, 'staging'), { recursive: true });
    fs.writeFileSync(path.join(staging, 'staging', 'journal.json'), '{}');
    assert.deepEqual([...projectExportFiles(game)].map(file => file.relative).sort(), ['game.json', 'sentinel.bin']);
    fs.mkdirSync(path.join(staging, 'active'));
    assert.throws(() => [...projectExportFiles(game)], /Recover the interrupted asset move/u);
});

test('canonical checks reject equal, ancestor, descendant and junction destinations before writing', t => {
    const project = fixture(t);
    const { directory, game } = project;
    const alias = path.join(directory, 'game-alias');
    fs.symlinkSync(game, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const ancestorAlias = path.join(directory, 'ancestor-alias');
    fs.symlinkSync(directory, ancestorAlias, process.platform === 'win32' ? 'junction' : 'dir');
    for (const output of [game, directory, path.join(game, 'new/nested'), alias, path.join(alias, 'new/nested'), ancestorAlias]) {
        assert.throws(() => assertExportPaths(game, output), /outside the project/);
        assertPreserved(project);
    }
    assert.throws(() => assertExportPaths(alias, path.join(game, 'new')), /outside the project/);
    assert.doesNotThrow(() => assertExportPaths(game, path.join(directory, 'game-sibling/new')));
    assert.doesNotThrow(() => assertExportPaths(game, path.join(ancestorAlias, 'safe-export')));
});

test('CLI rejects source overlap before Vite can empty or copy directories', t => {
    const project = fixture(t);
    const { directory, game } = project;
    const alias = path.join(directory, 'alias');
    fs.symlinkSync(game, alias, process.platform === 'win32' ? 'junction' : 'dir');
    for (const output of [game, directory, path.join(game, 'export/deeper'), path.join(alias, 'export')]) {
        const result = cli('build-game.mjs', ['--game', game, '--outDir', output]);
        assert.equal(result.error, undefined);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /outside the project/);
        assertPreserved(project);
    }
    const parity = cli('export-parity-smoke.mjs', ['--game', game, '--outDir', game]);
    assert.notEqual(parity.status, 0);
    assert.match(parity.stderr, /outside the project/);
    const desktop = cli('build-desktop-game.mjs', ['--game', game, '--outDir', path.join(game, 'desktop')]);
    assert.notEqual(desktop.status, 0);
    assert.match(desktop.stderr, /outside the project/);
    assertPreserved(project);
});

test('direct Vite builds reject overlapping configured output before clearing the project', t => {
    const project = fixture(t);
    const result = spawnSync(process.execPath, [path.join(repository, 'node_modules/vite/bin/vite.js'), 'build', '--config', viteConfig], {
        cwd: repository, encoding: 'utf8', windowsHide: true, timeout: 30_000,
        env: { ...process.env, ZERITH_GAME_DIR: project.game, ZERITH_OUT_DIR: project.game },
    });
    assert.equal(result.error, undefined);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /outside the project/);
    assertPreserved(project);
});

test('ZIP paths cannot overwrite project data or player output and fail before the build', t => {
    const project = fixture(t);
    const { directory, game } = project;
    const output = path.join(directory, 'output');
    for (const archive of [path.join(game, 'game.json'), path.join(output, 'index.html'), output, directory]) {
        const result = cli('build-game.mjs', ['--game', game, '--outDir', output, '--zip', '--zipFile', archive]);
        assert.equal(result.error, undefined);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /ZIP must be outside/);
        assert.equal(fs.existsSync(output), false);
        assertPreserved(project);
    }
});

test('a relative sibling output exports a playable shell and separate ZIP without changing source', t => {
    const project = fixture(t);
    const { directory } = project;
    const result = cli('build-game.mjs', ['--game=game', '--outDir=output', '--base=./', '--zip', '--zipFile=release.zip'], { cwd: directory });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const html = fs.readFileSync(path.join(directory, 'output/index.html'), 'utf8');
    assert.match(html, /["']\.\/assets\/.+\.js["']/);
    const archive = unzipSync(fs.readFileSync(path.join(directory, 'release.zip')));
    assert.ok(archive['index.html']);
    assert.ok(archive['zerith.content.json']);
    assert.deepEqual(Buffer.from(archive['sentinel.bin']), Buffer.from([0, 1, 2, 255]));
    assertPreserved(project);
});
