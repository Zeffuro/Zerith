import type { CharacterDefinition, GameManifest } from '@zeffuro/zerith-core';

import { CURRENT_CONTENT_SCHEMA_VERSION } from '@zeffuro/zerith-core/schemas';

import { FIRST_VN_CHARACTERS, FIRST_VN_PATH, FIRST_VN_SCENE } from './constants';
import source from './first_vn.zerith?raw';
import music from './studio-loop.wav?inline';

const MUSIC_PATH = 'assets/bgm/studio-loop.wav';

export function firstVnTemplateEntries(starter: readonly (readonly [string, string])[]): Array<[string, string | Uint8Array]> {
    const files = new Map(starter);
    const read = (path: string) => {
        const contents = files.get(path);
        if (contents === undefined) throw new Error(`The tutorial requires ${path} from the Classic VN starter.`);
        return contents;
    };
    const manifest: GameManifest = {
        $schema: 'zerith/manifest',
        characters: FIRST_VN_CHARACTERS,
        description: 'A short branching visual novel set in a studio.',
        localization: { defaultLocale: 'en', locales: { en: '/locales/en.json' } },
        scenes: { [FIRST_VN_SCENE]: FIRST_VN_PATH },
        schemaVersion: CURRENT_CONTENT_SCHEMA_VERSION,
        startScene: FIRST_VN_SCENE,
    };
    const charactersPath = FIRST_VN_CHARACTERS.slice(1);
    const { aria } = JSON.parse(read(charactersPath)) as Record<string, CharacterDefinition>;
    if (!aria) throw new Error('The tutorial requires Aria from the Classic VN starter.');
    const entries: Array<[string, string | Uint8Array]> = [
        ['game.json', JSON.stringify(manifest, undefined, 4)],
        [charactersPath, JSON.stringify({ aria }, undefined, 4)],
        ['locales/en.json', JSON.stringify({ locale: 'en', namespaces: {} }, undefined, 4)],
        [FIRST_VN_PATH.slice(1), source],
        [MUSIC_PATH, Uint8Array.from(atob(music.slice(music.indexOf(',') + 1)), char => char.codePointAt(0)!)],
    ];
    for (const path of ['assets/bg/studio-morning.svg', 'assets/sprites/aria-normal.svg', 'assets/sprites/aria-smile.svg', 'engine.config.json']) {
        entries.push([path, read(path)]);
    }
    return entries;
}
