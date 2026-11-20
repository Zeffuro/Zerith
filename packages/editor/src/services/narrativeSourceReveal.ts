import type { ExecutionContext } from '@zeffuro/zerith-core';

import { SchemaRegistry } from '@zeffuro/zerith-core/schemas';

import type { WorkbenchTab } from '../store/workbench/types';
import type { NarrativeCommand } from './narrativeDebugModel';
import type { NarrativeSourceBinding } from './narrativeSourceBacking';
import type { NarrativeSourceLocation } from './narrativeSourceModel';

import { useProjectStore } from '../store/storeBootstrap';
import { useEngineBridgeStore } from '../store/useEngineBridgeStore';
import { useWorkbenchStore } from '../store/useWorkbenchStore';
import { canonicalPathForComparison } from '../utils/pathComparison';
import { fsReadTextFile } from './fs';
import { describeNarrativeBacking, sameNarrativeBacking } from './narrativeSourceBacking';
import { resolveNarrativeSource } from './narrativeSourceModel';
import { currentSceneDocument } from './sceneDocuments/authority';
import { openWriterSceneDocument } from './sceneDocuments/open';

export type NarrativeSourceSnapshot = Readonly<{ current: () => boolean; location: NarrativeSourceLocation; revision: number }>;
let snapshotRevision = 0;

export function captureNarrativeSourceBinding(execution: ExecutionContext, owns: () => boolean): NarrativeSourceBinding | undefined {
    const project = useProjectStore.getState();
    const preview = useEngineBridgeStore.getState().previewSourceFile;
    const descriptor = describeNarrativeBacking(execution, project, preview);
    if (!descriptor) return;
    const tabs = sourceTabs(descriptor.file);
    if (tabs.length > 1) return;
    const sourceTab = tabs[0];
    const sourceEpoch = () => {
        if (descriptor.format !== 'zerith') return;
        const record: unknown = Object.getOwnPropertyDescriptor(useProjectStore.getState().sceneDocuments, canonicalPathForComparison(descriptor.file))?.value;
        const value: unknown = record && typeof record === 'object' ? Object.getOwnPropertyDescriptor(record, 'epoch')?.value : undefined;
        return typeof value === 'number' ? value : undefined;
    };
    const epoch = sourceEpoch();
    let retired = false;
    let openingWriter = false;
    let acceptedEpoch = epoch;
    let acceptedTab = sourceTab;
    let tabSeen = !!sourceTab;
    const current = () => {
        if (retired) return false;
        try {
            if (!owns()) retired = true;
            if (retired) return false;
            const live = useProjectStore.getState();
            const tabs = sourceTabs(descriptor.file);
            const valid = live.projectGeneration === project.projectGeneration && live.projectPath === project.projectPath && live.manifest === project.manifest && live.treeRevision === project.treeRevision
                && useEngineBridgeStore.getState().previewSourceFile === preview && sameNarrativeBacking(describeNarrativeBacking(execution, live, preview), descriptor)
                && (openingWriter || sourceEpoch() === acceptedEpoch)
                && (openingWriter && !acceptedTab ? tabs.length <= 1 : tabs.length === (acceptedTab ? 1 : 0))
                && (!acceptedTab || (tabs[0]?.id === acceptedTab.id && tabs[0]?.path === acceptedTab.path))
                && !(openingWriter && tabSeen && tabs.length === 0);
            if (!retired && openingWriter && tabs[0] && !acceptedTab) { acceptedTab = tabs[0]; tabSeen = true; }
            if (!valid) retired = true;
            return !retired;
        } catch { retired = true; return false; }
    };
    const subscriptions = [useProjectStore.subscribe(current), useWorkbenchStore.subscribe(current), useEngineBridgeStore.subscribe(current)];
    const binding = Object.freeze({ current, descriptor, dispose: () => { retired = true; for (const unsubscribe of subscriptions) unsubscribe(); } });
    writerHandoffs.set(binding, async callback => {
        if (!current()) throw new Error('Writer source ownership expired.');
        // The opener owns its epoch change and reports successful adoption.
        openingWriter = true;
        try {
            await callback();
            if (retired) throw new Error('Writer source ownership expired.');
            acceptedEpoch = sourceEpoch(); acceptedTab = sourceTabs(descriptor.file)[0];
        }
        finally { openingWriter = false; }
        if (!current()) throw new Error('Writer source ownership changed while opening.');
    });
    return binding;
}

const writerHandoffs = new WeakMap<NarrativeSourceBinding, (callback: () => Promise<void>) => Promise<void>>();

export function openNarrativeSourceSnapshot(location: NarrativeSourceLocation, owns: () => boolean): void {
    if (!owns()) throw new Error('Source ownership changed before opening.');
    const previous = useWorkbenchStore.getState().activeTabId;
    const id = `narrative-source::${location.file}`;
    const snapshot: NarrativeSourceSnapshot = Object.freeze({ current: owns, location, revision: ++snapshotRevision });
    const tab: WorkbenchTab = { id, kind: 'narrativeSource', narrativeSource: snapshot, path: location.file, title: `Source: ${location.file.split(/[\\/]/u).at(-1) ?? location.file}` };
    let published = false;
    const unsubscribe = useWorkbenchStore.subscribe(state => {
        owns();
        if (published && !state.tabs.some(entry => entry.narrativeSource === snapshot)) unsubscribe();
    });
    useWorkbenchStore.getState().openOrFocusTab(tab);
    published = true;
    if (!owns()) {
        unsubscribe();
        useWorkbenchStore.setState(state => state.activeTabId === id && state.tabs.find(entry => entry.id === id)?.narrativeSource === snapshot
            ? { activeTabId: state.tabs.some(entry => entry.id === previous) ? previous : undefined, tabs: state.tabs.filter(entry => entry.narrativeSource !== snapshot) } : {});
        throw new Error('Source ownership changed while opening.');
    }
}

export async function revealNarrativeSource(command: NarrativeCommand, owns: () => boolean, read = fsReadTextFile): Promise<NarrativeSourceLocation> {
    const binding = command.sourceBinding;
    if (!binding) throw new Error('No verified backing descriptor is available for this command.');
    const current = () => owns() && binding.current();
    const check = () => { if (!current()) throw new Error('Source ownership changed. Select the command again.'); };
    check();
    const descriptor = binding.descriptor;
    const tab = sourceTabs(descriptor.file)[0];
    const capturedText = textOf(tab);
    if (tab?.jsonEditorDraft?.basis === 'projection') throw new Error('The current JSON buffer is a projected unit. Reveal requires its original file source.');
    const writer = descriptor.format === 'zerith' ? currentSceneDocument(descriptor.file) : undefined;
    if (descriptor.format === 'zerith' && (writer?.status !== 'settled' || !writer.result.success)) throw new Error('Writer source is pending or invalid.');
    const local = writer?.text ?? (tab?.jsonEditorDraft || tab?.dirty ? capturedText : undefined);
    const text = local ?? await read(descriptor.file);
    check();
    if (textOf(sourceTabs(descriptor.file)[0]) !== capturedText) throw new Error('Source changed while it was being read.');
    if (local === undefined && tab && capturedText !== undefined && capturedText !== text) throw new Error('The file and its open editor differ. Reopen the source first.');
    const schemaRevision = SchemaRegistry.revision;
    const location = resolveNarrativeSource(command, descriptor, text);
    check();
    if (sourceTabs(descriptor.file)[0] !== tab || SchemaRegistry.revision !== schemaRevision) throw new Error('Source or schemas changed during validation.');
    if (!location) throw new Error('No exact unchanged command span is available. Source edits or schema transforms cannot be guessed.');
    if (local === undefined && await read(descriptor.file) !== text) throw new Error('Source changed while its span was validated.');
    check();
    if (SchemaRegistry.revision !== schemaRevision || sourceTabs(descriptor.file)[0] !== tab || textOf(sourceTabs(descriptor.file)[0]) !== capturedText || (writer && currentSceneDocument(descriptor.file) !== writer)) throw new Error('Source changed while its span was validated.');
    let expired = false;
    const exact = () => { if (!expired && (!current() || SchemaRegistry.revision !== schemaRevision || textOf(sourceTabs(descriptor.file)[0]) !== capturedText)) expired = true; return !expired; };
    if (descriptor.format === 'zerith') {
        const handoff = writerHandoffs.get(binding);
        if (!handoff) throw new Error('Writer source ownership expired.');
        await handoff(async () => {
            const opened = await openWriterSceneDocument(descriptor.file, 'json', () => current() && (writer?.text === currentSceneDocument(descriptor.file)?.text), [...location.path]);
            if (!opened) throw new Error('Source ownership changed while opening the writer.');
        });
        if (!owns() || currentSceneDocument(descriptor.file)?.text !== text) throw new Error('Source changed while revealing this command.');
    } else openNarrativeSourceSnapshot(location, exact);
    return location;
}

function sourceTabs(file: string): WorkbenchTab[] {
    const key = canonicalPathForComparison(file);
    return useWorkbenchStore.getState().tabs.filter(tab => tab.kind !== 'narrativeSource' && canonicalPathForComparison(tab.path) === key);
}
function textOf(tab: undefined | WorkbenchTab): string | undefined {
    return tab?.jsonEditorDraft?.text ?? tab?.textContent ?? tab?.savedTextContent;
}
