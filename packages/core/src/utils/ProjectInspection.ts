import type { VoiceConvention, VoiceSourceUnit } from '../source/voiceConvention';
import type { DialogueBacklogEntry, GameManifest, Script } from '../types';

import { admitSavedCatalog, admitStockInspectionCatalog } from '../runtime/ownedContent';
import { buildVoiceConventionIndex } from '../source/voiceConvention';
import { analyzeReachableChoices } from './reachableChoiceTraversal';

export type DuplicateLineId = { entries: DialogueBacklogEntry[]; lineId: string; namespace?: string };

export function collectDuplicateLineIds(entries: DialogueBacklogEntry[]): DuplicateLineId[] {
    const groups = new Map<string, DialogueBacklogEntry[]>();

    for (const entry of entries) {
        const lineId = entry.lineId?.trim();
        if (!lineId) continue;
        const key = JSON.stringify([entry.namespace, lineId]);
        const group = groups.get(key) ?? [];
        group.push(entry);
        groups.set(key, group);
    }

    return [...groups.values()]
        .filter((group) => group.length > 1)
        .map((entries) => ({
            entries,
            lineId: entries[0]?.lineId ?? '',
            namespace: entries[0]?.namespace,
        }))
        .toSorted((left, right) => (
            (left.namespace ?? '').localeCompare(right.namespace ?? '')
            || left.lineId.localeCompare(right.lineId)
        ));
}

export function inspectSavedRoutes(manifest: GameManifest, scenes: Record<string, Script>, macros: Record<string, Script>, mode: 'project' | 'release' = 'project') {
    if (declaresRuntimePlugins(manifest)) return { reason: 'Declared runtime plugins can change command behavior.', status: 'unavailable' } as const;

    try {
        const templates = mode === 'release' ? Object.fromEntries(Object.entries(macros).filter(([name]) => !name.startsWith('$'))) : macros;
        const catalog = mode === 'release' ? admitStockInspectionCatalog(scenes, templates) : admitSavedCatalog(scenes, templates);
        const traversal = analyzeReachableChoices({
            scenes: Object.entries(catalog).map(([sceneName, commands]) => ({ commands, sceneName })),
            startScene: manifest.startScene,
        });
        return { catalog, status: 'analyzed', traversal } as const;
    } catch (error) {
        return { reason: `Player could not validate the saved scenes and macros. ${error instanceof Error ? error.message : String(error)}`, status: 'unavailable' } as const;
    }
}

export function inspectVoiceMatching(config: VoiceConvention, units: readonly VoiceSourceUnit[], inventory: readonly string[]) {
    const index = buildVoiceConventionIndex(config, units, inventory);
    if (index.status !== 'ready') return;
    const scripts = new Map(units.map(unit => [JSON.stringify([unit.kind, unit.name]), unit.commands]));
    return index.entries.filter(entry => {
        if (entry.status === 'matched' || entry.status === 'absent') return false;
        let command: unknown = scripts.get(JSON.stringify([entry.unit.kind, entry.unit.name]));
        for (const key of entry.path) command = own(command, key);
        return own(command, 'voice') === undefined;
    });
}

export function toInspectableScript(commands: readonly unknown[], depth = 0): Script {
    if (depth > 64) return [];
    return commands.map(command => {
        if (!command || typeof command !== 'object' || Array.isArray(command)) return { type: '' };
        const fields = command as Record<string, unknown>;
        const inspectable: Script[number] = { ...fields, type: typeof fields.type === 'string' ? fields.type : '' };
        for (const key of ['body', 'commands', 'onFalse', 'onTrue']) {
            const children = inspectable[key];
            inspectable[key] = Array.isArray(children) ? toInspectableScript(children, depth + 1) : undefined;
        }
        if (typeof inspectable.lineId !== 'string') delete inspectable.lineId;
        if (Array.isArray(inspectable.options)) {
            inspectable.options = inspectable.options.map((option: unknown) => {
                if (!option || typeof option !== 'object' || Array.isArray(option)) return {};
                const fields = option as Record<string, unknown>;
                return { ...fields, commands: Array.isArray(fields.commands) ? toInspectableScript(fields.commands, depth + 1) : undefined };
            });
        }
        return inspectable;
    });
}

function declaresRuntimePlugins(manifest: GameManifest): boolean {
    return ['plugins', 'runtimePlugins'].some(key => {
        const value = own(manifest, key);
        return value !== undefined && value !== null && value !== false
            && (typeof value === 'object' ? Object.keys(value).length > 0 : Boolean(value));
    });
}

function own(value: unknown, key: number | string): unknown {
    return value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
}
