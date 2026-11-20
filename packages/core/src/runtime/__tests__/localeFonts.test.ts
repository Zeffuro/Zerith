import { afterEach, describe, expect, it, vi } from 'vitest';

import { createLocaleFontOwner } from '../localeFonts';

class Face {
    public family: string;
    public source: string;
    constructor(family: string, source: string) { this.family = family; this.source = source; }
    load() { return Promise.resolve(this as unknown as FontFace); }
}
const profiles = { fr: { font: { assetUrl: 'fr.woff2', family: 'Same requested family' } } };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function fixture() {
    const faces = new Set<FontFace>();
    const add = vi.fn((face: FontFace) => { faces.add(face); });
    const remove = vi.fn((face: FontFace) => faces.delete(face));
    vi.stubGlobal('document', { fonts: { add, delete: remove } });
    vi.stubGlobal('FontFace', Face);
    return { add, faces, remove };
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('owned locale font admission', () => {
    it('isolates equal requested families across engines and removes only its owned faces', async () => {
        const f = fixture();
        const first = createLocaleFontOwner(url => `https://one/${url}`);
        const second = createLocaleFontOwner(url => `https://two/${url}`);
        const one = await first.load(profiles), two = await second.load(profiles);
        expect(one.fr).not.toBe(two.fr);
        expect(f.faces.size).toBe(2);
        expect([...f.faces].map(face => face.family)).toEqual([one.fr, two.fr]);
        first.dispose();
        expect([...f.faces].map(face => face.family)).toEqual([two.fr]);
        second.dispose(); expect(f.faces.size).toBe(0);
    });

    it('releases pending URLs but never installs a face after disposal or a lost project owner', async () => {
        const f = fixture(), pending = deferred<string>(), release = vi.fn();
        const owner = createLocaleFontOwner(() => pending.promise, () => true, release);
        const loaded = owner.load(profiles);
        owner.dispose(); pending.resolve('blob:font');
        expect(await loaded).toEqual({}); expect(release).toHaveBeenCalledWith('blob:font'); expect(f.add).not.toHaveBeenCalled();
        let current = true;
        const next = deferred<FontFace>();
        vi.spyOn(Face.prototype, 'load').mockImplementation(() => next.promise);
        const another = createLocaleFontOwner(url => url, () => current);
        const loading = another.load(profiles); await Promise.resolve();
        current = false; next.resolve(new Face('retired', '') as unknown as FontFace);
        expect(await loading).toEqual({}); expect(f.add).not.toHaveBeenCalled();
    });

    it('admits at most one sequential bounded profile batch and falls back on a failed font', async () => {
        const f = fixture();
        const resolve = vi.fn((url: string) => Promise.resolve(url));
        const owner = createLocaleFontOwner(resolve);
        const over = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [String(index), profiles.fr]));
        expect(await owner.load(over)).toEqual({}); expect(resolve).not.toHaveBeenCalled();
        const fail = vi.spyOn(Face.prototype, 'load').mockRejectedValue(new Error('font unavailable'));
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const failed = createLocaleFontOwner(resolve);
        expect(await failed.load(profiles)).toEqual({}); expect(f.add).not.toHaveBeenCalled(); expect(fail).toHaveBeenCalledOnce();
        expect(await failed.load(profiles)).toEqual({}); expect(fail).toHaveBeenCalledOnce();
    });
});
