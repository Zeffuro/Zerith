import type { Engine } from '@zeffuro/zerith-core';

import { capturePreviewHandoffSave } from '@zeffuro/zerith-core';
import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { PreviewDialogueCatalog } from './previewFutureDialogue';

import { useProjectStore } from '../store/storeBootstrap';
import { useEditorStore } from '../store/useEditorStore';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { usePlaytestStore } from '../store/usePlaytestStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { hasAuthorTestOverrides } from './authorTestSession';
import { isDebugExecutionOwned } from './debugExecutionScope';
import { fsReadTextFile } from './fs';
import { SOURCE_PREVIEW_LOCALE } from './localizationPreview';
import { narrativeDataSignature, narrativeUnitSignature } from './narrativeDebugModel';
import { stageFutureDialogue, supportsFutureDialogueTransfer } from './previewFutureDialogue';
import { capturePreviewLocalization, refreshStoppedPreviewLocalization } from './previewLocalization';
import { captureReadFields } from './readAnalyticsOwnership';
import { currentSceneDocument } from './sceneDocuments/authority';
import { isWriterScenePath, sceneDocumentKey } from './sceneDocuments/reader';

export type PreparedPreviewContinuation = {
    current: () => boolean;
    restore: (request: { allowReplay: () => boolean; owns: () => boolean; signal: AbortSignal }) => Promise<boolean>;
};
export type PreviewContinuation = {
    current: () => boolean;
    prepare: (engine: Engine) => PreparedPreviewContinuation | undefined;
};

export function capturePreviewContinuation(engine: Engine, path: string, owns: () => boolean): PreviewContinuation | undefined {
    const bridge = useEngineBridgeStore.getState(), editor = useEditorStore.getState(), project = useProjectStore.getState();
    const scenes = Object.entries(project.scenePaths);
    const entry = scenes[0];
    const tab = useWorkbenchStore.getState().activeTab();
    if (!project.projectPath || !project.manifest || project.manifest.voiceMatching || editor.previewLocale !== SOURCE_PREVIEW_LOCALE
        || (editor.playFromIndex !== undefined && editor.playFromIndex !== 0) || scenes.length !== 1 || !entry || entry[0] === 'preview' || entry[1] !== path
        || !isWriterScenePath(path) || project.activeFile !== path || bridge.previewSourceFile !== path || bridge.previewRevision !== project.previewRevision
        || tab?.path !== path || useWorkbenchStore.getState().tabs.some(value => value.dirty || value.jsonEditorDraft) || project.dirtyFiles.size > 0
        || engine.flow.currentInteraction !== 'choice' || isDebugExecutionOwned(engine) || usePlaytestStore.getState().request) return;
    if (!supportsFutureDialogueTransfer(project.scenes[entry[0]], project.macros)) return;

    const [sourceScene] = entry;
    const projectFields = captureReadFields(project, ['activeFile', 'characters', 'items', 'locales', 'localePaths', 'macros', 'manifest', 'projectGeneration', 'projectPath', 'scenePaths']);
    const editorFields = captureReadFields(editor, ['pauseTrigger', 'playTrigger', 'previewLocale', 'stepTrigger', 'stopTrigger']);
    const schemaRevision = SchemaRegistry.revision;
    const documentKey = sceneDocumentKey(path);
    const pending = project.sceneDocuments[documentKey];
    if (pending?.status !== 'pending') return;
    const sameScope = () => {
        const now = useProjectStore.getState();
        const activeTab = useWorkbenchStore.getState().activeTab();
        return projectFields(now) && editorFields(useEditorStore.getState()) && !usePlaytestStore.getState().request
            && activeTab?.id === tab.id && activeTab.path === path && SchemaRegistry.revision === schemaRevision
            && now.sceneDocuments[documentKey]?.epoch === pending.epoch && now.sceneNamespaces[sourceScene] === project.sceneNamespaces[sourceScene];
    };
    let before: PreviewDialogueCatalog;
    let environment: string;
    let metadata: ReturnType<Engine['checkpoints']['list']>[number]['metadata'][];
    let save: ReturnType<typeof capturePreviewHandoffSave>;
    try {
        if (hasAuthorTestOverrides(engine)) return;
        const native = engine.scenes.getOwnedContent?.();
        const local = capturePreviewLocalization(engine);
        if (!native || !local?.current() || engine.getRegisteredPlugins().length > 0) return;
        metadata = engine.checkpoints.list().map(checkpoint => checkpoint.metadata);
        if (metadata.length === 0 || metadata.length > 16) return;
        before = { fingerprint: native.fingerprint('preview'), macros: Object.fromEntries(native.entries('macro')), scenes: Object.fromEntries(native.entries('scene')) };
        environment = environmentSignature(engine, local.signature);
        const stillOriginal = () => owns() && sameScope() && local.current() && useEngineBridgeStore.getState().engine === engine;
        save = capturePreviewHandoffSave(engine, stillOriginal);
        if (!stillOriginal()) return;
    } catch { return; }

    let staged: PreparedPreviewContinuation | undefined;
    let inspectedEngine: Engine | undefined;
    let inspectedRecord: ReturnType<typeof currentSceneDocument>;
    return {
        current: sameScope,
        prepare: replacement => {
            const target = useProjectStore.getState();
            const revision = target.previewRevision;
            if (!sameScope() || replacement === engine || replacement.isStarted || revision <= project.previewRevision) return;
            const record = currentSceneDocument(path);
            const active = useWorkbenchStore.getState().activeTab();
            const workbench = useWorkbenchStore.getState();
            if (record?.status !== 'settled' || !record.result.success || record.epoch !== pending.epoch || record.schemaRevision !== schemaRevision
                || active?.savedTextContent !== record.text || workbench.tabs.some(value => value.dirty || value.jsonEditorDraft)) return;
            if (inspectedEngine === replacement && inspectedRecord === record) return staged?.current() ? staged : undefined;
            inspectedEngine = replacement;
            inspectedRecord = record;
            staged = undefined;
            const commands = record.result.scene.commands;
            const installed = target.scenes[sourceScene];
            const ownsTarget = () => {
                const currentProject = useProjectStore.getState(), now = currentSceneDocument(path), tabs = useWorkbenchStore.getState();
                return sameScope() && currentProject.previewRevision === revision && currentProject.scenes[sourceScene] === installed
                    && now?.status === 'settled' && now.result.success && now.schemaRevision === schemaRevision
                    && now.revision === record.revision && now.text === record.text
                    && tabs.activeTab()?.savedTextContent === record.text && !tabs.tabs.some(value => value.dirty || value.jsonEditorDraft)
                    && useEngineBridgeStore.getState().engine === replacement && useEngineBridgeStore.getState().previewRevision === revision
                    && !isDebugExecutionOwned(replacement);
            };
            if (!ownsTarget()) return;
            try {
                const native = replacement.scenes.getOwnedContent?.();
                const authored = native?.read({ kind: 'scene', name: sourceScene });
                const local = capturePreviewLocalization(replacement);
                if (!native || !authored || !installed || !local?.current() || replacement.getRegisteredPlugins().length > 0
                    || environmentSignature(replacement, local.signature) !== environment || narrativeUnitSignature(authored) !== narrativeUnitSignature(commands)) return;
                const after = { fingerprint: native.fingerprint(sourceScene), macros: Object.fromEntries(native.entries('macro')),
                    scenes: { ...Object.fromEntries(native.entries('scene')), preview: authored } };
                const candidate = stageFutureDialogue({ after, before, metadata, save, sourceScene });
                if (!candidate || !ownsTarget()) return;
                staged = {
                    current: ownsTarget,
                    restore: async ({ allowReplay, owns: ownsRequest, signal }) => {
                        const current = () => ownsRequest() && ownsTarget();
                        if (!current() || replacement.isStarted || await fsReadTextFile(path) !== record.text || !current()
                            || !refreshStoppedPreviewLocalization(replacement, commands)) return false;
                        const local = capturePreviewLocalization(replacement);
                        if (!local?.current() || environmentSignature(replacement, local.signature) !== environment || !current()) return false;
                        const active = () => current() && local.current();
                        useEngineBridgeStore.getState().setPreviewSourceFile(replacement, path);
                        replacement.scenes.addScene('preview', commands, active);
                        if (!active() || native.fingerprint('preview') !== after.fingerprint) return false;
                        await replacement.scenes.jumpToScene('preview', commands.length, active);
                        if (!active() || replacement.currentSceneName !== 'preview' || replacement.currentIndex !== commands.length || !allowReplay() || !active()) return false;
                        replacement.start();
                        await replacement.restorePreviewHandoffSave(candidate, { owns: active, signal });
                        if (!active() || replacement.checkpoints.list().length !== metadata.length) return false;
                        useEditorStore.getState().setActiveExecutionPath([candidate.continuation.nextIndex - 1]);
                        return active();
                    },
                };
                return staged;
            } catch { return; }
        },
    };
}

function environmentSignature(engine: Engine, localization: string): string {
    if (engine.config.storage !== undefined) throw new Error('Configured storage cannot be transferred between previews.');
    const config = Object.fromEntries(Object.entries(engine.config).filter(([key]) => key !== 'onSceneNavigation' && key !== 'storage'));
    return narrativeDataSignature({ config, localization, persistent: engine.stateManager.persistentState }, 100_000);
}
