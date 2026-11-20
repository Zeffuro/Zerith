import { describe, expect, it, vi } from 'vitest';

import { buildVoiceConventionIndex, voiceConventionSourceUnits } from '..';
import { GameManifestSchema } from '../../schemas';

const config = { directory: 'audio/voice', extension: 'WAV' };
const line = (lineId: string) => ({ lineId, text: 'Spoken', type: 'dialogue' });

describe('voice convention admission', () => {
    it('requires an opt-in exact portable config in manifests and the index', () => {
        expect(GameManifestSchema.parse({}).voiceMatching).toBeUndefined();
        expect(GameManifestSchema.parse({ voiceMatching: config }).voiceMatching).toEqual(config);
        expect(buildVoiceConventionIndex(undefined, [], [])).toEqual({ status: 'disabled' });
        const getter = vi.fn(() => 'audio/voice');
        const accessor = Object.defineProperty({ extension: 'wav' }, 'directory', { enumerable: true, get: getter });
        const nullConfig: unknown = JSON.parse('null');
        for (const invalid of [nullConfig, { ...config, fallback: true }, { ...config, extension: '.WAV' },
            ...['/voice', 'audio/../voice', String.raw`audio\voice`, 'audio/NUL', 'voice%2fother', 'voice.', '.DEV_DOCS/voice', 'audio/.git', 'node_modules'].map(directory => ({ ...config, directory })), accessor]) {
            expect(GameManifestSchema.safeParse({ voiceMatching: invalid }).success).toBe(false);
            expect(buildVoiceConventionIndex(invalid, [], [])).toEqual({ reason: 'invalid-config', status: 'unavailable' });
        }
        expect(getter).not.toHaveBeenCalled();
    });

    it('uses canonical scene and macro paths with exact spelling and effective namespace aliases', () => {
        const commands = [line('café'), line(' padded ')];
        const units = voiceConventionSourceUnits({ macroNamespaces: { Room: ' voice chapter ' }, macros: { Room: commands },
            scenes: { Room: [{ options: [{ commands }], type: 'choice' }] } });
        const macroClip = 'audio/voice/voice chapter/café.WAV', sceneClip = 'audio/voice/scene.Room/café.WAV';
        const index = buildVoiceConventionIndex(config, units, [macroClip, sceneClip]);
        if (index.status !== 'ready') throw new Error(JSON.stringify(index));
        expect(index.lookup({ path: [0], unit: { kind: 'macro', name: 'Room' } }, 'café')).toMatchObject({ assetUrl: macroClip, status: 'matched' });
        expect(index.lookup({ path: [0, 'options', 0, 'commands', 0], unit: { kind: 'scene', name: 'Room' } }, 'café')).toMatchObject({ assetUrl: sceneClip, status: 'matched' });
        expect(index.lookup({ path: [0], unit: { kind: 'macro', name: 'Room' } }, 'cafe\u0301')).toEqual({ status: 'absent' });
        expect(index.entries.map(entry => entry.status)).toEqual(['matched', 'missing', 'matched', 'missing']);
    });

    it('uses the schema-normalized line ID for filenames and the exact authored ID for ownership', () => {
        const units = voiceConventionSourceUnits({ macros: { spoken: [line(' padded ')] }, sceneNamespaces: { hidden: '.git' },
            scenes: { hidden: [line('blocked')] } });
        const clip = 'audio/voice/macro.spoken/padded.WAV';
        const index = buildVoiceConventionIndex(config, units, [clip, 'audio/voice/.git/blocked.WAV']);
        if (index.status !== 'ready') throw new Error(JSON.stringify(index));
        const address = { path: [0], unit: { kind: 'macro', name: 'spoken' } };
        expect(index.lookup(address, ' padded ')).toMatchObject({ assetUrl: clip, status: 'matched' });
        expect(index.lookup(address, 'padded')).toEqual({ status: 'absent' });
        expect(index.entries.map(entry => entry.status)).toEqual(['matched', 'invalid']);
    });

    it('withholds ambiguous sources and inventory spellings, leaving other missing files unadmitted', () => {
        const units = voiceConventionSourceUnits({ sceneNamespaces: { One: 'shared', Two: 'shared' },
            scenes: { One: [line('duplicate'), line('absent'), line('alias')], Two: [line('duplicate')] } });
        const index = buildVoiceConventionIndex(config, units, ['audio/voice/shared/duplicate.WAV',
            'audio/voice/shared/alias.WAV', 'audio/voice/shared/ALIAS.WAV', 'audio/voice/shared/absent.wav']);
        if (index.status !== 'ready') throw new Error(JSON.stringify(index));
        expect(index.entries.map(entry => entry.status)).toEqual(['collision', 'missing', 'collision', 'collision']);
        expect(buildVoiceConventionIndex(config, units, Array.from({length: 100_001}))).toEqual({ reason: 'work-limit', status: 'unavailable' });
    });

    it('detects long decomposed filenames and ignores unrelated voice namespaces', () => {
        const directory = 'v'.repeat(150);
        const lineId = '\u1F82'.repeat(24);
        const clip = `${directory}/scene.a/${lineId}.wav`;
        const other = `${directory.toUpperCase()}/unrelated/asset.wav`;
        const units = voiceConventionSourceUnits({ scenes: { a: [line(lineId)] } });
        const options = { directory, extension: 'wav' };
        expect(clip.normalize('NFD').length).toBeGreaterThan(240);
        expect(buildVoiceConventionIndex(options, units, [clip, other])).toMatchObject({ entries: [{ assetUrl: clip, status: 'matched' }] });
        expect(buildVoiceConventionIndex(options, units, [clip, clip.normalize('NFD')])).toMatchObject({ entries: [{ status: 'collision' }] });
    });
});
