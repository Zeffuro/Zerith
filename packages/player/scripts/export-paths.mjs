import fs from 'node:fs';
import path from 'node:path';

import { assertReceiptPathAvailable } from '@zeffuro/zerith-core/utils/ReleaseReadiness';

function canonicalDestination(destination) {
    const absolute = path.resolve(destination);
    let ancestor = absolute;
    for (;;) {
        try {
            fs.lstatSync(ancestor);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            const parent = path.dirname(ancestor);
            if (parent === ancestor) throw error;
            ancestor = parent;
            continue;
        }
        return path.join(fs.realpathSync(ancestor), path.relative(ancestor, absolute));
    }
}

function overlaps(left, right) {
    const relative = path.relative(left, right);
    return !relative || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function assertExportPaths(gameDirectory, outputDirectory, zipFile) {
    const game = fs.realpathSync(gameDirectory);
    const output = canonicalDestination(outputDirectory);
    if (overlaps(game, output) || overlaps(output, game)) {
        throw new Error('Export output must be outside the project directory and cannot contain it.');
    }
    if (zipFile !== undefined) {
        const archive = canonicalDestination(zipFile);
        if (overlaps(game, archive) || overlaps(archive, game)
            || overlaps(output, archive) || overlaps(archive, output)) {
            throw new Error('Export ZIP must be outside the project and output directories and cannot contain either.');
        }
    }
}

export function* projectExportFiles(gameDirectory) {
    function* walk(directory) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            if (['.dev_docs', '.git', 'node_modules'].includes(entry.name.toLowerCase())) continue;
            const source = path.join(directory, entry.name);
            if (entry.name.toLowerCase() === '.zerith-asset-refactor') {
                if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error('Asset move recovery directory is invalid.');
                if (fs.readdirSync(source).some(name => name.toLowerCase() === 'active')) {
                    throw new Error('Recover the interrupted asset move before checking or exporting this project.');
                }
                continue;
            }
            if (entry.isSymbolicLink()) throw new Error(`Cannot export symbolic link: ${source}`);
            const relative = path.relative(gameDirectory, source).split(path.sep).join('/');
            assertReceiptPathAvailable(relative);
            if (entry.isDirectory()) {
                yield* walk(source);
            } else if (entry.isFile()) {
                if (relative === 'index.html' || relative === 'zerith.content.json' || relative.startsWith('zerith-player/')) {
                    throw new Error(`Project file conflicts with player output: ${relative}`);
                }
                yield { relative, source };
            }
        }
    }
    yield* walk(gameDirectory);
}

export function copyProjectPublicFiles(gameDirectory, outDirectory) {
    assertExportPaths(gameDirectory, outDirectory);
    const copiedFiles = [];
    for (const { relative, source } of projectExportFiles(gameDirectory)) {
        const output = path.join(outDirectory, relative);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.copyFileSync(source, output);
        copiedFiles.push(relative);
    }
    return copiedFiles;
}
