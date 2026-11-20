import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ read: vi.fn<(path: string) => Promise<string>>() }));
vi.mock('../fs', () => ({ fsReadDirectory: vi.fn(), fsReadTextFile: mocks.read }));
vi.mock('@zeffuro/zerith-core', () => ({ deepClone: structuredClone, WEATHER_PRESET_DEFAULTS: {} }));

import { loadProjectManifest } from '../../store/project/projectPreparation';
import { ownLocalizationValue } from '../localizationRecords';

afterEach(() => vi.clearAllMocks());

describe('editor locale unit catalog loading', () => {
    it('retains own namespace and scene keys from inline JSON, file JSON and writer envelopes', async () => {
        const line = { lineId: 'shared', speaker: '', text: 'Source', type: 'dialogue' };
        const manifest = { localization: { macroNamespaces: Object.fromEntries([[' __proto__ ', ' customMacro ']]) }, macros: 'macros.json', scenes: Object.fromEntries<unknown>([['__proto__', { commands: [line], localeNamespace: 'customProto' }], ['constructor', 'constructor.json'], ['toString', 'writer.zerith']]) };
        const files = new Map([
            ['/Game/constructor.json', JSON.stringify({ commands: [line] })], ['/Game/game.json', JSON.stringify(manifest)],
            ['/Game/macros.json', JSON.stringify(Object.fromEntries([['__proto__', [line]]]))], ['/Game/writer.zerith', 'namespace customWriter\n: "Source" [lineId="shared"]'],
        ]);
        mocks.read.mockImplementation(path => Promise.resolve(files.get(path)!));
        const loaded = await loadProjectManifest('/Game');
        for (const name of ['__proto__', 'constructor', 'toString']) {
            expect(Object.hasOwn(loaded.scenes, name)).toBe(true);
            expect(Object.hasOwn(loaded.sceneNamespaces, name)).toBe(true);
            expect(Object.hasOwn(loaded.scenePaths, name)).toBe(true);
        }
        expect(ownLocalizationValue(loaded.sceneNamespaces, '__proto__')).toBe('customProto');
        expect(ownLocalizationValue(loaded.sceneNamespaces, 'constructor')).toBeUndefined();
        expect(ownLocalizationValue(loaded.sceneNamespaces, 'toString')).toBe('customWriter');
        expect(Object.hasOwn(loaded.macros, '__proto__')).toBe(true);
        expect(ownLocalizationValue(loaded.manifest.localization?.macroNamespaces, '__proto__')).toBe('customMacro');
        expect(Object.getPrototypeOf(loaded.sceneNamespaces)).toBe(Object.prototype);
    });
});
