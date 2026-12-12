import type { PluginNode } from '../../../plugins/types';
import type { ScriptPath } from '../../../utils/scriptPathUtilities';

import { getPlugin } from '../../../plugins/commandPlugins';

export type TimelineRow = BranchEndRow | BranchRow | CommandRow;

type Branch = { label: string; nodes: PluginNode[]; path: ScriptPath; };

type BranchEndRow = { index: number; kind: 'branchEnd'; } & Row;

type BranchRow = { index: number; kind: 'branch'; label: string; } & Row;
type CommandRow = {
    hasBranches: boolean;
    index: number;
    isCollapsed: boolean;
    kind: 'command';
    node: PluginNode;
    parentPath: ScriptPath;
} & Row;

type Row = {
    depth: number;
    key: string;
    path: ScriptPath;
};

export function flattenTimelineRows(
    root: { index: number; node: PluginNode }[],
    collapsed: Record<string, boolean>,
    isSearching: boolean,
) {
    const rows: TimelineRow[] = [];
    const commands: CommandRow[] = [];
    const indices = new Map<string, number>();

    const visit = (node: PluginNode, parentPath: ScriptPath, index: number, depth: number) => {
        const path = [...parentPath, index];
        const key = path.join('.');
        const plugin = getPlugin(node.type) as { getBranches?: (node_: PluginNode) => Branch[] };
        const branches = plugin.getBranches?.(node) ?? [];
        const isCollapsed = !isSearching && Boolean(collapsed[key]);
        const row: CommandRow = { depth, hasBranches: branches.length > 0, index, isCollapsed, key, kind: 'command', node, parentPath, path };
        indices.set(key, rows.length);
        rows.push(row);
        commands.push(row);
        if (isCollapsed) return;

        for (const [branchIndex, branch] of branches.entries()) {
            const branchPath = [...path, ...branch.path];
            const branchKey = `${key}:branch:${branchIndex}`;
            rows.push({ depth: depth + 1, index: branchIndex, key: branchKey, kind: 'branch', label: branch.label, path: branchPath });
            for (const [childIndex, child] of branch.nodes.entries()) {
                visit(child, branchPath, childIndex, depth + 1);
            }
            rows.push({ depth: depth + 1, index: branch.nodes.length, key: `${branchKey}:end`, kind: 'branchEnd', path: branchPath });
        }
    };

    for (const { index, node } of root) visit(node, [], index, 0);
    return { commands, indices, rows };
}

export function timelineRowAtOffset(offsets: number[], offset: number): number {
    let first = 0;
    let end = offsets.length - 1;
    while (first < end) {
        const middle = Math.floor((first + end + 1) / 2);
        if (offsets[middle] <= offset) first = middle;
        else end = middle - 1;
    }
    return Math.min(first, offsets.length - 2);
}

export function timelineRowOffsets(rows: TimelineRow[], scale: number): number[] {
    const offsets = [0];
    for (const row of rows) {
        let height: number;
        switch (row.kind) {
            case 'branch': {
                height = Math.max(14, (row.index === 0 ? 19 : 23) * scale + 2);
                break;
            }
            case 'branchEnd': {
                height = Math.max(6, 6 * scale + 2);
                break;
            }
            case 'command': {
                height = Math.max(24, 35 * scale + 3);
                break;
            }
        }
        offsets.push(offsets.at(-1)! + height);
    }
    return offsets;
}
