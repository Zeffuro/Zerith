import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FsDirectoryEntry } from '../../../services/fs';
import type { WorkbenchTab } from '../../useWorkbenchStore';

const mocks = vi.hoisted(() => {
    const document = vi.fn();
    const state: {
        activeFile?: string;
        projectGeneration: number;
        projectPath: string | undefined;
        scenePaths: Record<string, string>;
        setProject: ReturnType<typeof vi.fn>;
        setProjectFiles: ReturnType<typeof vi.fn>;
    } = {
        projectGeneration: 1,
        projectPath: '/A',
        scenePaths: { intro: '/A/scenes/intro.zerith' },
        setProject: vi.fn(),
        setProjectFiles: vi.fn(),
    };
    return { document, readDirectory: vi.fn<(path: string) => Promise<FsDirectoryEntry[]>>(), readText: vi.fn<(path: string) => Promise<string>>(), state, workbench: { tabs: [] as WorkbenchTab[] } };
});

vi.mock('../../../services/fs', () => ({ fsReadDirectory: mocks.readDirectory, fsReadTextFile: mocks.readText }));
vi.mock('../../../services/sceneDocuments/authority', () => ({ currentSceneDocument: mocks.document }));
vi.mock('../../storeBootstrap', () => ({ useProjectStore: { getState: () => mocks.state } }));
vi.mock('../../useWorkbenchStore', () => ({ useWorkbenchStore: { getState: () => mocks.workbench } }));

import { trackWriterSave } from '../../../services/sceneDocuments/pendingSaves';
import { executeExternalProjectTreeRefreshAction } from '../projectTreeActions';

const scene = '/A/scenes/intro.zerith';
function writerTab(savedTextContent: string, textContent: string): WorkbenchTab {
    return { dirty: savedTextContent !== textContent, id: 'writer', kind: 'script', path: scene, savedTextContent, textContent, title: 'intro.zerith' };
}

describe('external project tree refresh', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.state.projectGeneration = 1;
        mocks.state.projectPath = '/A';
        delete mocks.state.activeFile;
        mocks.state.scenePaths = { intro: '/A/scenes/intro.zerith' };
        mocks.workbench.tabs = [];
        mocks.readDirectory.mockResolvedValue([]);
        mocks.readText.mockResolvedValue('# saved comment');
        mocks.document.mockReturnValue({ result: { success: true }, status: 'settled', text: '# saved comment' });
    });

    it.each(['/B', undefined])('does not restore A after switching to %s during its directory read', async (newPath) => {
        let complete!: (entries: FsDirectoryEntry[]) => void;
        mocks.readDirectory.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
        const refresh = executeExternalProjectTreeRefreshAction('/A');
        mocks.state.projectPath = newPath;
        mocks.state.projectGeneration += 1;
        complete([]);
        await refresh;
        expect(mocks.state.setProject).not.toHaveBeenCalled();
        expect(mocks.state.setProjectFiles).not.toHaveBeenCalled();
    });

    it('rejects an old session even after A has been reopened', async () => {
        let complete!: (entries: FsDirectoryEntry[]) => void;
        mocks.readDirectory.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }));
        const refresh = executeExternalProjectTreeRefreshAction('/A');
        mocks.state.projectGeneration += 2;
        complete([]);
        await refresh;
        expect(mocks.state.setProjectFiles).not.toHaveBeenCalled();
    });

    it('updates only the current session, with directories sorted first', async () => {
        const file = { isDirectory: false, isFile: true, isSymlink: false, name: 'a.txt' };
        const folder = { isDirectory: true, isFile: false, isSymlink: false, name: 'z' };
        mocks.readDirectory.mockResolvedValueOnce([file, folder]);
        await executeExternalProjectTreeRefreshAction('/A');
        expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([folder, file], false);
        expect(mocks.state.setProject).not.toHaveBeenCalled();
    });

    it('refreshes the file tree without restarting Preview for the exact settled Writer bytes', async () => {
        await executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        expect(mocks.readText).toHaveBeenCalledWith('/A/scenes/intro.zerith');
        expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([], true);
    });

    it.each(['pending', 'settled'])('keeps Preview when the first Save is reported during a %s newer draft', async status => {
        mocks.workbench.tabs = [writerTab('# saved comment', '# second edit')];
        mocks.document.mockReturnValue({ result: { success: true }, status, text: '# second edit' });
        await executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([], true);
    });

    it.each([
        ['# second edit', true],
        ['# saved comment', false],
    ])('re-reads disk after another Save and checks %s against the new baseline', async (disk, preservePreview) => {
        mocks.workbench.tabs = [writerTab('# saved comment', '# second edit')];
        let complete!: (text: string) => void;
        mocks.readText.mockReturnValueOnce(new Promise(resolve => { complete = resolve; })).mockResolvedValueOnce(disk);
        const refresh = executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        await Promise.resolve();
        mocks.workbench.tabs = [writerTab('# second edit', '# second edit')];
        mocks.document.mockReturnValue({ result: { success: true }, status: 'settled', text: '# second edit' });
        complete('# saved comment');
        await refresh;
        expect(mocks.readText).toHaveBeenCalledTimes(2);
        expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([], preservePreview);
    });

    it('refreshes Preview for an external write even when it matches the unsaved draft', async () => {
        mocks.workbench.tabs = [writerTab('# saved comment', '# second edit')];
        mocks.document.mockReturnValue({ result: { success: true }, status: 'settled', text: '# second edit' });
        mocks.readText.mockResolvedValueOnce('# second edit');
        await executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([], false);
    });

    it.each([
        ['an acknowledged Save', true, '# second edit', true],
        ['a failed Save', false, '# second edit', false],
        ['an external overwrite during acknowledgment', true, '# external', false],
    ] as const)('checks current disk and saved text again after %s', async (_case, acknowledged, disk, preservePreview) => {
        mocks.workbench.tabs = [writerTab('# saved comment', '# second edit')];
        mocks.readText.mockResolvedValueOnce('# second edit').mockResolvedValueOnce(disk);
        const finish = trackWriterSave(scene, '# second edit', () => true);
        try {
            const refresh = executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(mocks.readText).toHaveBeenCalledExactlyOnceWith(scene);
            expect(mocks.state.setProjectFiles).not.toHaveBeenCalled();
            if (acknowledged) mocks.workbench.tabs = [writerTab('# second edit', '# second edit')];
            finish(acknowledged);
            await refresh;
            expect(mocks.readText).toHaveBeenCalledTimes(acknowledged ? 2 : 1);
            expect(mocks.state.setProjectFiles).toHaveBeenCalledExactlyOnceWith([], preservePreview);
        } finally { finish(); }
    });

    it('does not trust an unacknowledged write after its Writer tab closes', async () => {
        mocks.workbench.tabs = [writerTab('# saved comment', '# second edit')];
        mocks.readText.mockResolvedValue('# second edit');
        mocks.document.mockReturnValue({ result: { success: true }, status: 'settled', text: '# second edit' });
        const finish = trackWriterSave(scene, '# second edit', () => mocks.workbench.tabs.length > 0);
        try {
            const refresh = executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(mocks.state.setProjectFiles).not.toHaveBeenCalled();
            mocks.workbench.tabs = [];
            finish();
            await refresh;
            expect(mocks.state.setProjectFiles).toHaveBeenCalledExactlyOnceWith([], false);
        } finally { finish(); }
    });

    it.each([
        [scene, '# other bytes', true],
        ['/A/scenes/other.zerith', '# second edit', true],
        [String.raw`/A/scenes\intro.zerith`, '# second edit', true],
        [scene, '# second edit', false],
    ] as const)('does not await an unrelated or retired Writer Save for %s with %s and ownership %s', async (path, text, current) => {
        mocks.workbench.tabs = [writerTab('# saved comment', '# second edit')];
        mocks.readText.mockResolvedValueOnce('# second edit');
        const finish = trackWriterSave(path, text, () => current);
        try {
            await executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
            expect(mocks.state.setProjectFiles).toHaveBeenCalledExactlyOnceWith([], false);
        } finally { finish(); }
    });

    it('does not publish the watcher result after reopening the project while awaiting acknowledgment', async () => {
        mocks.workbench.tabs = [writerTab('# saved comment', '# second edit')];
        mocks.readText.mockResolvedValueOnce('# second edit');
        const finish = trackWriterSave(scene, '# second edit', () => mocks.state.projectGeneration === 1);
        try {
            const refresh = executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
            await new Promise(resolve => setTimeout(resolve, 0));
            expect(mocks.state.setProjectFiles).not.toHaveBeenCalled();
            mocks.state.projectGeneration += 2;
            finish();
            await refresh;
            expect(mocks.readText).toHaveBeenCalledExactlyOnceWith(scene);
            expect(mocks.state.setProjectFiles).not.toHaveBeenCalled();
        } finally { finish(); }
    });

    it('preserves an active settled Writer scene that is open outside the manifest', async () => {
        mocks.state.activeFile = '/A/scenes/scratch.zerith';
        await executeExternalProjectTreeRefreshAction('/A', ['scenes/scratch.zerith']);
        expect(mocks.readText).toHaveBeenCalledWith('/A/scenes/scratch.zerith');
        expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([], true);
    });

    it.each(['/A/redirect/../scenes/intro.zerith', String.raw`/A/scenes\intro.zerith`])('does not treat a declared alias %s as the watched file', async (path) => {
        mocks.state.scenePaths = { intro: path };
        await executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        expect(mocks.readText).not.toHaveBeenCalled();
        expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([], false);
    });

    it.each([{ paths: undefined }, { paths: ['assets/portrait.webp', 'scenes/intro.zerith'] },
        { paths: ['scenes/../intro.zerith'] }, { paths: ['scenes/not-loaded.zerith'] }])(
        'retains the Preview refresh for unverified or mixed changes $paths', async ({ paths }) => {
            await executeExternalProjectTreeRefreshAction('/A', paths);
            expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([], false);
        },
    );

    it('retains the Preview refresh if disk disagrees with the latest Writer document or the read fails', async () => {
        mocks.readText.mockResolvedValueOnce('Externally changed');
        await executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        mocks.readText.mockRejectedValueOnce(new Error('Missing scene'));
        await executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        expect(mocks.state.setProjectFiles.mock.calls).toEqual([[[], false], [[], false]]);
    });

    it('checks the current draft after the disk read completes and cannot publish into a reopened project', async () => {
        let complete!: (text: string) => void;
        mocks.readText.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
        const refresh = executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        await Promise.resolve();
        mocks.document.mockReturnValueOnce({ status: 'pending' });
        complete('# saved comment');
        await refresh;
        expect(mocks.state.setProjectFiles).toHaveBeenCalledWith([], false);

        mocks.state.setProjectFiles.mockClear();
        mocks.readText.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
        const beforeReopen = executeExternalProjectTreeRefreshAction('/A', ['scenes/intro.zerith']);
        await Promise.resolve();
        mocks.state.projectGeneration += 2;
        complete('# saved comment');
        await beforeReopen;
        expect(mocks.state.setProjectFiles).not.toHaveBeenCalled();
    });
});
