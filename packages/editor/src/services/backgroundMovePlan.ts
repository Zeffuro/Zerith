import type { BackgroundAssetMove } from '@zeffuro/zerith-core/types';

import { BackgroundAssetMoveSchema, backgroundAssetPathKey, backgroundMoveImagePaths, GameManifestSchema } from '@zeffuro/zerith-core/schemas';
import { indexJsonValues, parseSceneSource } from '@zeffuro/zerith-core/source';

import type { AssetRefactorPreview } from './assetRefactorPreview';

import { assetRefactorPathKey, toSavedSourcePath } from './assetRefactorOwnership';

export type AssetSourceHasher = (relativePath: string) => Promise<{ hash: string; size: number } | undefined>;

type BackgroundMovePlanRequest = {
    commandIndex: number;
    hashSource: AssetSourceHasher;
    manifest: unknown;
    manifestPath: string;
    manifestText: string;
    newAssetUrl: string;
    oldAssetUrl: string;
    sceneFile: AssetRefactorPreview['files'][number];
};
type MoveFile = AssetRefactorPreview['files'][number];

const maxAssetSize = 32 * 1024 * 1024;

export function isLocaleImagePath(path: readonly (number | string)[]): boolean {
    return path.length === 5 && path[0] === 'localization' && path[1] === 'profiles' && path[3] === 'images';
}

export async function planBackgroundMove(request: BackgroundMovePlanRequest) {
    const { commandIndex, hashSource, manifest, manifestPath, manifestText, newAssetUrl, oldAssetUrl, sceneFile } = request;
    const parsed = GameManifestSchema.safeParse(manifest);
    if (!parsed.success || Object.hasOwn(parsed.data, 'backgroundAssetMove') || newAssetUrl.includes(oldAssetUrl)) return;
    const candidate = backgroundRecord(parsed.data, sceneFile.relativePath, commandIndex, oldAssetUrl, newAssetUrl);
    if (!candidate) return;
    if (candidate.version === 1 && (Object.keys(parsed.data.scenes ?? {}).length !== 1 || (parsed.data.startScene ?? 'intro') !== candidate.scene)) return;

    const [edit] = sceneFile.edits;
    if (sceneFile.edits.length !== 1
        || !hasBackgroundToken(sceneFile.before, sceneFile.filePath, commandIndex, oldAssetUrl, edit.start, edit.before)
        || !hasBackgroundToken(sceneFile.after, sceneFile.filePath, commandIndex, newAssetUrl, edit.start, edit.after)) return;
    const keyRanges: ReturnType<typeof indexJsonValues> = [];
    const ranges = indexJsonValues(manifestText, manifestText.length - manifestText.trimStart().length, [], range => keyRanges.push(range));
    if (hasDuplicatePaths(ranges)) return;
    const destinationKey = backgroundAssetPathKey(newAssetUrl);
    if (Object.values(parsed.data.localization?.profiles ?? {}).some(profile =>
        Object.keys(profile.images ?? {}).some(key => backgroundAssetPathKey(key) === destinationKey))) return;
    const keys = keyRanges.filter(range => isLocaleImagePath(range.path) && range.path[4] === oldAssetUrl);
    const keyEdits = keys.map(({ end, start }) => ({ after: JSON.stringify(newAssetUrl), before: manifestText.slice(start, end), end, start }));
    const updated = applyEdits(manifestText, keyEdits);
    const localization = GameManifestSchema.parse(JSON.parse(updated)).localization;
    if (!backgroundMoveImagePaths(candidate, localization)) return;

    const sha256 = await sourceHash(hashSource, oldAssetUrl);
    if (!sha256) return;
    const move = { ...candidate, sha256 };
    const edits = [...keyEdits, appendRecord(manifestText, ranges, move)];
    return { file: { after: applyEdits(manifestText, edits), before: manifestText, edits, filePath: manifestPath, relativePath: 'game.json' }, move };
}

export async function planLocalizedBackgroundMove(request: {
    assetUrl: string;
    commandIndex: number;
    hashSource: AssetSourceHasher;
    manifestFile: MoveFile;
    newAssetUrl: string;
    oldAssetUrl: string;
    sceneFile: { path: string; relativePath: string; start: number; text: string; token: string };
}) {
    const { assetUrl, commandIndex, hashSource, manifestFile, newAssetUrl, oldAssetUrl, sceneFile } = request;
    const manifest = GameManifestSchema.safeParse(JSON.parse(manifestFile.after));
    if (!manifest.success || !backgroundRecord(manifest.data, sceneFile.relativePath, commandIndex, oldAssetUrl, newAssetUrl)
        || !hasBackgroundToken(sceneFile.text, sceneFile.path, commandIndex, assetUrl, sceneFile.start, sceneFile.token)) return;
    const recorded = manifest.data.backgroundAssetMove;
    if (recorded && !backgroundMoveImagePaths(recorded, manifest.data.localization)) return;
    return sourceHash(hashSource, oldAssetUrl);
}

function appendRecord(before: string, ranges: ReturnType<typeof indexJsonValues>, move: BackgroundAssetMove) {
    const members = ranges.filter(range => range.path.length === 1);
    const last = members.at(-1)!;
    const gap = before.slice(members.at(-2)?.end ?? ranges[0].start + 1, last.start);
    const prefix = /^(?:[ \t\r\n]*,)?([ \t\r\n]*)"/u.exec(gap)![1];
    const separator = /([\t ]*:[\t ]*)$/u.exec(gap)?.[1] ?? ': ';
    const line = /(\r\n|[\r\n])([\t ]*)$/u.exec(prefix);
    const indent = line?.[2] ?? '';
    const value = JSON.stringify(move, undefined, indent).replaceAll('\n', `${line?.[1] ?? '\n'}${indent}`);
    const inserted = `,${prefix}"backgroundAssetMove"${separator}${value}`;
    return { after: inserted, before: '', end: last.end, start: last.end };
}

function applyEdits(before: string, edits: MoveFile['edits']): string {
    return edits.reduceRight((text, edit) => text.slice(0, edit.start) + edit.after + text.slice(edit.end), before);
}

function backgroundRecord(manifest: ReturnType<typeof GameManifestSchema.parse>, file: string, commandIndex: number, from: string, to: string) {
    const scenes = Object.entries(manifest.scenes ?? {});
    const [scene] = scenes.find(([, source]) => typeof source === 'string' && toSavedSourcePath(source) === file) ?? [];
    if (!scene) return;
    const candidate = BackgroundAssetMoveSchema.safeParse({ commandIndex, from, scene, sha256: '0'.repeat(64), to, version: commandIndex === 0 ? 1 : 2 });
    return candidate.success ? candidate.data : undefined;
}

function hasBackgroundToken(text: string, filePath: string, commandIndex: number, assetUrl: string, start: number, token: string): boolean {
    const writer = parseSceneSource(text, { format: 'zerith', path: filePath });
    if (!writer.success) return false;
    const command = writer.scene.commands[commandIndex];
    if (command?.type !== 'background' || command.assetUrl !== assetUrl) return false;
    const fields = writer.document.mappings.filter(mapping => mapping.kind !== 'command' && mapping.path[0] === commandIndex);
    if (hasDuplicatePaths(fields)) return false;
    const asset = fields.find(mapping => mapping.path.length === 2 && mapping.path[1] === 'assetUrl');
    return asset?.encoding === 'json' && asset.span.start.offset === start && asset.span.end.offset === start + token.length
        && text.slice(start, asset.span.end.offset) === token;
}

function hasDuplicatePaths(ranges: readonly { path: (number | string)[] }[]): boolean {
    return new Set(ranges.map(range => assetRefactorPathKey(range.path))).size !== ranges.length;
}

async function sourceHash(hashSource: AssetSourceHasher, assetUrl: string): Promise<string | undefined> {
    const asset = await hashSource(assetUrl.slice(1));
    if (asset && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= maxAssetSize && /^[a-f0-9]{64}$/u.test(asset.hash)) return asset.hash;
}
