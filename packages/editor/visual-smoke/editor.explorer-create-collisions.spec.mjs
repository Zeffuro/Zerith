import { expect } from '@playwright/test';

import { mountFixture, openFixture, readFixture, setup, test } from './authoringHelpers.mjs';

async function project(page) {
    await setup(page);
    const files = await readFixture('classic-vn-starter');
    files['collision-source.bin'] = Buffer.from([1, 2, 3, 255]).toString('base64');
    const root = await mountFixture(page, files);
    await openFixture(page, root);
    return root;
}

for (const operation of ['create', 'duplicate']) {
    test(`${operation} keeps an external file appearing after the Explorer listing`, async ({ page }) => {
        const root = await project(page);
        const result = await page.evaluate(async ({ operation, root }) => {
            const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
            const { createFileInDirectory, duplicatePath } = await import('/src/services/explorerFileActions.ts');
            const { useProjectStore } = await import('/src/store/storeBootstrap.ts');
            const target = `${root}/${operation === 'create' ? 'collision-new.txt' : 'collision-source copy.bin'}`;
            const readDirectory = fs.readDirectory;
            let signalListed;
            let release;
            const listed = new Promise(resolve => { signalListed = resolve; });
            const gate = new Promise(resolve => { release = resolve; });
            let held = false;
            fs.readDirectory = async path => {
                const entries = await readDirectory(path);
                if (path === root && !held) {
                    held = true;
                    signalListed();
                    await gate;
                }
                return entries;
            };
            const revision = useProjectStore.getState().treeRevision;
            try {
                const pending = operation === 'create'
                    ? createFileInDirectory(root, 'collision-new.txt', 'candidate')
                    : duplicatePath(`${root}/collision-source.bin`);
                await listed;
                await fs.writeBinaryFile(target, new Uint8Array([255, 0, 128]));
                release();
                const path = await pending;
                return {
                    path: path ?? null,
                    refreshes: useProjectStore.getState().treeRevision - revision,
                    sentinel: [...await fs.readBinaryFile(target)],
                    source: [...await fs.readBinaryFile(`${root}/collision-source.bin`)],
                };
            } finally { release(); fs.readDirectory = readDirectory; }
        }, { operation, root });
        expect(result).toEqual({ path: null, refreshes: 0, sentinel: [255, 0, 128], source: [1, 2, 3, 255] });
    });

    test(`simultaneous Explorer ${operation} operations preserve exactly one winner`, async ({ page }) => {
        const root = await project(page);
        const result = await page.evaluate(async ({ operation, root }) => {
            const { browserFsAdapter: fs } = await import('/src/services/fs/browserFsAdapter.ts');
            const { createFileInDirectory, duplicatePath } = await import('/src/services/explorerFileActions.ts');
            const { useProjectStore } = await import('/src/store/storeBootstrap.ts');
            const readDirectory = fs.readDirectory;
            let signalListed;
            let release;
            const listed = new Promise(resolve => { signalListed = resolve; });
            const gate = new Promise(resolve => { release = resolve; });
            let remaining = 2;
            fs.readDirectory = async path => {
                const entries = await readDirectory(path);
                if (path === root && remaining > 0) {
                    remaining -= 1;
                    if (remaining === 0) signalListed();
                    await gate;
                }
                return entries;
            };
            const revision = useProjectStore.getState().treeRevision;
            try {
                const first = operation === 'create'
                    ? createFileInDirectory(root, 'collision-new.txt', 'first')
                    : duplicatePath(`${root}/collision-source.bin`);
                const second = operation === 'create'
                    ? createFileInDirectory(root, 'collision-new.txt', 'second')
                    : duplicatePath(`${root}/collision-source.bin`);
                await listed;
                release();
                const paths = await Promise.all([first, second]);
                const winner = paths.find(Boolean);
                return {
                    content: winner ? [...await fs.readBinaryFile(winner)] : [],
                    refreshes: useProjectStore.getState().treeRevision - revision,
                    results: paths.map(path => path ?? null),
                    source: [...await fs.readBinaryFile(`${root}/collision-source.bin`)],
                };
            } finally { release(); fs.readDirectory = readDirectory; }
        }, { operation, root });
        const target = `${root}/${operation === 'create' ? 'collision-new.txt' : 'collision-source copy.bin'}`;
        expect(result.results.filter(Boolean)).toEqual([target]);
        const expected = operation === 'create'
            ? [...Buffer.from(result.results[0] ? 'first' : 'second')]
            : [1, 2, 3, 255];
        expect(result.content).toEqual(expected);
        expect(result.refreshes).toBe(1);
        expect(result.source).toEqual([1, 2, 3, 255]);
    });
}
