import { useMemo } from 'react';

import type { StoryMapBounds, StoryMapCamera, StoryMapSize } from '../../../services/storyMap/storyMapGeometry';
import type { StoryMap, StoryMapPosition } from '../../../services/storyMap/storyMapModel';

import { storyMapNodeSize, storyMapOverviewPoint, storyMapViewport } from '../../../services/storyMap/storyMapGeometry';
import { editorTheme as t } from '../../../theme/editorTheme';

type Properties = {
    bounds: StoryMapBounds;
    camera: StoryMapCamera;
    map: StoryMap;
    onCenter: (point: StoryMapPosition) => void;
    positions: Record<string, StoryMapPosition>;
    size: StoryMapSize;
};

export function StoryMapOverview({ bounds, camera, map, onCenter, positions, size }: Properties) {
    const { height, width } = storyMapNodeSize;
    const marks = useMemo(() => map.nodes.map(node => {
        const p = positions[node.id];
        return `M${p.x} ${p.y}h${width}v${height}h-${width}z`;
    }).join(' '), [height, map.nodes, positions, width]);
    const viewport = storyMapViewport(camera, size);
    const boundsWidth = bounds.right - bounds.left;
    const boundsHeight = bounds.bottom - bounds.top;
    return <button aria-label="Center Story Map from overview" onClick={event => {
        if (event.detail === 0) {
            onCenter({ x: bounds.left + boundsWidth / 2, y: bounds.top + boundsHeight / 2 });
            return;
        }
        const rect = event.currentTarget.querySelector('svg')?.getBoundingClientRect();
        if (rect) onCenter(storyMapOverviewPoint({ x: event.clientX - rect.left, y: event.clientY - rect.top }, bounds, rect));
    }} style={{ background: t.bg.panel, border: `1px solid ${t.border.normal}`, borderRadius: 6, cursor: 'crosshair', height: 82, overflow: 'hidden', padding: 0, position: 'absolute', right: 8, top: 8, width: 'min(144px, 32%)' }} title="Story Map overview. Click to center the canvas." type="button">
        <svg aria-hidden="true" height="100%" viewBox={`${bounds.left} ${bounds.top} ${boundsWidth} ${boundsHeight}`} width="100%">
            <path d={marks} fill={t.text.muted} />
            <rect fill={t.accent.primary} fillOpacity=".2" height={viewport.bottom - viewport.top} stroke={t.accent.primary} vectorEffect="non-scaling-stroke" width={viewport.right - viewport.left} x={viewport.left} y={viewport.top} />
        </svg>
    </button>;
}
