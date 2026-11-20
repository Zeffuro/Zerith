import { describe, expect, it } from 'vitest';

import type { SourceEdit } from '../editTypes';

import { parseSceneSource } from '../sceneSource';
import { editSceneSource } from '../sourceEdits';

function edit(text: string, edits: SourceEdit[]) {
    const parsed = parseSceneSource(text, { format: 'zerith', path: 'nested.zerith' });
    expect(parsed.success).toBe(true);
    return editSceneSource(parsed.document, edits);
}

describe('lossless nested attributes and mixed container edits', () => {
    it('indexes and replaces nested voice leaves without changing adjacent JSON or comments', () => {
        const text = '# 🐈\r\naria: "Voiced" [voice={ "assetUrl" : "voice.ogg", "cue" : "hello", "volume":0.8 }, lineId="line"] # keep\r\n';
        const result = edit(text, [
            { kind: 'set-field', path: [0, 'voice', 'cue'], value: 'goodbye' },
            { kind: 'set-field', path: [0, 'voice', 'volume'], value: 0.5 },
        ]);
        expect(result.success && result.sourceText).toBe(text.replace('"hello"', '"goodbye"').replace('0.8', '0.5'));
    });

    it('changes array and reserved-name leaves through exact nested mappings', () => {
        const text = ': "Line" [payload={"__proto__":{"tags":["first", "second"]}}]\n';
        const result = edit(text, [{ kind: 'set-field', path: [0, 'payload', '__proto__', 'tags', 1], value: 'new' }]);
        expect(result.success && result.sourceText).toBe(text.replace('"second"', '"new"'));
    });

    it('rejects ambiguous duplicate nested keys without regenerating their containing object', () => {
        const text = ': "Line" [payload={"item":1, "item":2}]\n';
        const result = edit(text, [{ kind: 'set-field', path: [0, 'payload', 'item'], value: 3 }]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('ambiguous');
    });

    it.each([
        { kind: 'set-field', path: [0, 'payload', 'item', 'first'], value: 3 },
        { kind: 'set-field', path: [0, 'payload', 'item', 'added'], value: 3 },
        { kind: 'unset-field', path: [0, 'payload', 'item', 'second'] },
        { kind: 'unset-field', path: [0, 'payload', 'item', 'missing'] },
    ] satisfies SourceEdit[])('refuses shadowed edits under ambiguous ancestors %j', intent => {
        const result = edit(': "Line" [payload={"item":{"first":1},"item":{"second":2}}]\n', [intent]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('ambiguous');
    });

    it.each([false, true])('rejects conflicting assignment/field intents regardless of order (reverse=%s)', reverse => {
        const edits: SourceEdit[] = [
            { kind: 'set-assignment', op: 'set', path: [0], value: 1 },
            { kind: 'set-field', path: [0, 'value'], value: 2 },
        ];
        const result = edit('command {"type":"set","key":"score"}\n', reverse ? edits.toReversed() : edits);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('Multiple field intents');
    });

    it('rejects an unchanged parent write combined with a nested mutation', () => {
        const result = edit(': "Line" [payload={"item":1}]\n', [
            { kind: 'set-field', path: [0, 'payload'], value: { item: 1 } },
            { kind: 'set-field', path: [0, 'payload', 'item'], value: 2 },
        ]);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('Multiple field intents');
    });

    it('adds and removes root attributes atomically after the final surviving property', () => {
        const text = ': "Line" [lineId="keep", instant=true, portraitSide="left"] # note\n';
        const result = edit(text, [
            { kind: 'unset-field', path: [0, 'instant'] },
            { kind: 'unset-field', path: [0, 'portraitSide'] },
            { kind: 'set-field', path: [0, 'backlogVisibility'], value: 'hide' },
        ]);
        expect(result.success && result.sourceText).toBe(': "Line" [lineId="keep", backlogVisibility="hide"] # note\n');
    });

    it('retains brackets and surrounding whitespace when replacing all attributes', () => {
        const text = ': "Line" [ instant=true ] # note\n';
        const result = edit(text, [
            { kind: 'unset-field', path: [0, 'instant'] },
            { kind: 'set-field', path: [0, 'lineId'], value: 'new' },
        ]);
        expect(result.success && result.sourceText).toBe(': "Line" [ lineId="new" ] # note\n');
    });

    it('combines nested object removal/addition while retaining the original sibling bytes', () => {
        const text = ': "Line" [voice={ "assetUrl" : "voice.ogg", "cue":"hello" }, lineId="keep"]\n';
        const result = edit(text, [
            { kind: 'unset-field', path: [0, 'voice', 'cue'] },
            { kind: 'set-field', path: [0, 'voice', 'volume'], value: 0.6 },
        ]);
        expect(result.success && result.sourceText).toBe(': "Line" [voice={ "assetUrl" : "voice.ogg", "volume": 0.6 }, lineId="keep"]\n');
    });

    it('preserves raw multiline object indentation and untouched plugin fields', () => {
        const text = 'command {\r\n  "type":"plugin_fields",\r\n  "payload": {\r\n    "keep" : 1,\r\n    "remove":2\r\n  }\r\n}\r\n';
        const result = edit(text, [
            { kind: 'unset-field', path: [0, 'payload', 'remove'] },
            { kind: 'set-field', path: [0, 'payload', 'added'], value: [1, 2] },
        ]);
        expect(result.success && result.sourceText).toBe(text.replace('"keep" : 1,\r\n    "remove":2', '"keep" : 1,\r\n    "added": [1,2]'));
    });

    it('retains nested object braces when replacing its entire property list', () => {
        const text = ': "Line" [payload={ "old":1 }]\n';
        const result = edit(text, [
            { kind: 'unset-field', path: [0, 'payload', 'old'] },
            { kind: 'set-field', path: [0, 'payload', 'new'], value: true },
        ]);
        expect(result.success && result.sourceText).toBe(': "Line" [payload={ "new": true }]\n');
    });

    it.each([
        { edits: [{ kind: 'unset-field', path: [0, 'instant'] }, { kind: 'set-field', path: [0, 'instant'], value: true }] },
        { edits: [{ kind: 'set-field', path: [0, 'instant'], value: false }, { kind: 'unset-field', path: [0, 'instant'] }] },
    ] satisfies { edits: SourceEdit[] }[])('refuses contradictory field intents before publishing', ({ edits }) => {
        const result = edit(': "Line" [instant=true]\n', edits);
        expect(result.success).toBe(false);
        if (!result.success) expect(result.error).toContain('Multiple field intents');
    });
});
