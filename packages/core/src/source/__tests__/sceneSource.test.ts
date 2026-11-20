import { describe, expect, it } from 'vitest';

import type { SceneSourceResult, SourcePath } from '../types';

import { parseSceneSource, patchSceneSourceFields } from '../index';

const writerOptions = { path: 'scenes/intro.zerith', sceneName: 'intro' };

function accepted(text: string, options = writerOptions): Extract<SceneSourceResult, { success: true }> {
    const result = parseSceneSource(text, options);
    expect(result.diagnostics.filter(diagnostic => diagnostic.severity === 'error')).toEqual([]);
    if (!result.success) throw new Error('Expected a valid source scene.');
    return result;
}

function token(result: SceneSourceResult, path: SourcePath): string | undefined {
    const mapping = result.document.mappings.find(entry => entry.kind !== 'command' && JSON.stringify(entry.path) === JSON.stringify(path));
    return mapping && result.document.sourceText.slice(mapping.span.start.offset, mapping.span.end.offset);
}

describe('writer source compiler', () => {
    it('lowers the mixed authoring acceptance example to existing commands', () => {
        const result = accepted([
            'scene intro',
            'namespace scene.intro',
            '# Keep this direction.',
            'label entrance',
            'aria: "You\'re early." [lineId="intro.hello"]',
            'choice [id="intro.visit"]:',
            '    - "Stay awhile" [id="stay", labelId="intro.stay"]:',
            '        set trust += 1',
            '        call quiet_beat',
            '        aria: "I\'m glad." [lineId="intro.glad"]',
            '    - "Leave" [id="leave", labelId="intro.leave"]:',
            '        jump goodbye',
            'if trust >= 1:',
            '    goto entrance',
            'else:',
            '    set trust = 0',
            'command {"type":"weather","preset":"rain","density":0.5}',
        ].join('\n'));

        expect(result.scene).toEqual({
            commands: [
                { name: 'entrance', type: 'label' },
                { lineId: 'intro.hello', speaker: 'aria', text: "You're early.", type: 'dialogue' },
                {
                    id: 'intro.visit',
                    options: [
                        {
                            commands: [
                                { key: 'trust', op: 'add', type: 'set', value: 1 },
                                { name: 'quiet_beat', type: 'call' },
                                { lineId: 'intro.glad', speaker: 'aria', text: "I'm glad.", type: 'dialogue' },
                            ],
                            id: 'stay', label: 'Stay awhile', labelId: 'intro.stay',
                        },
                        { commands: [{ to: 'goodbye', type: 'jump' }], id: 'leave', label: 'Leave', labelId: 'intro.leave' },
                    ],
                    type: 'choice',
                },
                {
                    key: 'trust', onFalse: [{ key: 'trust', op: 'set', type: 'set', value: 0 }],
                    onTrue: [{ label: 'entrance', type: 'goto' }], op: 'gte', type: 'if', value: 1,
                },
                { density: 0.5, preset: 'rain', type: 'weather' },
            ],
            id: 'intro', localeNamespace: 'scene.intro', schemaVersion: 2,
        });
        expect(result.diagnostics).toEqual([]);
    });

    it('maps nested commands, choice labels, escaped strings and UTF-16 CRLF positions', () => {
        const text = ['# 🐈 direction', 'choice:', '  - "A # choice" [labelId="a"]:', String.raw`    aria: "Hi 🐈 \"friend\"" [lineId="hello"]`, ''].join('\r\n');
        const result = accepted(text);
        const labelPath = [0, 'options', 0, 'label'];
        expect(token(result, labelPath)).toBe('"A # choice"');
        expect(result.document.mappings.find(entry => entry.kind === 'choice-label' && JSON.stringify(entry.path) === JSON.stringify(labelPath))?.span.start.line).toBe(3);
        const fieldPath = [0, 'options', 0, 'commands', 0, 'text'];
        const mapping = result.document.mappings.find(entry => JSON.stringify(entry.path) === JSON.stringify(fieldPath));
        expect(mapping?.span.start).toEqual({ column: 11, line: 4, offset: text.indexOf('"Hi') });
        expect(result.document.mappings.some(entry => entry.kind === 'command' && JSON.stringify(entry.path) === JSON.stringify(fieldPath.slice(0, -1)))).toBe(true);
        expect(result.document.sourceText).toBe(text);
        expect(result.document.nodes[0].kind).toBe('comment');
    });

    it('preserves raw custom commands, nested extension fields and multiline JSON', () => {
        const source = [
            'choice:',
            '  - "Continue" [labelId="continue"]:',
            '    command {',
            '      "type": "plugin.sparkle",',
            '      "payload": {"custom": [1, true, "# inside"]}',
            '    } # raw annotation',
            'command {"type":"dialogue","speaker":"a","text":"Hi","lineId":"raw","extension":{"x":1}}',
        ].join('\n');
        const result = accepted(source);
        expect(result.scene.commands[0].options).toEqual([{ commands: [{ payload: { custom: [1, true, '# inside'] }, type: 'plugin.sparkle' }], label: 'Continue', labelId: 'continue' }]);
        expect(result.scene.commands[1].extension).toEqual({ x: 1 });
        expect(result.document.sourceText).toBe(source);
        expect(token(result, [0, 'options', 0, 'commands', 0, 'payload', 'custom', 2])).toBe('"# inside"');
    });

    it.each([
        ['==', 'eq'], ['!=', 'neq'], ['>', 'gt'], ['>=', 'gte'], ['<', 'lt'], ['<=', 'lte'],
    ])('lowers comparison %s', (operator, op) => {
        const result = accepted(`if trust ${operator} 2:\n  call beat`);
        expect(result.scene.commands).toEqual([{ key: 'trust', onTrue: [{ name: 'beat', type: 'call' }], op, type: 'if', value: 2 }]);
    });

    it('supports scalar/object set values, subtraction and toggle without execution', () => {
        expect(accepted('set name = "A"\nset score -= 2\nset flag toggle\nset payload = {"safe":true}').scene.commands).toEqual([
            { key: 'name', op: 'set', type: 'set', value: 'A' },
            { key: 'score', op: 'sub', type: 'set', value: 2 },
            { key: 'flag', op: 'toggle', type: 'set' },
            { key: 'payload', op: 'set', type: 'set', value: { safe: true } },
        ]);
    });

    it('preserves assignment operators without optional surrounding spaces', () => {
        expect(accepted('set count+=1\nset count-=2\nif count>=1:\n  call beat').scene.commands).toEqual([
            { key: 'count', op: 'add', type: 'set', value: 1 },
            { key: 'count', op: 'sub', type: 'set', value: 2 },
            { key: 'count', onTrue: [{ name: 'beat', type: 'call' }], op: 'gte', type: 'if', value: 1 },
        ]);
    });

    it('supports quoted speaker names containing punctuation and spaces', () => {
        const result = accepted('"Dr: Aria": "Hello" [lineId="hello"]');
        expect(result.scene.commands).toEqual([{ lineId: 'hello', speaker: 'Dr: Aria', text: 'Hello', type: 'dialogue' }]);
        expect(token(result, [0, 'speaker'])).toBe('"Dr: Aria"');
    });

    it('maps identifier tokens independently from identical keyword text', () => {
        const result = accepted('label label\nset set = 1\nif if == 1:\n  call call');
        const offsets = [[0, 'name'], [1, 'key'], [2, 'key'], [2, 'onTrue', 0, 'name']].map(path => result.document.mappings.find(entry => JSON.stringify(entry.path) === JSON.stringify(path))?.span.start.column);
        expect(offsets).toEqual([7, 5, 4, 8]);
        const patched = patchSceneSourceFields(result.document, [{ expectedText: 'label', path: [0, 'name'], value: 'entrance' }]);
        expect(patched).toEqual({ sourceText: 'label entrance\nset set = 1\nif if == 1:\n  call call', success: true });
    });

    it('warns for missing IDs without inventing IDs or mutating text', () => {
        const text = 'aria: "Hello"\nchoice:\n  - "Yes":';
        const first = accepted(text);
        const second = accepted(text);
        expect(first.scene).toEqual(second.scene);
        expect(first.scene.commands[0]).not.toHaveProperty('lineId');
        expect(first.diagnostics.filter(diagnostic => diagnostic.code === 'missing-id')).toHaveLength(2);
        expect(first.document.sourceText).toBe(text);
    });

    it.each([
        ['aria: "A" [lineId="duplicate"]\naria: "B" [lineId="duplicate"]', 'duplicate'],
        ['aria: "A" [lineId="duplicate"]\nchoice:\n  - "B" [labelId="duplicate"]:', 'duplicate'],
        ['choice [id="duplicate"]:\n  - "A" [labelId="a"]:\nchoice [id="duplicate"]:\n  - "B" [labelId="b"]:', 'duplicate'],
        ['choice:\n  - "A" [id="duplicate", labelId="a"]:\n  - "B" [id="duplicate", labelId="b"]:', 'duplicate'],
    ])('rejects ambiguous stable IDs', (text, duplicate) => {
        const result = parseSceneSource(text, writerOptions);
        expect(result.success).toBe(false);
        expect(result.diagnostics.some(diagnostic => diagnostic.code === 'duplicate-id' && diagnostic.message.includes(duplicate) && diagnostic.severity === 'error')).toBe(true);
    });

    it.each([
        ['aria: "Missing end', 'invalid-syntax'],
        ['unsupported command', 'invalid-syntax'],
        ['choice:', 'invalid-syntax'],
        ['choice:\n  malformed', 'invalid-option'],
        ['aria: "Hi" [lineId="a", lineId="b"]', 'invalid-syntax'],
        ['aria: "Hi" [type="set"]', 'invalid-syntax'],
        ['if trust = 2:\n  call beat', 'invalid-syntax'],
        ['else:\n  call beat', 'unexpected-else'],
        ['if trust == 2:\n\tcall beat', 'indent-tabs'],
        ['command {"type":"sprite","id":"a","action":"invalid"}', 'invalid-command-field'],
        ['scene a\nscene b', 'duplicate-directive'],
        ['if trust == 2:\n  namespace scene.bad', 'nested-directive'],
    ])('reports actionable source errors', (text, code) => {
        const result = parseSceneSource(text, writerOptions);
        expect(result.success).toBe(false);
        expect(result).not.toHaveProperty('scene');
        expect(result.diagnostics).toContainEqual(expect.objectContaining({ code, severity: 'error' }));
        for (const diagnostic of result.diagnostics) {
            expect(diagnostic.span.start.offset).toBeGreaterThanOrEqual(0);
            expect(diagnostic.span.end.offset).toBeLessThanOrEqual(text.length);
        }
    });
});

describe('JSON scene coexistence', () => {
    it('accepts legacy JSON scenes and versioned envelopes alongside writer scenes', () => {
        const commands = [{ lineId: 'hello', speaker: 'aria', text: 'Hello', type: 'dialogue' }];
        const legacy = accepted(JSON.stringify(commands), { path: 'legacy.json', sceneName: 'legacy' });
        const current = accepted(JSON.stringify({ commands, custom: 'preserve', graph: { x: 1 }, localeNamespace: 'scene.intro', schemaVersion: 2 }), { path: 'intro.json', sceneName: 'intro' });
        const writer = accepted('aria: "Hello" [lineId="hello"]');
        expect(legacy.scene.commands).toEqual(writer.scene.commands);
        expect(legacy.scene).not.toHaveProperty('schemaVersion');
        expect(current.scene).toMatchObject({ custom: 'preserve', graph: { x: 1 }, localeNamespace: 'scene.intro', schemaVersion: 2 });
        expect(token(current, [0, 'text'])).toBe('"Hello"');
    });

    it('maps nested raw command paths and choice labels in JSON', () => {
        const source = '{"commands":[{"type":"choice","options":[{"label":"Go","labelId":"go","commands":[{"type":"plugin.go","custom":true}]}]}]}';
        const result = accepted(source, { path: 'intro.json', sceneName: 'intro' });
        expect(token(result, [0, 'options', 0, 'label'])).toBe('"Go"');
        const mapping = result.document.mappings.find(entry => entry.kind === 'command' && JSON.stringify(entry.path) === JSON.stringify([0, 'options', 0, 'commands', 0]));
        expect(mapping && source.slice(mapping.span.start.offset, mapping.span.end.offset)).toBe('{"type":"plugin.go","custom":true}');
    });

    it('requires explicit writer format for source without a writer path', () => {
        expect(parseSceneSource('aria: "Hello"').success).toBe(false);
        expect(parseSceneSource('aria: "Hello"', { format: 'zerith' }).success).toBe(true);
        expect(parseSceneSource('aria: "Hello"', { path: '/intro.ZERITH?v=1' }).success).toBe(true);
    });

    it('preserves absent JSON envelope versions for existing export metadata', () => {
        const result = accepted('{"commands":[],"id":"intro","custom":{"keep":true}}', { path: 'intro.json', sceneName: 'intro' });
        expect(result.scene).toEqual({ commands: [], custom: { keep: true }, id: 'intro' });
    });

    it.each(['{}', '[{"type":"dialogue","speaker":2,"text":"x"}]', '[{"type":"unknown"}, false]', '{"commands":', '[1,]'])('rejects invalid JSON or invalid command content', text => {
        const result = parseSceneSource(text);
        expect(result.success).toBe(false);
        expect(result.diagnostics.some(diagnostic => diagnostic.severity === 'error')).toBe(true);
    });
});

describe('source field patches', () => {
    it('preserves CRLF, comments, spacing, IDs and unrelated raw source during a dialogue edit', () => {
        const source = '# 🐈 Keep\r\naria:   "Old"   [lineId="stable", extension={"x":1}] # direction\r\ncommand { "type": "plugin.custom", "data": [1,2] }\r\n';
        const parsed = accepted(source);
        const patch = patchSceneSourceFields(parsed.document, [{ expectedText: '"Old"', path: [0, 'text'], value: 'New 🐈 "quoted"' }]);
        expect(patch).toEqual({ sourceText: source.replace('"Old"', JSON.stringify('New 🐈 "quoted"')), success: true });
        expect(patchSceneSourceFields(parsed.document, [])).toEqual({ sourceText: source, success: true });
    });

    it('patches multiple fields using original offsets and maps later UTF-16 positions after reparse', () => {
        const parsed = accepted('aria: "Old" [lineId="stable"]\nset count = 1');
        const patched = patchSceneSourceFields(parsed.document, [
            { expectedText: '"Old"', path: [0, 'text'], value: 'A longer 🐈 line' },
            { expectedText: '1', path: [1, 'value'], value: 10 },
            { expectedText: 'aria', path: [0, 'speaker'], value: 'juno' },
        ]);
        expect(patched.success).toBe(true);
        if (!patched.success) return;
        const next = accepted(patched.sourceText);
        expect(next.scene.commands[0]).toMatchObject({ lineId: 'stable', speaker: 'juno', text: 'A longer 🐈 line' });
        expect(token(next, [1, 'value'])).toBe('10');
    });

    it('patches existing JSON fields without regenerating JSON', () => {
        const source = '{ "graph": { "x": 1 }, "commands": [ { "type": "dialogue", "speaker": "a", "text" : "Old", "lineId":"id", "custom":1 } ] }\n';
        const result = accepted(source, { path: 'intro.json', sceneName: 'intro' });
        expect(patchSceneSourceFields(result.document, [{ expectedText: '"Old"', path: [0, 'text'], value: 'New' }])).toEqual({ sourceText: source.replace('"Old"', '"New"'), success: true });
    });

    it('rejects stale documents, expected-token mismatches, missing fields and structural edits', () => {
        const result = accepted('aria: "Old" [lineId="stable", extension={"x":1}]');
        const patch = { expectedText: '"Old"', path: [0, 'text'], value: 'New' };
        expect(patchSceneSourceFields(result.document, [patch], `${result.document.sourceText}\n`).success).toBe(false);
        expect(patchSceneSourceFields(result.document, [{ ...patch, expectedText: '"Other"' }]).success).toBe(false);
        expect(patchSceneSourceFields(result.document, [{ ...patch, path: [0, 'voice'] }]).success).toBe(false);
        expect(patchSceneSourceFields(result.document, [{ ...patch, value: { nested: true } }]).success).toBe(false);
        expect(patchSceneSourceFields(result.document, [{ expectedText: '{"x":1}', path: [0, 'extension'], value: 'replace object' }]).success).toBe(false);
        expect(patchSceneSourceFields(result.document, [patch, patch]).success).toBe(false);
    });

    it('rejects patches that break schema validity or duplicate stable IDs', () => {
        const result = accepted('aria: "A" [lineId="a"]\naria: "B" [lineId="b"]');
        expect(patchSceneSourceFields(result.document, [{ expectedText: '"A"', path: [0, 'text'], value: 1 }]).success).toBe(false);
        expect(patchSceneSourceFields(result.document, [{ expectedText: '"b"', path: [1, 'lineId'], value: 'a' }]).success).toBe(false);
        expect(patchSceneSourceFields(result.document, [{ expectedText: 'aria', path: [0, 'speaker'], value: 'a: command' }]).success).toBe(false);
    });

    it('preserves original escaped tokens when a scalar value is unchanged', () => {
        const source = String.raw`aria: "\u0041" [lineId="a"]`;
        const result = accepted(source);
        expect(patchSceneSourceFields(result.document, [{ expectedText: String.raw`"\u0041"`, path: [0, 'text'], value: 'A' }])).toEqual({ sourceText: source, success: true });
    });

    it('rejects ambiguous duplicate JSON fields instead of patching an ineffective token', () => {
        const source = '[{"type":"dialogue","speaker":"a","text":"Earlier","text":"Actual","lineId":"id"}]';
        const result = accepted(source, { path: 'intro.json', sceneName: 'intro' });
        expect(result.scene.commands[0].text).toBe('Actual');
        expect(patchSceneSourceFields(result.document, [{ expectedText: '"Earlier"', path: [0, 'text'], value: 'New' }])).toEqual({ error: 'The field has ambiguous source tokens.', success: false });
    });
});
