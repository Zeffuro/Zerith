import { describe, expect, it } from 'vitest';

import { validateScript } from '../../schemas';
import { extractScriptAssetDependencies } from '../../utils/ContentCompiler';
import { editSceneSource, parseSceneSource } from '../index';

const source = '# Stage direction\r\nada: "Look." [lineId="ada.look", voice="/assets/line.wav", presentation={ "startPose":"ada.open", "custom":9 }] # cue\r\ncall ending\r\n';
const presentation = {
    cues: [
        { at: 20, effect: { duration: 120, type: 'flash' } },
        { at: 140, effect: { assetUrl: '/assets/sounds.sheet.json:clack', type: 'sfx' } },
    ],
    custom: 9,
    endPose: 'ada.close',
    startPose: 'ada.open',
    talkAnimation: false,
};

describe('authored dialogue timeline', () => {
    it('rewrites the presentation attribute through normal source edits and collects only declared cue assets', () => {
        const parsed = parseSceneSource(source, { format: 'zerith' });
        expect(parsed.success).toBe(true);
        const result = editSceneSource(parsed.document, [{ kind: 'set-field', path: [0, 'presentation'], value: presentation }], source);
        if (!result.success) throw new Error(result.error);
        expect(result.sourceText).toBe(source.replace('{ "startPose":"ada.open", "custom":9 }', JSON.stringify(presentation)));
        expect(result.scene.commands[0]).toMatchObject({ lineId: 'ada.look', presentation, text: 'Look.', voice: '/assets/line.wav' });
        expect(validateScript(result.scene.commands)).toEqual(result.scene.commands);
        expect(extractScriptAssetDependencies(result.scene.commands)).toMatchObject({
            audio: ['/assets/line.wav'], audiosheets: ['/assets/sounds.sheet.json'],
        });
    });

    it('rejects non-presentation nested commands and reports the authored effect token', () => {
        const edited = source.replace('{ "startPose":"ada.open", "custom":9 }', '{"cues":[{"at":20,"effect":{"type":"jump","to":"ending"}}]}');
        const parsed = parseSceneSource(edited, { format: 'zerith' });
        expect(parsed.success).toBe(false);
        const diagnostic = parsed.diagnostics.find(diagnostic => diagnostic.severity === 'error')!;
        expect(edited.slice(diagnostic.span.start.offset, diagnostic.span.end.offset)).toBe('"jump"');
    });
});
