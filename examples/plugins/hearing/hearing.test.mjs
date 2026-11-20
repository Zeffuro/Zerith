import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import plugin, { commandTypes, hearingStateKey, readHearingState } from './runtime/index.mjs';

function activateHandlers() {
    const state = new Map();
    const handlers = new Map();
    const engine = {
        getState: key => state.get(key),
        setState: (key, value) => state.set(key, structuredClone(value)),
    };
    plugin.activate({
        engine,
        registerHandler: handler => {
            assert.ok(!handlers.has(handler.type));
            handlers.set(handler.type, handler);
        },
    });
    return {
        run: command => handlers.get(command.type).execute(command),
        read: () => readHearingState(engine),
        reset: () => engine.setState(hearingStateKey, undefined),
        types: [...handlers.keys()],
    };
}

test('the single-file Editor entry matches the package manifest and each default runs', async () => {
    const manifest = JSON.parse(await readFile(new URL('./editor/plugin.json', import.meta.url), 'utf8'));
    const source = await readFile(new URL(manifest.entry, new URL('./editor/', import.meta.url)));
    const { default: editorPlugin } = await import(`data:text/javascript;base64,${source.toString('base64')}`);
    assert.deepEqual(editorPlugin.manifest, manifest);
    const { read, run, types } = activateHandlers();
    assert.deepEqual(editorPlugin.commands.map(command => command.type), types);
    const summaries = editorPlugin.commands.map(command => {
        const node = command.createDefault();
        assert.equal(node.type, command.type);
        run(node);
        return command.getSummary(node);
    });
    assert.deepEqual(summaries, ['key-log', 'key-return', 'key-log against key-return']);
    assert.equal(read().lastChallenge.outcome, 'supported');
});

test('a challenge needs recorded testimony and observed, relevant evidence', () => {
    const { read, reset, run } = activateHandlers();
    const record = { type: commandTypes.record, statementId: 'key-return' };
    const observe = evidenceId => run({ type: commandTypes.observe, evidenceId });
    const challenge = evidenceId => {
        run({ type: commandTypes.challenge, statementId: 'key-return', evidenceId });
        return read().lastChallenge;
    };
    assert.equal(challenge('visitor-sheet').outcome, 'statement-not-recorded');
    run(record);
    run(record);
    assert.equal(challenge('visitor-sheet').outcome, 'evidence-not-observed');
    observe('visitor-sheet');
    observe('visitor-sheet');
    assert.equal(challenge('visitor-sheet').outcome, 'unrelated');
    assert.equal(challenge('key-log').outcome, 'evidence-not-observed');
    observe('key-log');
    assert.deepEqual(challenge('key-log'), { evidenceId: 'key-log', statementId: 'key-return', outcome: 'supported' });
    assert.deepEqual(read().observed, ['visitor-sheet', 'key-log']);
    assert.deepEqual(read().recorded, ['key-return']);
    assert.deepEqual(activateHandlers().read(), { observed: [], recorded: [] });
    reset();
    assert.deepEqual(read(), { observed: [], recorded: [] });
});

test('unrecognized authored IDs cannot replace a valid hearing result', () => {
    const { read, run } = activateHandlers();
    run({ type: commandTypes.observe, evidenceId: 'key-log' });
    run({ type: commandTypes.record, statementId: 'key-return' });
    run({ type: commandTypes.challenge, evidenceId: 'key-log', statementId: 'key-return' });
    const before = structuredClone(read());
    assert.throws(() => run({ type: commandTypes.observe, evidenceId: null }), /evidence ID/u);
    assert.throws(() => run({ type: commandTypes.record, statementId: '__proto__' }), /statement ID/u);
    assert.throws(() => run({
        type: commandTypes.challenge, evidenceId: 'constructor', statementId: 'key-return',
    }), /evidence ID/u);
    assert.deepEqual(read(), before);
});
