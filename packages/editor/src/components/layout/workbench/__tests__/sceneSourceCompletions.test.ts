import { ChoiceCommandSchema, ChoiceOptionSchema, DialogueCommandSchema } from '@zeffuro/zerith-core/schemas';
import { describe, expect, it } from 'vitest';

import type { SceneSourceCompletionSymbols } from '../sceneSourceCompletions';

import { acquireSceneSourceCompletionContext, readSceneSourceCompletionContext } from '../sceneSourceCompletionContext';
import { completeSceneSource, sceneSourceHeaderAttributes } from '../sceneSourceCompletions';

function complete(marked: string, symbols: SceneSourceCompletionSymbols = {}) {
    const offset = marked.indexOf('|');
    const text = marked.slice(0, offset) + marked.slice(offset + 1);
    const before = marked.slice(0, offset).split('\n');
    const lineNumber = before.length;
    const line = text.split('\n')[lineNumber - 1].replace(/\r$/u, '');
    return { entries: completeSceneSource({ column: before.at(-1)!.length + 1, line, lineNumber, symbols, text }), line };
}

describe('tolerant writer completions', () => {
    it('completes speakers before a colon and creates a dialogue prefix on a bare line', () => {
        const symbols = { speakers: ['aria', 'Dr: Aria', '__proto__'] };
        const existing = complete('  ar|ia: "Text"', symbols);
        expect(existing.entries.find(entry => entry.label === 'aria')).toEqual({ end: 6, insertText: 'aria', kind: 'reference', label: 'aria', start: 2 });
        expect(complete('  |', symbols).entries.find(entry => entry.label === 'Dr: Aria')?.insertText).toBe('"Dr: Aria": ');
        expect(complete('"Dr: A|ria": "Text"', symbols).entries[1].insertText).toBe('"Dr: Aria"');
        expect(complete('cho|', { speakers: ['choice'] }).entries[0].insertText).toBe('"choice": ');
    });

    it.each(['jump', 'call'] as const)('replaces a whole dotted %s argument and preserves trailing source', keyword => {
        const { entries, line } = complete(`  ${keyword} chapter.ol|d # retain`, { macros: ['chapter.new'], scenes: ['chapter.new'] });
        expect(entries).toHaveLength(1);
        const entry = entries[0];
        expect(line.slice(0, entry.start) + entry.insertText + line.slice(entry.end)).toBe(`  ${keyword} chapter.new # retain`);
        expect(entry.kind).toBe('reference');
    });

    it('quotes names safely and keeps dollar/backslash data out of snippets', () => {
        const name = 'chapter ${1:unsafe} \\ "quote"';
        const entry = complete('jump "chap|ter.old"', { scenes: [name] }).entries[0];
        expect(entry.insertText).toBe(JSON.stringify(name));
        expect(entry).toMatchObject({ end: 18, kind: 'reference', start: 5 });
        expect(complete('call |', { macros: ['macro$1', String.raw`macro\path`] }).entries.map(item => item.insertText)).toEqual(['macro$1', String.raw`"macro\\path"`]);
    });

    it('completes empty and unfinished quoted references while other source is invalid', () => {
        expect(complete('aria: "unfinished\njump |', { scenes: ['chapter.next'] }).entries[0]?.insertText).toBe('chapter.next');
        expect(complete('call "greet|', { macros: ['greeting scene'] }).entries[0]?.insertText).toBe('"greeting scene"');
    });

    it('retains local labels including quoted names and excludes raw JSON lookalikes', () => {
        const source = 'label chapter.opening\r\nlabel "chapter finish" # note\r\ncommand {\r\nlabel fake\r\n}\r\ngoto ch|apter.old';
        const entries = complete(source).entries;
        expect(entries.map(entry => entry.label)).toEqual(['chapter.opening', 'chapter finish']);
        expect(entries[1].insertText).toBe('"chapter finish"');
        expect(entries.every(entry => entry.kind === 'reference')).toBe(true);
    });

    it('offers actual dialogue/choice/option schema attributes without protected fields', () => {
        expect(sceneSourceHeaderAttributes.dialogue).toEqual(Object.keys(DialogueCommandSchema.shape).filter(key => !['speaker', 'text', 'type'].includes(key)).toSorted());
        expect(sceneSourceHeaderAttributes.choice).toEqual(Object.keys(ChoiceCommandSchema.shape).filter(key => !['options', 'type'].includes(key)).toSorted());
        expect(sceneSourceHeaderAttributes.option).toEqual(Object.keys(ChoiceOptionSchema.shape).filter(key => !['commands', 'label'].includes(key)).toSorted());
        expect(complete('aria: "Text" [li|neId="keep"]').entries.find(entry => entry.label === 'lineId')).toEqual({ end: 20, insertText: 'lineId', kind: 'attribute', label: 'lineId', start: 14 });
        expect(complete('choice [|]:').entries.map(entry => entry.insertText)).toEqual(['analyticsLabel=', 'id=']);
        expect(complete('  -   "Label" [|]:').entries.map(entry => entry.label)).toContain('labelId');
        expect(complete(': "Narration" [|]').entries.map(entry => entry.label)).toContain('voice');
        expect(complete('aria: "Text" [pres|]').entries.find(entry => entry.label === 'presentation')?.insertText).toBe('presentation=');
    });

    it('omits duplicate attrs and recognizes commas only outside nested JSON and escaped strings', () => {
        const entries = complete(String.raw`aria: "Text # keep" [lineId="a,\"b", custom={"nested":[1,2]}, vo|ice="keep"]`).entries;
        expect(entries.map(entry => entry.label)).not.toContain('lineId');
        expect(entries.find(entry => entry.label === 'voice')?.insertText).toBe('voice');
        expect(complete('choice [id="already", |]:').entries.map(entry => entry.label)).toEqual(['analyticsLabel']);
    });

    it('omits attrs already assigned after the cursor without treating nested value keys as header attrs', () => {
        expect(complete(': "Text" [vo|, voice={"assetUrl":"keep"}]').entries.map(entry => entry.label)).not.toContain('voice');
        const entries = complete(': "Text" [|, custom={"voice":"opaque"}, lineId="later"]').entries;
        expect(entries.map(entry => entry.label)).not.toContain('lineId');
        expect(entries.map(entry => entry.label)).toContain('voice');
    });

    it.each([
        '# jump |', 'jump chapter # |', 'aria: "Text |', String.raw`aria: "Escaped \" # [|`,
        'aria: "Text" [voice="|value"]', 'aria: "Text" [voice={"cue":"|value"}]',
        'choice [custom=[{"nested": |}]]:', 'command {"payload":{"nested":"|"}}',
        'command {\n  "payload": {\n    jump |\n  }\n}', 'set value = "|"', 'jump a second|',
    ])('refuses comments, JSON/string values and unsupported positions (%s)', marked => {
        expect(complete(marked, { macros: ['greet'], scenes: ['next'], speakers: ['aria'] }).entries).toEqual([]);
    });

    it('keeps templates marked as snippets while all project data stays plain', () => {
        const entries = complete('ch|', { speakers: ['character$1'] }).entries;
        expect(entries.find(entry => entry.label === 'choice')).toMatchObject({ kind: 'snippet' });
        expect(entries.find(entry => entry.label === 'character$1')).toMatchObject({ insertText: 'character$1: ', kind: 'reference' });
    });
});

describe('per-model completion context leases', () => {
    it('reads the requesting model current symbols and never captures the first project', () => {
        const model = { isDisposed: () => false, uri: { toString: () => 'source:a' } };
        const other = { isDisposed: () => false, uri: { toString: () => 'source:a' } };
        let speakers = ['aria'];
        const lease = acquireSceneSourceCompletionContext(model, { epoch: 2, owns: () => true, projectGeneration: 3,
            read: () => ({ epoch: 2, projectGeneration: 3, speakers }) });
        const second = acquireSceneSourceCompletionContext(other, { epoch: 5, owns: () => true, projectGeneration: 6,
            read: () => ({ epoch: 5, projectGeneration: 6, speakers: ['other'] }) });
        speakers = ['new'];
        expect(readSceneSourceCompletionContext(model).speakers).toEqual(['new']);
        expect(readSceneSourceCompletionContext(other).speakers).toEqual(['other']);
        lease.dispose(); second.dispose();
        expect(readSceneSourceCompletionContext(model)).toEqual({});
    });

    it.each(['uri', 'generation', 'epoch', 'disposed', 'ownership'] as const)('refuses %s changes', change => {
        let uri = 'source:a'; let generation = 1; let epoch = 2; let disposed = false; let owns = true;
        const model = { isDisposed: () => disposed, uri: { toString: () => uri } };
        const lease = acquireSceneSourceCompletionContext(model, { epoch, owns: () => owns, projectGeneration: generation,
            read: () => ({ epoch, projectGeneration: generation, scenes: ['next'] }) });
        if (change === 'uri') uri = 'source:b';
        if (change === 'generation') generation++;
        if (change === 'epoch') epoch++;
        if (change === 'disposed') disposed = true;
        if (change === 'ownership') owns = false;
        expect(readSceneSourceCompletionContext(model)).toEqual({});
        lease.dispose();
    });

    it('handles multiple leases and out-of-order disposal without stale fallbacks', () => {
        const model = { isDisposed: () => false, uri: { toString: () => 'source:a' } };
        const first = acquireSceneSourceCompletionContext(model, { epoch: 1, owns: () => true, projectGeneration: 1,
            read: () => ({ epoch: 1, projectGeneration: 1, scenes: ['old'] }) });
        const second = acquireSceneSourceCompletionContext(model, { epoch: 2, owns: () => false, projectGeneration: 1,
            read: () => ({ epoch: 2, projectGeneration: 1, scenes: ['new'] }) });
        expect(readSceneSourceCompletionContext(model)).toEqual({});
        first.dispose(); first.dispose(); second.dispose();
        expect(readSceneSourceCompletionContext(model)).toEqual({});
    });
});
