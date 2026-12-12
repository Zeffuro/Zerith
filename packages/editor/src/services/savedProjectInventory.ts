import { fsReadDirectory } from './fs';

export const ASSET_REFACTOR_DIRECTORY = '.zerith-asset-refactor';

export function joinSavedProjectPath(directory: string, name: string): string {
    return `${directory.replaceAll(/[\\/]+$/gu, '')}/${name}`;
}

export async function* walkSavedProjectEntries(
    projectPath: string,
    readDirectory = fsReadDirectory,
    relativeDirectory = '',
): AsyncGenerator<{ isDirectory: boolean; isFile: boolean; path: string; relativePath: string }> {
    const directory = relativeDirectory ? joinSavedProjectPath(projectPath, relativeDirectory) : projectPath;
    for (const entry of await readDirectory(directory)) {
        if (['.dev_docs', '.git', 'node_modules'].includes(entry.name.toLowerCase())) continue;
        const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
        const path = joinSavedProjectPath(projectPath, relativePath);
        if (entry.name.toLowerCase() === ASSET_REFACTOR_DIRECTORY) {
            if (!entry.isDirectory || entry.isSymlink) throw new Error('Asset move recovery directory is invalid.');
            const transactionEntries = await readDirectory(path);
            if (transactionEntries.some(child => child.name.toLowerCase() === 'active')) {
                throw new Error('Recover the interrupted asset move before checking or exporting this project.');
            }
            continue;
        }
        if (entry.name.includes('\\')) throw new Error(`Cannot export a file or directory name containing a backslash: ${path}`);
        if (entry.isSymlink) throw new Error(`Cannot export symbolic link: ${path}`);
        yield { isDirectory: entry.isDirectory, isFile: entry.isFile, path, relativePath };
        if (entry.isDirectory) yield* walkSavedProjectEntries(projectPath, readDirectory, relativePath);
    }
}
