import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { compileGameContent, writeCompiledContentManifest } from './content-compiler.mjs';
import { copyProjectPublicFiles } from './export-paths.mjs';

function fixture(t) {
    const root = fs.realpathSync(os.tmpdir());
    const directory = fs.mkdtempSync(path.join(root, 'zerith-source-compiler-'));
    const identity = fs.lstatSync(directory, { bigint: true });
    t.after(() => {
        const current = fs.lstatSync(directory, { bigint: true });
        assert.equal(path.dirname(directory), root);
        assert.ok(current.isDirectory() && !current.isSymbolicLink());
        assert.equal(current.dev, identity.dev);
        assert.equal(current.ino, identity.ino);
        assert.equal(fs.realpathSync(directory), directory);
        fs.rmSync(directory, { force: true, recursive: true });
    });
    fs.mkdirSync(path.join(directory, 'scenes'));
    fs.mkdirSync(path.join(directory, 'assets'));
    const manifest = {
        macros: 'macros.json', scenes: { ending: 'scenes/ending.json', legacy: 'scenes/legacy.json', opening: 'scenes/opening.zerith' },
        schemaVersion: 2, startScene: 'opening', title: 'Mixed source fixture',
    };
    const writer = '# Direction\r\nscene opening\r\nnamespace scene.opening\r\ncall entrance\r\naria: "Hello 🐈" [lineId="opening.hello"]\r\njump ending\r\n';
    fs.writeFileSync(path.join(directory, 'game.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(directory, 'scenes/opening.zerith'), writer);
    fs.writeFileSync(path.join(directory, 'scenes/ending.json'), JSON.stringify({ commands: [], custom: 'keep', localeNamespace: 'scene.ending', schemaVersion: 2 }));
    fs.writeFileSync(path.join(directory, 'scenes/legacy.json'), JSON.stringify([{ speaker: 7, text: 'Legacy JSON remains lenient', type: 'dialogue' }]));
    fs.writeFileSync(path.join(directory, 'macros.json'), JSON.stringify({ entrance: [{ assetUrl: 'assets/bg.webp', type: 'background' }, { assetUrl: 'assets/chime.ogg', type: 'sfx' }] }));
    fs.writeFileSync(path.join(directory, 'assets/bg.webp'), new Uint8Array([1, 2]));
    fs.writeFileSync(path.join(directory, 'assets/chime.ogg'), new Uint8Array([3, 4]));
    return { directory, manifest, writer };
}

test('mixed writer/JSON projects keep original cache paths and derive macro assets and scene metadata', t => {
    const { directory, manifest, writer } = fixture(t);
    const compiled = compileGameContent(directory);
    assert.equal(compiled.scenes.opening.commandCount, 3);
    assert.equal(compiled.scenes.opening.localeNamespace, 'scene.opening');
    assert.equal(compiled.scenes.opening.schemaVersion, 2);
    assert.deepEqual(compiled.scenes.opening.nextScenes, ['ending']);
    assert.equal(Object.hasOwn(compiled.scenes.legacy, 'schemaVersion'), false);
    assert.deepEqual(compiled.assets.all.audio, ['assets/chime.ogg']);
    assert.deepEqual(compiled.assets.all.textures, ['assets/bg.webp']);
    assert.deepEqual(compiled.cache.entries['scenes/opening.zerith'], {
        hash: createHash('sha256').update(writer).digest('hex'), kind: 'content', size: Buffer.byteLength(writer),
    });
    assert.equal(fs.readFileSync(path.join(directory, 'game.json'), 'utf8'), JSON.stringify(manifest));
    assert.equal(fs.readFileSync(path.join(directory, 'scenes/opening.zerith'), 'utf8'), writer);
    assert.deepEqual(fs.readdirSync(path.join(directory, 'scenes')), ['ending.json', 'legacy.json', 'opening.zerith']);
});

test('writer lowering yields the same metadata as equivalent existing JSON commands', t => {
    const { directory, manifest } = fixture(t);
    const writerCompiled = compileGameContent(directory, { cachePolicy: 'none' });
    manifest.scenes.opening = {
        commands: [
            { name: 'entrance', type: 'call' },
            { lineId: 'opening.hello', speaker: 'aria', text: 'Hello 🐈', type: 'dialogue' },
            { to: 'ending', type: 'jump' },
        ], id: 'opening', localeNamespace: 'scene.opening', schemaVersion: 2,
    };
    fs.writeFileSync(path.join(directory, 'game.json'), JSON.stringify(manifest));
    assert.deepEqual(compileGameContent(directory, { cachePolicy: 'none' }), writerCompiled);
});

test('invalid writer source reports path/line/column and creates no compiled output', t => {
    const { directory } = fixture(t);
    const source = 'scene opening\r\nunsupported text';
    const output = path.join(directory, 'compiled');
    fs.writeFileSync(path.join(directory, 'scenes/opening.zerith'), source);
    assert.throws(() => writeCompiledContentManifest(directory, output), /scenes\/opening\.zerith:2:1:/);
    assert.equal(fs.existsSync(output), false);
    assert.equal(fs.readFileSync(path.join(directory, 'scenes/opening.zerith'), 'utf8'), source);
});

test('compiled voices and hashes use copied sources and exclude generated output files', t => {
    const { directory, manifest, writer } = fixture(t);
    const { directory: output } = fixture(t);
    const voiceMatching = { directory: 'assets/voices', extension: 'wav' };
    const files = {
        bundled: 'assets/voices/scene.opening/bundled.wav',
        late: 'assets/voices/scene.opening/late.wav',
        present: 'assets/voices/scene.opening/opening.hello.wav',
    };
    const copiedSource = `${writer}: "Late" [lineId="late"]\n: "Bundle" [lineId="bundled"]\n`;
    fs.writeFileSync(path.join(directory, 'game.json'), JSON.stringify({ ...manifest, voiceMatching }));
    fs.writeFileSync(path.join(directory, 'scenes/opening.zerith'), copiedSource);
    fs.mkdirSync(path.join(directory, 'assets/voices/scene.opening'), { recursive: true });
    fs.writeFileSync(path.join(directory, files.present), 'copied clip');
    const projectFiles = copyProjectPublicFiles(directory, output);

    fs.writeFileSync(path.join(directory, 'scenes/opening.zerith'), 'scene changed\n: "Different" [lineId="changed"]');
    fs.writeFileSync(path.join(directory, files.present), 'changed clip');
    fs.writeFileSync(path.join(directory, files.late), 'new source clip');
    fs.writeFileSync(path.join(output, files.bundled), 'generated bundle');

    const { compiled } = writeCompiledContentManifest(output, output, { projectFiles });
    assert.deepEqual(compiled.voiceMatching, { ...voiceMatching, paths: [files.present] });
    assert.equal(compiled.cache.entries['scenes/opening.zerith'].hash, createHash('sha256').update(copiedSource).digest('hex'));
    assert.equal(compiled.cache.entries[files.present].hash, createHash('sha256').update('copied clip').digest('hex'));
    assert.equal(compiled.cache.entries[files.late], undefined);
    assert.equal(compiled.cache.entries[files.bundled], undefined);
});
