import { describe, expect, it, vi } from 'vitest';

import { readVoiceMatchingInventory } from '../voiceMatchingInventory';

const config = { directory: 'assets/voice', extension: 'wav' };
const units = [{ commands: [], kind: 'scene' as const, name: 'intro' }];
const entry = (name: string, isDirectory = false, isSymlink = false) => ({ isDirectory, isFile: !isDirectory, isSymlink, name });

describe('automatic voice inventory', () => {
    it('reads authored namespaces by exact path and excludes symlinks, private paths and empty aliases', async () => {
        const tree = new Map([
            ['/game', [entry('assets', true)]],
            ['/game/assets', [entry('voice', true)]],
            ['/game/assets/voice', [entry('scene.intro', true), entry('SCENE.INTRO', true), entry('other', true), entry('.dev_docs', true)]],
            ['/game/assets/voice/SCENE.INTRO', []],
            ['/game/assets/voice/scene.intro', [entry('line.wav'), entry('link.wav', false, true)]],
        ]);
        const read = vi.fn((folder: string) => {
            const entries = tree.get(folder);
            return entries ? Promise.resolve(entries) : Promise.reject(new Error(`Unexpected ${folder}`));
        });
        expect(await readVoiceMatchingInventory('/game', config, units, read)).toEqual(['assets/voice/scene.intro/line.wav']);
        expect(read.mock.calls.flat()).not.toContain('/game/assets/voice/other');
        expect(read.mock.calls.flat()).not.toContain('/game/assets/voice/.dev_docs');
        read.mockClear();
        expect(await readVoiceMatchingInventory('/game', { ...config, directory: '.dev_docs/voice' }, units, read)).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
    });

    it('discards directory results after the project owner changes', async () => {
        const { promise, resolve } = Promise.withResolvers<ReturnType<typeof entry>[]>();
        let current = true;
        const read = vi.fn(() => promise);
        const pending = readVoiceMatchingInventory('/game', config, units, read, () => current);
        current = false;
        resolve([entry('assets', true)]);
        expect(await pending).toBeUndefined();
        expect(read).toHaveBeenCalledOnce();
    });
});
