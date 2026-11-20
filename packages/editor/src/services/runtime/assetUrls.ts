import type { AssetResolver } from '@zeffuro/zerith-core';

import { fsReadBinaryFile } from '../fs';
import { isTauriRuntime } from './runtimeEnvironment';

type ObjectUrlEntry = {
    paths: Set<string>;
    refCount: number;
    revokeOnRelease: boolean;
    url: string;
};

type PendingObjectUrl = {
    owners: number;
    promise: Promise<ObjectUrlEntry>;
};

let tauriCoreApiPromise: Promise<typeof import('@tauri-apps/api/core')> | undefined;

const objectUrlEntriesByPath = new Map<string, ObjectUrlEntry>();
const objectUrlEntriesByUrl = new Map<string, ObjectUrlEntry>();

export function createIsolatedProjectAssetResolver(projectPath: string): { dispose: () => void; resolve: AssetResolver } {
    const loaded = new Map<string, Promise<string>>();
    const objectUrls = new Set<string>();
    let disposed = false;
    const ensureCurrent = () => { if (disposed) throw new Error('The isolated asset check closed.'); };

    return {
        dispose: () => {
            disposed = true;
            loaded.clear();
            for (const url of objectUrls) URL.revokeObjectURL(url);
            objectUrls.clear();
        },
        resolve: async assetUrl => {
            ensureCurrent();
            const path = projectAssetPath(assetUrl, projectPath);
            let result = loaded.get(path);
            if (!result) {
                result = fsReadBinaryFile(path).then(bytes => {
                    ensureCurrent();
                    const blob = assetBlob(bytes, path);
                    if (shouldUseDataUrl(blob.type)) return blobToDataUrl(blob);
                    const url = URL.createObjectURL(blob);
                    objectUrls.add(url);
                    return url;
                });
                loaded.set(path, result);
            }
            const url = await result;
            ensureCurrent();
            return url;
        },
    };
}

export function createProjectAssetResolver(projectPath: string): { dispose: () => void; resolve: AssetResolver } {
    const resolvedUrls: string[] = [];
    const pendingObjectUrlsByPath = new Map<string, PendingObjectUrl>();
    let disposed = false;

    return {
        dispose: () => {
            disposed = true;
            pendingObjectUrlsByPath.clear();
            for (const url of resolvedUrls) {
                releaseEditorAssetUrl(url);
            }
            resolvedUrls.length = 0;
        },
        resolve: async (assetUrl: string) => {
            const resolvedUrl = await resolveAssetUrl(projectAssetPath(assetUrl, projectPath), pendingObjectUrlsByPath);
            if (disposed) {
                releaseEditorAssetUrl(resolvedUrl);
                return resolvedUrl;
            }
            resolvedUrls.push(resolvedUrl);
            return resolvedUrl;
        },
    };
}

export function releaseEditorAssetUrl(url: string): void {
    const entry = objectUrlEntriesByUrl.get(url);
    if (!entry) return;

    entry.refCount -= 1;
    if (entry.refCount > 0) return;

    if (entry.revokeOnRelease) {
        URL.revokeObjectURL(entry.url);
    }
    for (const path of entry.paths) objectUrlEntriesByPath.delete(path);
    objectUrlEntriesByUrl.delete(entry.url);
}

export async function resolveEditorAssetUrl(path: string): Promise<string> {
    return resolveAssetUrl(path);
}

export async function resolveProjectAssetUrl(assetUrl: string, projectPath: string): Promise<string> {
    return resolveEditorAssetUrl(projectAssetPath(assetUrl, projectPath));
}

function assetBlob(bytes: Uint8Array, path: string): Blob {
    const blobBytes = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return new Blob([blobBytes], { type: inferMimeType(path) });
}

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener('load', () => {
            resolve(typeof reader.result === 'string' ? reader.result : '');
        });
        reader.addEventListener('error', () => {
            reject(reader.error ?? new Error('Failed to convert asset to data URL.'));
        });
        reader.readAsDataURL(blob);
    });
}

async function createEditorAssetUrl(path: string, pendingOwners: () => number): Promise<ObjectUrlEntry> {
    const bytes = await fsReadBinaryFile(path);
    const publishedEntry = objectUrlEntriesByPath.get(path);
    if (publishedEntry) {
        publishedEntry.refCount += pendingOwners();
        return publishedEntry;
    }
    const blob = assetBlob(bytes, path);
    const useDataUrl = shouldUseDataUrl(blob.type);
    const url = useDataUrl
        ? await blobToDataUrl(blob)
        : URL.createObjectURL(blob);
    const entry = objectUrlEntriesByPath.get(path) ?? objectUrlEntriesByUrl.get(url)
        ?? { paths: new Set<string>(), refCount: 0, revokeOnRelease: !useDataUrl, url };
    entry.refCount += pendingOwners();
    entry.paths.add(path);
    objectUrlEntriesByPath.set(path, entry);
    objectUrlEntriesByUrl.set(entry.url, entry);
    return entry;
}

function decodeLocalAssetPath(assetUrl: string): string {
    try {
        return decodeURIComponent(assetUrl);
    } catch {
        return assetUrl;
    }
}

async function getTauriCoreApi(): Promise<typeof import('@tauri-apps/api/core')> {
    tauriCoreApiPromise ??= import('@tauri-apps/api/core');
    return tauriCoreApiPromise;
}

function inferMimeType(path: string): string {
    const extension = path.slice(Math.max(0, path.lastIndexOf('.') + 1)).toLowerCase();
    switch (extension) {
        case 'avif': {
            return 'image/avif';
        }
        case 'gif': {
            return 'image/gif';
        }
        case 'jpeg': {
            return 'image/jpeg';
        }
        case 'jpg': {
            return 'image/jpeg';
        }
        case 'json': {
            return 'application/json';
        }
        case 'mp3': {
            return 'audio/mpeg';
        }
        case 'ogg': {
            return 'audio/ogg';
        }
        case 'otf': {
            return 'font/otf';
        }
        case 'png': {
            return 'image/png';
        }
        case 'svg': {
            return 'image/svg+xml';
        }
        case 'ttf': {
            return 'font/ttf';
        }
        case 'wav': {
            return 'audio/wav';
        }
        case 'webm': {
            return 'audio/webm';
        }
        case 'webp': {
            return 'image/webp';
        }
        case 'woff': {
            return 'font/woff';
        }
        case 'woff2': {
            return 'font/woff2';
        }
        default: {
            return 'application/octet-stream';
        }
    }
}

function isAbsoluteDesktopPath(path: string): boolean {
    return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\');
}

function isExternallyLoadableAssetUrl(url: string): boolean {
    return /^(?:[a-z][a-z+.-]*:)?\/\//i.test(url)
        || /^(?:asset|blob|data|file):/i.test(url);
}

function projectAssetPath(assetUrl: string, projectPath: string): string {
    if (isExternallyLoadableAssetUrl(assetUrl)) {
        return assetUrl;
    }

    const decodedAssetUrl = decodeLocalAssetPath(assetUrl);
    if (isAbsoluteDesktopPath(decodedAssetUrl)) {
        return decodedAssetUrl;
    }

    if (decodedAssetUrl === projectPath || decodedAssetUrl.startsWith(`${projectPath}/`)) {
        return decodedAssetUrl;
    }

    const slashPrefixedPath = decodedAssetUrl.startsWith('/') ? decodedAssetUrl : `/${decodedAssetUrl}`;
    return `${projectPath}${slashPrefixedPath}`;
}

async function resolveAssetUrl(path: string, pendingByPath?: Map<string, PendingObjectUrl>): Promise<string> {
    if (isExternallyLoadableAssetUrl(path)) {
        return path;
    }

    if (isTauriRuntime()) {
        const { convertFileSrc } = await getTauriCoreApi();
        return convertFileSrc(path);
    }

    const existingEntry = objectUrlEntriesByPath.get(path);
    if (existingEntry) {
        existingEntry.refCount += 1;
        return existingEntry.url;
    }

    // Pending reads belong to one runtime lifetime; a successor must not await retired work.
    if (!pendingByPath) {
        const entry = await createEditorAssetUrl(path, () => 1);
        return entry.url;
    }

    let pending = pendingByPath.get(path);
    if (pending) {
        pending.owners += 1;
    } else {
        const request: PendingObjectUrl = {
            owners: 1,
            promise: createEditorAssetUrl(path, () => request.owners).finally(() => {
                if (pendingByPath.get(path) === request) pendingByPath.delete(path);
            }),
        };
        pendingByPath.set(path, request);
        pending = request;
    }
    const entry = await pending.promise;
    return entry.url;
}

function shouldUseDataUrl(mimeType: string): boolean {
    return mimeType === 'application/json'
        || mimeType.startsWith('font/')
        || mimeType.startsWith('image/');
}
