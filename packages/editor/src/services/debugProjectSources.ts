import type { Engine, SceneMap, Script } from '@zeffuro/zerith-core';

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { DebugSourceTargetIndex } from './debugSourceTargets';

import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { captureDebugGraph, captureDebugRawWitness } from './debugSourceBindingGuards';
import { buildDebugSourceTargets } from './debugSourceTargets';
import { captureReadAnalyticsSources, captureReadFields } from './readAnalyticsOwnership';

export type DebugProjectSources = Readonly<{
    current: () => boolean;
    dispose: () => void;
    index?: DebugSourceTargetIndex;
    issues: readonly string[];
    macros?: Record<string, Script>;
    names: readonly string[];
    scenes?: SceneMap;
    status: 'ready' | 'unavailable';
    verify: () => boolean;
}>;

export function captureDebugProjectSources(engine: Engine, owns: () => boolean = () => true): DebugProjectSources {
    let retired = false;
    const subscriptions: (() => void)[] = [];
    const dispose = () => { retired = true; for (const unsubscribe of subscriptions.splice(0)) unsubscribe(); };
    const unavailable = (message: string): DebugProjectSources => {
        dispose();
        return Object.freeze({ current: () => false, dispose, issues: Object.freeze([message.slice(0, 4096)]), names: Object.freeze([]), status: 'unavailable', verify: () => false });
    };
    try {
        const project = useProjectStore.getState(), workbench = useWorkbenchStore.getState();
        const revision = SchemaRegistry.revision;
        if (!project.projectPath || !project.manifest || useEngineBridgeStore.getState().engine !== engine) return unavailable('Open a project with a current preview first.');
        const projectFields = captureReadFields(project, ['macros', 'manifest', 'projectGeneration', 'projectPath', 'sceneDocuments', 'scenePaths', 'scenes', 'treeRevision']);
        const workbenchFields = captureReadFields(workbench, ['tabs']);
        const raw = captureDebugRawWitness(project.sceneDocuments, workbench.tabs);
        const cheap = () => !retired && revision === SchemaRegistry.revision && useEngineBridgeStore.getState().engine === engine
            && projectFields(useProjectStore.getState()) && workbenchFields(useWorkbenchStore.getState()) && raw();
        const changed = () => { try { if (!cheap()) dispose(); } catch { dispose(); } };
        subscriptions.push(useProjectStore.subscribe(changed), useEngineBridgeStore.subscribe(changed), useWorkbenchStore.subscribe(changed));
        const current = () => {
            if (retired) return false;
            try { if (!cheap() || !owns() || !cheap()) dispose(); } catch { dispose(); }
            return !retired;
        };
        if (!current()) return unavailable('Project ownership changed before reading source.');
        const sources = captureReadAnalyticsSources(project, workbench.tabs, revision);
        if (sources.status !== 'ready') return unavailable(sources.issues[0] ?? 'Validate the current source before debugging.');
        const graph = captureDebugGraph(sources.units);
        const index = buildDebugSourceTargets(sources.units);
        if (index.status !== 'ready') return unavailable(index.diagnostics[0]?.message ?? 'Source targets are unavailable.');
        const macros: Record<string, Script> = {}, scenes: SceneMap = {};
        for (const unit of sources.units) Object.defineProperty(unit.kind === 'scene' ? scenes : macros, unit.name, { enumerable: true, value: unit.commands });
        const verify = () => {
            if (!current()) return false;
            try { if (!sources.current() || !graph() || !current()) dispose(); } catch { dispose(); }
            return !retired;
        };
        if (!verify()) return unavailable('Project source changed while preparing the debugger.');
        return Object.freeze({ current, dispose, index, issues: Object.freeze([]), macros: Object.freeze(macros), names: Object.freeze(Object.keys(scenes).toSorted()), scenes: Object.freeze(scenes), status: 'ready', verify });
    } catch { return unavailable('Project source could not be verified.'); }
}
