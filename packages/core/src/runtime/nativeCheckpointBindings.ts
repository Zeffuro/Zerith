import type { Engine } from '../Engine';

import { AnimationManager } from '../managers/AnimationManager';
import { FlowManager } from '../managers/FlowManager';
import { SceneManager } from '../managers/SceneManager';
import { captureRestorePrototype } from './jointRestoreGuards';
import { jointRestoreParticipants } from './jointRestoreRegistry';
import { OwnedContentCatalog } from './ownedContent';

const animationBindings = captureRestorePrototype(AnimationManager.prototype);
const catalogBindings = captureRestorePrototype(OwnedContentCatalog.prototype);
const flowBindings = captureRestorePrototype(FlowManager.prototype);
const sceneBindings = captureRestorePrototype(SceneManager.prototype);

export function nativeCheckpointBindings(engine: Engine, requireOwned = true): boolean {
    try {
        jointRestoreParticipants(engine.scenes, engine.flow);
        const catalog = Object.getOwnPropertyDescriptor(engine.scenes, 'ownedCatalog')?.value as object | undefined;
        return (catalog ? catalogBindings(catalog) && Reflect.ownKeys(catalog).length === 0 : !requireOwned) && animationBindings(engine.animations)
            && flowBindings(engine.flow) && sceneBindings(engine.scenes)
            && Object.getOwnPropertyDescriptor(engine.flow, 'scenes')?.value === engine.scenes
            && Object.getOwnPropertyDescriptor(engine.flow, 'events')?.value === engine.events;
    } catch { return false; }
}
