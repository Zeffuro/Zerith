import { describe, expect, it } from 'vitest';

import type { ScriptPath } from '../../utils/scriptPathUtilities';

import { indexAssetRefactorStrings, previewAssetRefactorEdits } from '../assetRefactorEdits';

const projectPath = '/project';
const oldAssetUrl = '/assets/audio/line.wav';
const newAssetUrl = '/assets/audio/new line.wav';

function preview(filePath: string, text: string, ...paths: ScriptPath[]) {
    return previewAssetRefactorEdits({
        filePath, newAssetUrl, oldAssetUrl, projectPath, references: paths.map(path => ({ commandType: 'test', filePath, path, sceneName: 'intro' })),
        text,
    });
}

describe('asset refactor preview edits', () => {
    it('changes only mapped Writer tokens, including nested cues, and preserves trivia and stable IDs', () => {
        const voice = '"/assets/audio/line.wav"';
        const cue = '"/assets/audio/line.wav:tap"';
        const text = [
            '# Stage direction 🎙 /assets/audio/line.wav',
            'scene intro',
            'namespace chapter.one',
            'choice [id="route"]:',
            '  - "Listen" [labelId="route.listen"]:',
            `    ada: ${voice} [lineId="ada.one", voice = ${voice}, presentation={"cues": [{ "at": 140, "effect": { "type":"sfx", "assetUrl":${cue} } }] }] # Keep both cues`,
            '  - "Stop" [labelId="route.stop"]:',
            '    call end',
            '',
        ].join('\r\n');
        const path = [0, 'options', 0, 'commands', 0];
        const filePath = '/project/scenes/intro.zerith';
        const result = preview(filePath, text, [...path, 'presentation', 'cues', 0, 'effect', 'assetUrl'], [...path, 'voice'], [...path, 'voice']);
        const voiceStart = text.indexOf(voice, text.indexOf('voice = '));
        const cueStart = text.indexOf(cue);

        expect(result.before).toBe(text);
        expect(result.after).toBe(text
            .replace(`voice = ${voice}`, `voice = "${newAssetUrl}"`)
            .replace(cue, `"${newAssetUrl}:tap"`));
        expect(result.edits).toEqual([
            { after: `"${newAssetUrl}"`, before: voice, end: voiceStart + voice.length, start: voiceStart },
            { after: `"${newAssetUrl}:tap"`, before: cue, end: cueStart + cue.length, start: cueStart },
        ]);
        expect(indexAssetRefactorStrings(filePath, text)).toContainEqual({
            end: cueStart + cue.length, path: [...path, 'presentation', 'cues', 0, 'effect', 'assetUrl'], start: cueStart, value: `${oldAssetUrl}:tap`,
        });
    });

    it('uses raw paths for JSON scenes and locale resources and preserves unedited escaped tokens', () => {
        const scene = String.raw`  { "commands" : [{"type":"dialogue","text":"\/assets\/audio\/line.wav","voice":"assets\\audio\\line.wav", "lineId":"intro.line-01"}] }` + '\r\n';
        expect(preview('/project/scenes/intro.json', scene, ['commands', 0, 'voice']).after)
            .toBe(scene.replace(String.raw`"assets\\audio\\line.wav"`, String.raw`"assets\\audio\\new line.wav"`));

        const manifest = '{ "localization": { "profiles": { "fr": { "voices": { "intro": { "intro.line-01": { "assetUrl": "/assets/audio/line.wav", "cue": "tap" } } } } } } }';
        expect(preview('/project/game.json', manifest, ['localization', 'profiles', 'fr', 'voices', 'intro', 'intro.line-01', 'assetUrl']).after)
            .toBe(manifest.replace(oldAssetUrl, newAssetUrl));
    });

    it('keeps a descriptor-relative reference relative after a move', () => {
        const text = '{ "source": "line.wav:tap", "title": "line.wav:tap" }';
        const result = previewAssetRefactorEdits({
            filePath: '/project/assets/audio/voice.json',
            newAssetUrl: '/assets/recordings/line.wav',
            oldAssetUrl,
            projectPath,
            references: [{ commandType: 'source', filePath: '/project/assets/audio/voice.json', path: ['source'], sceneName: 'data:voice' }],
            text,
        });
        expect(result.after).toBe('{ "source": "../recordings/line.wav:tap", "title": "line.wav:tap" }');
    });

    it.each([
        ['{"assetUrl":"/assets/audio/line.wav","assetUrl":"another.wav"}', ['assetUrl']],
        ['{"pose":{"assetUrl":"/assets/audio/line.wav"},"pose":{}}', ['pose', 'assetUrl']],
    ] satisfies [string, ScriptPath][])('refuses duplicate keys at or above a target token', (text, path) => {
        expect(() => preview('/project/data.json', text, path)).toThrow('Ambiguous source tokens');
    });

    it('refuses Writer tokens shadowed by duplicate embedded JSON keys', () => {
        const text = 'command { "type": "background", "assetUrl": "/assets/audio/line.wav", "assetUrl": "/assets/audio/line.wav" }';
        expect(() => preview('/project/scenes/intro.zerith', text, [0, 'assetUrl'])).toThrow('Ambiguous source tokens');
    });

    it('exposes nested strings in Writer set and if expressions to ownership checks', () => {
        const text = 'set sounds = ["/assets/audio/line.wav"]\nif sounds == {"chosen":"/assets/audio/line.wav"}:\n  call end';
        const matches = indexAssetRefactorStrings('/project/scenes/intro.zerith', text).filter(token => token.value === oldAssetUrl);
        expect(matches.map(token => token.path)).toEqual([[0, 'value', 0], [1, 'value', 'chosen']]);
        expect(matches.map(token => text.slice(token.start, token.end))).toEqual([JSON.stringify(oldAssetUrl), JSON.stringify(oldAssetUrl)]);
    });

    it('refuses missing, changed or structured fields when applying an inventory location', () => {
        const text = '[{"assetUrl":"another.wav","notes":{"assetUrl":"/assets/audio/line.wav"}}]';
        expect(() => preview('/project/scene.json', text, [0, 'missing'])).toThrow('No editable source token');
        expect(() => preview('/project/scene.json', text, [0, 'assetUrl'])).toThrow('no longer matches');
        expect(() => preview('/project/scene.json', text, [0, 'notes'])).toThrow('no longer matches');
    });

    it('refuses invalid JSON and Writer sources', () => {
        expect(() => preview('/project/data.json', '{"assetUrl":"/assets/audio/line.wav"} {}', ['assetUrl']))
            .toThrow('Unexpected text after JSON value');
        expect(() => preview('/project/scene.zerith', 'ada: "Line." [voice="/assets/audio/line.wav"', [0, 'voice']))
            .toThrow('Expected [name=JSON-value, ...] attributes.');
    });
});
