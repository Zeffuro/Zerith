import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveManifestValue, resolveScenes } from '../utils/ManifestResolver';

describe('mixed scene source resolution', () => {
    const responses = new Map<string, Response>();
    const fetch = vi.fn<(path: string) => Promise<Response>>();

    beforeEach(() => {
        responses.clear();
        fetch.mockReset().mockImplementation(path => {
            const response = responses.get(path);
            if (!response) throw new Error(`Unexpected source: ${path}`);
            return Promise.resolve(response);
        });
        vi.stubGlobal('fetch', fetch);
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

    it('compiles writer scenes alongside unchanged JSON arrays, envelopes and macro loading', async () => {
        const writer = 'https://game.test/scenes/opening.ZERITH?v=2';
        const json = 'https://game.test/scenes/ending.json';
        const macros = 'https://game.test/macros.json';
        const legacy = [{ extension: { keep: true }, speaker: 7, text: 'Legacy', type: 'dialogue' }];
        const inline = { commands: [], custom: 'keep', graph: { x: 1 } };
        responses.set(writer, new Response('scene opening\nnamespace scene.opening\ncall entrance\naria: "Hello" [lineId="opening.hello"]\njump ending'));
        responses.set(json, Response.json(legacy));
        responses.set(macros, Response.json({ entrance: [{ assetUrl: 'bg.webp', type: 'background' }] }));
        const scenes = await resolveScenes({ ending: json, inline, opening: writer });
        expect(scenes.opening).toEqual({ commands: [
            { name: 'entrance', type: 'call' },
            { lineId: 'opening.hello', speaker: 'aria', text: 'Hello', type: 'dialogue' },
            { to: 'ending', type: 'jump' },
        ], id: 'opening', localeNamespace: 'scene.opening', schemaVersion: 2 });
        expect(scenes.ending).toEqual(legacy);
        expect(scenes.inline).toBe(inline);
        expect(await resolveManifestValue(macros)).toEqual({ entrance: [{ assetUrl: 'bg.webp', type: 'background' }] });
    });

    it('reports the original URL, line and column when writer compilation fails', async () => {
        const path = 'https://game.test/scenes/broken.zerith';
        responses.set(path, new Response('scene broken\nunsupported text'));
        await expect(resolveScenes({ broken: path })).rejects.toThrow(`${path}:2:1:`);
    });

    it('rejects failed writer fetches before trying to compile the HTTP body', async () => {
        const path = '/scenes/broken.zerith';
        responses.set(path, new Response('not source', { status: 503, statusText: 'Unavailable' }));
        await expect(resolveScenes({ broken: path })).rejects.toThrow('HTTP 503: Unavailable');
    });

    it('keeps generic manifest values and .zerith.json paths on their existing JSON lane', async () => {
        responses.set('/data/macros.zerith', Response.json({ entrance: [] }));
        responses.set('/scenes/legacy.zerith.json', Response.json([{ speaker: false, type: 'dialogue' }]));
        expect(await resolveManifestValue('/data/macros.zerith')).toEqual({ entrance: [] });
        expect(await resolveScenes({ legacy: '/scenes/legacy.zerith.json' })).toEqual({ legacy: [{ speaker: false, type: 'dialogue' }] });
    });

    it('does not confuse URL query or fragment text with a scene file extension', async () => {
        for (const path of ['/scenes/legacy.json?next=.zerith', '/scenes/legacy.json#writer.zerith']) {
            responses.set(path, Response.json([{ speaker: false, type: 'dialogue' }]));
            expect(await resolveScenes({ legacy: path })).toEqual({ legacy: [{ speaker: false, type: 'dialogue' }] });
        }
    });
});
