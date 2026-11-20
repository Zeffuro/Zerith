import type { Engine } from '@zeffuro/zerith-core';

import { SceneManager } from '@zeffuro/zerith-core';
import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { DebugSourceBindings } from './debugSourceBindings';

const nativeCatalog = Reflect.get<SceneManager, 'getOwnedContent'>(SceneManager.prototype, 'getOwnedContent');

export function validateDebugSourceExecution(engine: Engine, batch: DebugSourceBindings, owns: () => boolean): boolean {
    try {
        if (batch.status !== 'ready' || !owns() || !batch.verify()) return false;
        const revision = SchemaRegistry.revision, scenes = engine.scenes;
        const catalog = nativeCatalog.call(scenes as SceneManager);
        if (!catalog) return false;
        const proof = catalog.captureRestoreSources();
        const units = [...catalog.entries('scene'), ...catalog.entries('macro')];
        const schema = SchemaRegistry.getCommandSchema();
        const current = () => owns() && engine.scenes === scenes && revision === SchemaRegistry.revision && proof.current();
        for (const [, commands] of units) for (const command of commands) {
            if (!current() || !schema.safeParse(command).success || !current()) return false;
        }
        return current() && batch.verify() && current();
    } catch { return false; }
}
