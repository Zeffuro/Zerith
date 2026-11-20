import type { Texture } from 'pixi.js';

import type { Engine } from '../Engine';
import type { SpriteState } from '../handlers/sprite/types';
import type { EvidenceItem } from '../managers/EvidenceManager';
import type { CharacterDefinition, SystemState } from '../types';

import { SpriteTextureResolver } from '../handlers/sprite/SpriteTextureResolver';
import { SpriteHandler } from '../handlers/SpriteHandler';
import { SpritesheetManager } from '../managers/SpritesheetManager';
import { captureAssetResourceBindings } from './assetResourceBindings';
import { captureRestoreFields, captureRestorePrototype } from './jointRestoreGuards';
import { captureJointFlowHandlers } from './jointRestoreRegistry';
import { ownNarrativeValue } from './narrativeRestoreData';
import { assertReproducerAssetPath } from './reproducerValidation';

type SpriteImages = { atlas?: string; frames: readonly string[] };
type SpriteReference = { id: string } & Pick<SpriteState, 'animation' | 'animationFrame' | 'pose'>;
const maxImageReferences = 50_000;
const spritePrototypeCurrent = captureRestorePrototype(SpriteHandler.prototype);
const texturePrototypeCurrent = captureRestorePrototype(SpriteTextureResolver.prototype);
const sheetPrototypeCurrent = captureRestorePrototype(SpritesheetManager.prototype);
const findCharacter = Reflect.get<SpriteTextureResolver, 'findCharacter'>(SpriteTextureResolver.prototype, 'findCharacter');

export function captureReproducerImageAssets(engine: Engine, system: SystemState, items: readonly EvidenceItem[]): { current: () => boolean; paths: readonly string[] } {
    const paths = new Set<string>();
    const addPath = (path: string) => {
        assertReproducerAssetPath(path);
        paths.add(path);
        if (paths.size > maxImageReferences) throw new Error('Preview snapshot image references exceed their limit.');
    };
    if (system.dialogue?.portraitUrl) addPath(system.dialogue.portraitUrl);
    for (const { imageUrl } of items) if (imageUrl) addPath(imageUrl);
    const references: SpriteReference[] = [];
    for (const [id, { animation, animationFrame, assetUrl, pose }] of Object.entries(system.sprites)) {
        if (assetUrl) addPath(assetUrl);
        if (!assetUrl && !pose) throw new Error('Preview snapshot sprite is missing its image or pose.');
        if (pose || animation || animationFrame !== undefined) references.push({ animation, animationFrame, id, pose });
    }
    if (references.length === 0) return { current: () => true, paths: Object.freeze([...paths]) };
    if (references.length > maxImageReferences) throw new Error('Preview snapshot sprite references exceed their limit.');

    const { flow, spritesheets } = engine;
    const getHandler = () => captureJointFlowHandlers(flow).find(([type]) => type === 'sprite')?.[1];
    const handler = getHandler();
    if (!handler || !spritePrototypeCurrent(handler)) throw new Error('Native preview snapshot sprite handler is unavailable.');
    const resolver = ownNarrativeValue(handler, 'textureResolver');
    if (!(resolver instanceof SpriteTextureResolver) || !texturePrototypeCurrent(resolver)
        || ownNarrativeValue(resolver, 'spritesheets') !== spritesheets) throw new Error('Native preview snapshot sprite resource bindings are unavailable.');
    const rootCurrent = captureRestoreFields(engine, ['flow', 'spritesheets']);
    const handlerCurrent = captureRestoreFields(handler, ['textureResolver']);
    const resolverCurrent = captureRestoreFields(resolver, ['getManifest', 'spritesheets']);
    const resourcesCurrent = captureAssetResourceBindings(engine.assets, spritesheets);
    const bindingsCurrent = () => rootCurrent() && handlerCurrent() && resolverCurrent() && resourcesCurrent()
        && spritePrototypeCurrent(handler) && texturePrototypeCurrent(resolver) && getHandler() === handler;
    const derive = () => {
        let remaining = maxImageReferences;
        return references.map(reference => {
            const result = deriveSpriteImages(reference, findCharacter.call(resolver, reference.id), remaining);
            remaining -= result.frames.length;
            return result;
        });
    };
    const images = derive();
    const requiredFrames = new Map<string, Set<string>>();
    for (const { atlas, frames } of images) {
        if (!atlas) {
            for (const path of frames) addPath(path);
            continue;
        }
        assertReproducerAssetPath(atlas);
        let required = requiredFrames.get(atlas);
        if (!required) { required = new Set(); requiredFrames.set(atlas, required); }
        for (const frame of frames) required.add(frame);
    }
    const atlases = new Map<string, Map<string, Texture>>();
    for (const [atlas, required] of requiredFrames) {
        if (!sheetPrototypeCurrent(spritesheets) || !spritesheets.has(atlas)) throw new Error('A preview snapshot sprite atlas is missing from the active cache.');
        const names = new Set(spritesheets.getFrameNames(atlas));
        const cached = new Map<string, Texture>();
        for (const frame of required) {
            const texture = names.has(frame) ? spritesheets.getFrame(atlas, frame) : undefined;
            if (!texture || texture.destroyed) throw new Error('A preview snapshot sprite atlas frame is missing from the active cache.');
            cached.set(frame, texture);
        }
        atlases.set(atlas, cached);
    }
    const atlasCurrent = () => {
        if (atlases.size > 0 && !sheetPrototypeCurrent(spritesheets)) return false;
        for (const [atlas, frames] of atlases) {
            if (!spritesheets.has(atlas)) return false;
            const names = new Set(spritesheets.getFrameNames(atlas));
            for (const [frame, texture] of frames) {
                if (!names.has(frame) || texture.destroyed || spritesheets.getFrame(atlas, frame) !== texture) return false;
            }
        }
        return true;
    };
    const current = () => {
        try {
            if (!bindingsCurrent()) return false;
            return derive().every(({ atlas, frames }, index) => atlas === images[index].atlas
                && frames.length === images[index].frames.length && frames.every((frame, frameIndex) => frame === images[index].frames[frameIndex]))
                && atlasCurrent() && bindingsCurrent();
        } catch { return false; }
    };
    if (!current()) throw new Error('Preview snapshot sprite resources are unavailable or changed during capture.');
    return { current, paths: Object.freeze([...paths]) };
}

function deriveSpriteImages({ animation, animationFrame, pose }: SpriteReference, character: CharacterDefinition | undefined, remaining: number): SpriteImages {
    const poseFrame = pose && character?.poses && Object.hasOwn(character.poses, pose) ? character.poses[pose] : undefined;
    if (pose && !poseFrame) throw new Error('Preview snapshot sprite pose is missing from the current character.');
    const definition = animation && character?.animations && Object.hasOwn(character.animations, animation)
        ? character.animations[animation] : undefined;
    const frames = definition?.frames;
    if ((animation && (!Array.isArray(frames) || frames.length === 0))
        || (animationFrame !== undefined && (!frames || !Number.isSafeInteger(animationFrame) || animationFrame < 0 || animationFrame >= frames.length))) {
        throw new Error('Preview snapshot sprite animation or frame is missing from the current character.');
    }
    if ((frames?.length ?? 0) + (poseFrame ? 1 : 0) > remaining) throw new Error('Preview snapshot animation frames exceed their limit.');
    const images = [...(poseFrame ? [poseFrame] : []), ...(frames ?? [])];
    if (images.some(frame => typeof frame !== 'string' || !frame)) throw new Error('Preview snapshot sprite frame name is invalid.');
    return { atlas: character?.spritesheet?.atlasUrl, frames: images };
}
