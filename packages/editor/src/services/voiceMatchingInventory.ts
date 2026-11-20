import type { VoiceConvention, VoiceSourceUnit } from '@zeffuro/zerith-core/source';

import { VoiceMatchingSchema } from '@zeffuro/zerith-core/schemas';

import { fsReadDirectory } from './fs';

const maxDirectories = 1024;
const maxEntries = 50_000;

export async function readVoiceMatchingInventory(
    projectPath: string,
    config: VoiceConvention,
    units: readonly VoiceSourceUnit[],
    readDirectory = fsReadDirectory,
    owns = () => true,
): Promise<readonly string[] | undefined> {
    const parsed = VoiceMatchingSchema.safeParse(config);
    if (!parsed.success) return;
    const { directory } = parsed.data;
    const namespaces = new Set(units.map(unit => portableKey(unit.namespace ?? `${unit.kind}.${unit.name}`)));
    if (namespaces.size === 0) return [];
    const root = projectPath.replace(/[\\/]+$/u, '');
    let remaining = maxEntries;
    let reads = 0;
    const read = async (folder: string) => {
        if (!owns() || ++reads > maxDirectories) throw new Error('Voice inventory expired.');
        const entries = await readDirectory(folder ? `${root}/${folder}` : root);
        if (!owns() || (remaining -= entries.length) < 0) throw new Error('Voice inventory expired.');
        return entries.filter(entry => isPathSegment(entry.name));
    };

    const paths: string[] = [];
    const children = async (folder: string, accepts: (name: string) => boolean) => {
        const directories: string[] = [];
        for (const entry of await read(folder)) {
            if (entry.isSymlink || !accepts(entry.name)) continue;
            const path = folder ? `${folder}/${entry.name}` : entry.name;
            if (entry.isDirectory) directories.push(path);
            else if (entry.isFile) paths.push(path);
        }
        return directories;
    };

    try {
        let folders = [''];
        for (const segment of directory.split('/')) {
            const folded = portableKey(segment), next: string[] = [];
            for (const folder of folders) next.push(...await children(folder, name => portableKey(name) === folded));
            folders = next;
        }
        const pending: string[] = [];
        for (const folder of folders) pending.push(...await children(folder, name => namespaces.has(portableKey(name))));
        while (pending.length > 0) pending.push(...await children(pending.pop()!, () => true));
        return owns() ? Object.freeze(paths.toSorted()) : undefined;
    } catch { return; }
}

function isPathSegment(name: string): boolean {
    return !!name && name !== '.' && name !== '..' && !/[\\/]/u.test(name) && !/^(?:\.dev_docs|\.git|node_modules)$/iu.test(name);
}

function portableKey(value: string): string {
    return value.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC');
}
