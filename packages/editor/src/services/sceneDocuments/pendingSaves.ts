import { normalizePathForComparison } from '../../utils/pathComparison';

type WriterSave = { content: string; current: () => boolean; key: string; settled: Promise<boolean> };

const pendingSaves = new Set<WriterSave>();

export function matchingWriterSave(path: string, content: string): Promise<boolean> | undefined {
    const key = writerSaveKey(path);
    for (const save of pendingSaves) {
        if (save.key === key && save.content === content && save.current()) return save.settled;
    }
}

export function trackWriterSave(path: string, content: string, current: () => boolean): (acknowledged?: boolean) => void {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const save = { content, current, key: writerSaveKey(path), settled: promise };
    pendingSaves.add(save);
    return (acknowledged = false) => {
        pendingSaves.delete(save);
        resolve(acknowledged);
    };
}

function writerSaveKey(path: string): string {
    return /^(?:[a-z]:[\\/]|\\\\)/iu.test(path) ? normalizePathForComparison(path, true) : path;
}
