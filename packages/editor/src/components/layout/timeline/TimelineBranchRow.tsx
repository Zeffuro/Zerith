import type { DragEvent } from 'react';

import type { ScriptPath } from '../../../utils/scriptPathUtilities';
import type { TimelineRow } from './timelineRows';
import type { DropIndicator } from './types';

import { editorTheme as t } from '../../../theme/editorTheme';
import { formatSceneComposerPath } from './sceneComposerPathModel';
import { pathBadgeStyle } from './TimelineNode';

export function TimelineBranchRow({ dragDisabled, dropIndicator, onDragOver, onDrop, row, sameArrayPath, uiScale }: {
    dragDisabled: boolean;
    dropIndicator: DropIndicator;
    onDragOver: (event: DragEvent, path: ScriptPath, index: number) => void;
    onDrop: (event: DragEvent, path: ScriptPath, index: number) => void;
    row: Exclude<TimelineRow, { kind: 'command' }>;
    sameArrayPath: (a: ScriptPath, b: ScriptPath) => boolean;
    uiScale: number;
}) {
    const marginLeft = `${row.depth * 16 * uiScale}px`;
    if (row.kind === 'branchEnd') {
        const active = !dragDisabled && dropIndicator && sameArrayPath(dropIndicator.arrayPath, row.path) && dropIndicator.index === row.index;
        return (
            <div
                data-drop-path={row.path.join('.')}
                onDragOver={dragDisabled ? undefined : (event) => onDragOver(event, row.path, row.index)}
                onDrop={dragDisabled ? undefined : (event) => onDrop(event, row.path, row.index)}
                style={{
                    borderTop: `2px solid ${active ? t.border.accent : 'transparent'}`,
                    height: `${6 * uiScale}px`,
                    marginLeft,
                }}
            />
        );
    }

    const breadcrumb = formatSceneComposerPath(row.path);
    const color = row.index % 2 === 0 ? t.syntax.logic : t.syntax.flow;
    return (
        <div
            style={{
                alignItems: 'center',
                color,
                display: 'flex',
                fontSize: '0.8em',
                gap: `${6 * uiScale}px`,
                marginLeft,
                marginTop: row.index === 0 ? 0 : `${4 * uiScale}px`,
                minWidth: 0,
            }}
        >
            <span style={{ flexShrink: 0 }}>{row.label}</span>
            <span style={pathBadgeStyle(uiScale, color)} title={`${breadcrumb} (${row.path.join('.')})`}>
                {breadcrumb}
            </span>
        </div>
    );
}
