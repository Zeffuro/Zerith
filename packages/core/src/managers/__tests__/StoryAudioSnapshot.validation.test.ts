import { describe, expect, it } from 'vitest';

import { parseStoryAudioSnapshot } from '../audio/StoryAudioSnapshot';

const entry = () => ({ gain: 0.5, loop: true, paused: false, source: { kind: 'url', url: '/music.ogg' }, start: 0 });
const packet = () => ({ bgm: entry(), sfx: [], version: 1 });
describe('story audio snapshot data admission', () => {
    it('clones valid own data and accepts 64 total persistent playbacks', () => {
        const input = { bgm: entry(), sfx: Array.from({ length: 63 }, entry), version: 1 };
        const parsed = parseStoryAudioSnapshot(input);
        expect(parsed).toEqual(input); expect(parsed.bgm).not.toBe(input.bgm);
        input.sfx.push(entry()); expect(() => parseStoryAudioSnapshot(input)).toThrow();
    });
    it.each(['blob:resolved', 'data:audio/wav;base64,AAAA', 'file:///private.ogg', 'C:/private.ogg', 'ftp://host/music', String.raw`/bad\name`, '/bad\nname'])('refuses nonportable source %s', url => {
        const input = packet(); input.bgm.source.url = url;
        expect(() => parseStoryAudioSnapshot(input)).toThrow();
    });
    it.each(['https://example.com/music.ogg', 'http://localhost:1421/music.ogg', '/music.ogg', 'audio/music.ogg'])('accepts portable authored reference %s', url => {
        const input = packet(); input.bgm.source.url = url;
        expect(parseStoryAudioSnapshot(input).bgm?.source).toEqual(input.bgm.source);
    });
    it('preserves finite command gain without clamping legacy values', () => {
        for (const gain of [-0.5, 0, 2]) {
            const input = packet(); input.bgm.gain = gain;
            expect(parseStoryAudioSnapshot(input).bgm?.gain).toBe(gain);
        }
    });
    it('refuses inherited required fields and never invokes accessors or toJSON', () => {
        let calls = 0;
        const inherited = Object.create({ version: 1 }) as object;
        Object.assign(inherited, { sfx: [] });
        expect(() => parseStoryAudioSnapshot(inherited)).toThrow();
        const getter = { sfx: [], get version() { calls++; return 1; } };
        expect(() => parseStoryAudioSnapshot(getter)).toThrow();
        expect(() => parseStoryAudioSnapshot({ sfx: [], toJSON: () => { calls++; return {}; }, version: 1 })).toThrow();
        expect(calls).toBe(0);
    });
    it.each([
        { ...packet(), version: 2 }, { ...packet(), persistent: {} },
        { ...packet(), bgm: { ...entry(), gain: Infinity } },
        { ...packet(), bgm: { ...entry(), start: -1 } },
        { ...packet(), bgm: { ...entry(), duration: 0 } },
        { ...packet(), bgm: { ...entry(), source: { kind: 'url', url: 'x'.repeat(4097) } } },
        { sfx: [{ ...entry(), loop: false }], version: 1 },
    ])('refuses malformed or oversized entry %#', input => { expect(() => parseStoryAudioSnapshot(input)).toThrow(); });
});
