import type { BackgroundAssetMove } from '@zeffuro/zerith-core/types';

import { backgroundAssetPathKey, SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { ReferenceLocation } from './referenceScanner/types';

import { sanitizeFileName } from '../utils/sanitizeFileName';
import { isRecord } from '../utils/typeGuards';
import { indexAssetRefactorStrings, previewAssetRefactorEdits } from './assetRefactorEdits';
import { assetRefactorPathKey, collectOwnedAssetPaths, createAssetPathOwners } from './assetRefactorOwnership';
import { normalizeAssetReferenceForFile } from './assetReferenceRewrite';
import { type AssetSourceHasher, isLocaleImagePath, planBackgroundMove, planLocalizedBackgroundMove } from './backgroundMovePlan';
import { fsReadDirectory, fsReadTextFile } from './fs';
import { normalizeAssetReference } from './referenceScanner/assets';
import { localeResourceReferences } from './referenceScanner/localeResources';
import { walkSavedProjectEntries } from './savedProjectInventory';
import { parseSceneText } from './sceneDocuments/reader';

export type AssetRefactorPreview = {
    backgroundMove?: BackgroundAssetMove;
    buttonArtOnly: boolean;
    files: ({ relativePath: string } & ReturnType<typeof previewAssetRefactorEdits>)[];
    inputs: { content: string; path: string }[];
    localizedBackgroundSha256?: string;
    newAssetUrl: string;
    oldAssetUrl: string;
    referenceCount: number;
};

type PreviewRequest = {
    hashSource?: AssetSourceHasher;
    isCurrent?: () => boolean;
    newAssetUrl: string;
    oldAssetUrl: string;
    projectPath: string;
};

const defaults = { readDirectory: fsReadDirectory, readText: fsReadTextFile };

export async function prepareAssetRefactorPreview(request: PreviewRequest, dependencies = defaults): Promise<AssetRefactorPreview> {
    const { hashSource, newAssetUrl, oldAssetUrl, projectPath } = request;
    const oldPath = safeAssetPath(oldAssetUrl);
    const oldPathKey = backgroundAssetPathKey(oldAssetUrl);
    const mentionsOldPath = (value: string) => value.includes(oldAssetUrl) || (oldPathKey !== undefined && backgroundAssetPathKey(value) === oldPathKey);
    const newPath = safeAssetPath(newAssetUrl);
    if (fold(oldPath) === fold(newPath)) throw new Error('Enter a different asset path. Case-only renames are ambiguous.');
    if (extension(oldPath) !== extension(newPath)) throw new Error('Keep the original file extension.');
    if (oldPath === 'assets/.zerith-library.json' || (/\.(?:json|zerith)$/iu.test(oldPath) && parentPath(oldPath) !== parentPath(newPath))) {
        throw new Error('Preview cannot verify directory-dependent references when moving this project document.');
    }
    const revision = SchemaRegistry.revision;
    const assertCurrent = () => {
        if (request.isCurrent?.() === false || revision !== SchemaRegistry.revision) {
            throw new Error('The project or its drafts changed during preview. Save changes and try again.');
        }
    };
    assertCurrent();
    const inventory = async () => {
        const entries = new Map<string, { isDirectory: boolean; isFile: boolean; path: string }>();
        for await (const entry of walkSavedProjectEntries(projectPath, dependencies.readDirectory)) {
            assertCurrent();
            entries.set(entry.relativePath, entry);
        }
        return entries;
    };
    const entries = await inventory();
    if (!entries.get(oldPath)?.isFile) throw new Error(`Asset file is missing. ${oldAssetUrl}`);
    if ([...entries.keys()].some(path => fold(path) === fold(newPath))) throw new Error(`The destination already exists. ${newAssetUrl}`);
    if (!entries.get(parentPath(newPath))?.isDirectory) throw new Error('The destination directory must already exist.');
    if (!entries.get('game.json')?.isFile) throw new Error('Saved game.json is missing.');
    const snapshots = new Map<string, string>();
    const read = async (path: string) => {
        const saved = snapshots.get(path);
        if (saved !== undefined) return saved;
        const text = await dependencies.readText(path);
        assertCurrent();
        snapshots.set(path, text);
        return text;
    };

    const manifestPath = entries.get('game.json')!.path;
    const manifestText = await read(manifestPath);
    const manifest: unknown = JSON.parse(manifestText);
    if (!isRecord(manifest) || !isRecord(manifest.scenes)) throw new Error('Saved game.json needs a scene map.');
    if (hasPlugins(manifest)) throw new Error('Asset preview is unavailable for projects that declare runtime plugins.');
    const imageReferences = localeResourceReferences(manifest).filter(reference => isLocaleImagePath(reference.path));
    const allowedKeys = new Set(imageReferences.filter(reference => reference.path[4] === oldAssetUrl).map(reference => assetRefactorPathKey(reference.path)));
    const localizedValues = imageReferences.filter(reference => reference.url === oldAssetUrl);
    const variantKeys = new Set(localizedValues.map(reference => String(reference.path[4])));
    const baseUrl = variantKeys.size === 1 ? [...variantKeys][0] : oldAssetUrl;
    const baseKey = backgroundAssetPathKey(baseUrl);
    const mentionsBackground = (value: string) => value.includes(baseUrl) || (baseKey !== undefined && backgroundAssetPathKey(value) === baseKey);
    if (isRecord(manifest.voiceMatching)) {
        const directory = manifest.voiceMatching.directory;
        if (typeof directory !== 'string') throw new Error('Fix automatic voice matching before previewing asset changes.');
        const prefix = normalizeAssetReference(directory)?.replace(/\/$/u, '');
        if (!prefix || [oldAssetUrl, newAssetUrl].some(url => url.toLowerCase().startsWith(`${prefix.toLowerCase()}/`))) {
            throw new Error('Automatic voice matching can depend on this filename.');
        }
    }
    const owners = createAssetPathOwners(manifest);
    for (const path of owners.keys()) {
        if (!entries.get(path)?.isFile || !/\.(?:json|zerith)$/iu.test(path)) throw new Error(`Cannot verify saved project source. ${path}`);
    }

    const files: AssetRefactorPreview['files'] = [];
    let backgroundCommand: { index: number; path: string; relativePath: string; start: number; text: string; token: string } | undefined;
    let otherStoryUse = false;
    for (const [relative, entry] of [...entries].toSorted(([left], [right]) => left.localeCompare(right))) {
        if (!entry.isFile || !/\.(?:json|zerith)$/iu.test(relative)) continue;
        const filePath = entry.path;
        const text = await read(filePath);
        try {
            const document: unknown = /\.zerith$/iu.test(relative) ? parseSceneText(filePath, text).commands : JSON.parse(text);
            assertNoAssetKeys(document, filePath, projectPath, oldAssetUrl, hashSource && relative === 'game.json' ? allowedKeys : undefined);
            const fileOwners = owners.get(relative) ?? [];
            const supported = collectOwnedAssetPaths(relative, document, fileOwners);
            const writerCommands: undefined | unknown[] = hashSource && /\.zerith$/iu.test(relative)
                && fileOwners.length === 1 && fileOwners[0].kind === 'scene' && Array.isArray(document) ? document : undefined;
            const storyOwners = hashSource ? fileOwners.filter(owner => owner.kind === 'scene' || owner.kind === 'macros') : [];
            for (const owner of storyOwners) {
                if (owner.kind !== 'macros') continue;
                const macros = owner.root.length === 0 ? document : (isRecord(document) ? document.macros : undefined);
                if (!isRecord(macros)) continue;
                otherStoryUse ||= Object.keys(macros).some(name => !name.startsWith('$') && mentionsBackground(name));
            }
            const references: ReferenceLocation[] = [];
            for (const leaf of indexAssetRefactorStrings(filePath, text)) {
                const key = assetRefactorPathKey(leaf.path);
                const [index, field] = leaf.path;
                const command = typeof index === 'number' && leaf.path.length === 2 && field === 'assetUrl'
                    ? writerCommands?.[index] : undefined;
                if (typeof index === 'number' && leaf.value === baseUrl && isRecord(command)
                    && command.type === 'background' && command.assetUrl === baseUrl) {
                    if (backgroundCommand) otherStoryUse = true;
                    backgroundCommand = { index, path: filePath, relativePath: relative, start: leaf.start, text, token: text.slice(leaf.start, leaf.end) };
                } else if (storyOwners.some(owner => owner.root.every((part, index) => leaf.path[index] === part))
                    && (mentionsBackground(leaf.value) || mentionsOldPath(leaf.value))) {
                    otherStoryUse = true;
                }
                const descriptorSource = relative.startsWith('assets/') && relative.endsWith('.sheet.json') && key === '["source"]';
                const descriptorReference = descriptorSource || (relative.startsWith('assets/') && key === '["meta","image"]');
                const relativeAsset = descriptorReference ? resolveLocalPath(leaf.value, `/${relative}`) : undefined;
                const exact = normalizeAssetReferenceForFile(leaf.value, { filePath, projectPath }) === oldAssetUrl
                    && (!descriptorReference || relativeAsset === oldAssetUrl);
                if (!exact && (!relativeAsset || fold(relativeAsset) !== fold(oldAssetUrl))
                    && !couldReferTo(leaf.value, filePath, projectPath, oldAssetUrl)) continue;
                if (!exact || !supported.has(key) || (!descriptorSource && !explicitAssetPath(leaf.value)) || relative === oldPath) {
                    throw new Error(`Cannot verify ownership of asset reference at ${assetRefactorPathKey(leaf.path)}.`);
                }
                references.push({ commandType: 'asset', filePath, path: leaf.path, sceneName: relative });
            }
            if (references.length > 0) files.push({ ...previewAssetRefactorEdits({ filePath, newAssetUrl, oldAssetUrl, projectPath, references, text }), relativePath: relative });
        } catch (error) {
            throw new Error(`${relative} — ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
    }
    const valueReferences = files.reduce((total, file) => total + file.edits.length, 0);
    const referenceCount = valueReferences + allowedKeys.size;
    const buttonArtOnly = referenceCount > 0 && files.length === 1 && files[0].relativePath === 'engine.config.json'
        && !owners.has('engine.config.json');
    const canMoveBackground = !otherStoryUse && ![...entries.keys()].some(path => path !== oldPath && fold(path) === fold(oldPath));
    const background = hashSource && backgroundCommand && canMoveBackground && valueReferences === 1 && files[0]?.relativePath === backgroundCommand.relativePath
        ? await planBackgroundMove({ commandIndex: backgroundCommand.index, hashSource, manifest, manifestPath, manifestText,
            newAssetUrl, oldAssetUrl, sceneFile: files[0] })
        : undefined;
    const localizedBackgroundSha256 = hashSource && backgroundCommand && canMoveBackground && variantKeys.size === 1
        && allowedKeys.size === 0 && valueReferences === localizedValues.length && files.length === 1 && files[0].relativePath === 'game.json'
        ? await planLocalizedBackgroundMove({ assetUrl: baseUrl, commandIndex: backgroundCommand.index, hashSource, manifestFile: files[0],
            newAssetUrl, oldAssetUrl, sceneFile: backgroundCommand })
        : undefined;
    if (allowedKeys.size > 0 && !background) throw new Error('Cannot safely move the saved localization image keys for this background.');
    if (background) files.push(background.file);
    assertCurrent();
    for (const [filePath, text] of snapshots) {
        if (await dependencies.readText(filePath) !== text) throw new Error(`Saved source changed during preview. ${filePath}`);
        assertCurrent();
    }
    const currentEntries = await inventory();
    if (entries.size !== currentEntries.size || [...entries].some(([path, entry]) => {
        const current = currentEntries.get(path);
        return current?.isFile !== entry.isFile || current.isDirectory !== entry.isDirectory;
    })) throw new Error('Saved project inventory changed during preview. Try again.');
    assertCurrent();
    const inputs = [...entries].flatMap(([path, entry]) => {
        const content = snapshots.get(entry.path);
        return content === undefined ? [] : [{ content, path }];
    }).toSorted((left, right) => left.path.localeCompare(right.path));
    return { ...(background && { backgroundMove: background.move }), buttonArtOnly, files, inputs,
        ...(localizedBackgroundSha256 && { localizedBackgroundSha256 }), newAssetUrl, oldAssetUrl, referenceCount };
}

function assertNoAssetKeys(document: unknown, filePath: string, projectPath: string, oldAssetUrl: string, allowed?: ReadonlySet<string>): void {
    const pending: { path: (number | string)[]; value: unknown }[] = [{ path: [], value: document }];
    while (pending.length > 0) {
        const { path, value } = pending.pop()!;
        if (Array.isArray(value)) {
            for (const [index, child] of value.entries()) pending.push({ path: [...path, index], value: child });
        } else if (isRecord(value)) {
            for (const [key, child] of Object.entries(value)) {
                const childPath = [...path, key];
                if (couldReferTo(key, filePath, projectPath, oldAssetUrl) && !allowed?.has(assetRefactorPathKey(childPath))) {
                    throw new Error(`A saved object uses this asset path as a key. ${key}`);
                }
                pending.push({ path: childPath, value: child });
            }
        }
    }
}

function couldReferTo(value: string, filePath: string, projectPath: string, oldAssetUrl: string): boolean {
    const base = value.split(/[?#]/u, 1)[0];
    let decoded = base;
    try { decoded = decodeURIComponent(base); } catch { /* Keep the original spelling. */ }
    const target = fold(oldAssetUrl);
    return [normalizeAssetReference(decoded), normalizeAssetReferenceForFile(decoded, { filePath, projectPath })]
        .some(candidate => {
            if (!candidate) return false;
            const path = resolveLocalPath(candidate, '/');
            return path !== undefined && fold(path) === target;
        });
}

function explicitAssetPath(value: string): boolean {
    return /^\/?assets\//u.test(value.trim().replaceAll('\\', '/'));
}

function extension(path: string): string {
    return /\.[^./]+$/u.exec(path)?.[0].toLowerCase() ?? '';
}

function fold(path: string): string {
    return path.normalize().toLowerCase();
}

function hasPlugins(manifest: Record<string, unknown>): boolean {
    return [manifest.plugins, manifest.runtimePlugins].some(value => value && (typeof value !== 'object' || Object.keys(value).length > 0));
}

function parentPath(path: string): string {
    return path.slice(0, path.lastIndexOf('/'));
}

function resolveLocalPath(path: string, base: string): string | undefined {
    const origin = 'https://zerith.invalid';
    try {
        const url = new URL(path, `${origin}${base}`);
        return url.origin === origin ? decodeURIComponent(url.pathname) : undefined;
    } catch {
        return undefined;
    }
}

function safeAssetPath(url: string): string {
    const segments = url.split('/').slice(1);
    if (!url.startsWith('/assets/') || segments.some(part => !part || /[%#]/u.test(part) || sanitizeFileName(part) !== part)) {
        throw new Error('Enter a valid project path beginning with /assets/.');
    }
    return segments.join('/');
}
