import type { Engine } from '../Engine';
import type { SaveState } from '../managers/SaveManager';

import { SchemaRegistry } from '../schemas';
import { BackgroundAssetMoveSchema, backgroundMoveImagePaths } from '../schemas/backgroundAssetMoveSchema';
import { sha256Bytes } from '../utils/sha256';
import { migrateBackgroundSave, saveUsesMovedBackground } from './backgroundSaveMigration';
import { jointRestoreParticipants } from './jointRestoreRegistry';
import { OwnedContentCatalog } from './ownedContent';

const assetByteLimit = 32 * 1024 * 1024;
const captureSources: OwnedContentCatalog['captureRestoreSources'] = Reflect.get(OwnedContentCatalog.prototype, 'captureRestoreSources');
const catalogEntries: OwnedContentCatalog['entries'] = Reflect.get(OwnedContentCatalog.prototype, 'entries');

export function prepareBackgroundSaveMigration(engine: Engine, input: SaveState, owns: () => boolean, signal: AbortSignal): Promise<SaveState> | undefined {
    const record = BackgroundAssetMoveSchema.safeParse(engine.manifest.backgroundAssetMove);
    if (!record.success || !saveUsesMovedBackground(input, record.data)) return;
    const adapters = jointRestoreParticipants(engine.scenes, engine.flow);
    const catalog = adapters.scene.catalog();
    if (!catalog) throw new Error('The project background move requires owned story content.');
    const move = record.data;
    const imagePaths = backgroundMoveImagePaths(move, engine.manifest.localization);
    if (!imagePaths) throw new Error('The saved background move has an invalid localized image mapping.');
    const flow = adapters.flow.capture(), scene = adapters.scene.capture();
    const sources = captureSources.call(catalog, move.scene);
    const scripts = catalogEntries.call(catalog, 'scene');
    if (move.version === 1 && scripts.length !== 1) throw new Error('Background save migration requires a single-scene project.');
    const revision = SchemaRegistry.revision;
    const updated = migrateBackgroundSave(input, move, new Map(scripts), sources.templates);
    if (!updated) return;
    const current = () => owns() && flow.current() && scene.current() && adapters.scene.catalog() === catalog
        && sources.current() && revision === SchemaRegistry.revision;
    const expectCurrent = () => {
        if (!current()) throw new Error('This save load was cancelled by a newer operation.');
    };
    expectCurrent();
    return (async () => {
        const path = await engine.assetResolver(move.to);
        expectCurrent();
        await confirmAsset(path, move.sha256, signal);
        expectCurrent();
        await engine.assets.preloadSceneAssets([{ assetUrl: move.to, type: 'background' }], {
            strict: true,
            validatePath: mapped => {
                expectCurrent();
                if (!imagePaths.has(mapped)) throw new Error('The background does not resolve to a declared project image.');
            },
        });
        expectCurrent();
        return updated;
    })();
}

async function confirmAsset(path: string, expected: string, signal: AbortSignal): Promise<void> {
    const response = await fetch(path, { redirect: 'error', signal });
    if (!response.ok || !response.body) throw new Error('The renamed background file could not be read.');
    const declaredLength = Number(response.headers.get('content-length'));
    if (declaredLength > assetByteLimit) {
        await response.body.cancel();
        throw new Error('The renamed background exceeds the 32 MiB migration limit.');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > assetByteLimit) {
                await reader.cancel();
                throw new Error('The renamed background exceeds the 32 MiB migration limit.');
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    signal.throwIfAborted();
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    const subtle = globalThis.crypto?.subtle;
    const actual = subtle
        ? Array.from(new Uint8Array(await subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
        : sha256Bytes(bytes);
    if (actual !== expected) throw new Error('The renamed background bytes do not match the project move record.');
}
