import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { ScriptPath } from '../../../utils/scriptPathUtilities';

import { TimelineEmptyState } from './TimelineEmptyState';
import { TimelineMinimap, type TimelineMinimapRow } from './TimelineMinimap';
import { type TimelineRow, timelineRowAtOffset, timelineRowOffsets } from './timelineRows';

const VIRTUAL_ROW_THRESHOLD = 100;
const OVERSCAN_ROWS = 12;

export function TimelineRowsViewport({ contextMenuPath, endDropZone, indices, minimapRows, renderRow, revealScope, rows, selectedPaths, uiScale }: {
    contextMenuPath?: string;
    endDropZone?: ReactNode;
    indices: Map<string, number>;
    minimapRows: TimelineMinimapRow[];
    renderRow: (row: TimelineRow) => ReactNode;
    revealScope: string;
    rows: TimelineRow[];
    selectedPaths: ScriptPath[];
    uiScale: number;
}) {
    const scrollReference = useRef<HTMLDivElement>(null);
    const contentsReference = useRef<HTMLDivElement>(null);
    const previousReveal = useRef<{ key: string | undefined; scope: string; visible: boolean; } | undefined>(undefined);
    const [focusedKey, setFocusedKey] = useState<string>();
    const [draggedKey, setDraggedKey] = useState<string>();
    const [metrics, setMetrics] = useState({ clientHeight: 1, scrollHeight: 1, scrollTop: 0 });
    const virtual = rows.length > VIRTUAL_ROW_THRESHOLD;
    const offsets = useMemo(() => virtual ? timelineRowOffsets(rows, uiScale) : [], [rows, uiScale, virtual]);

    const refreshMetrics = useCallback(() => {
        const element = scrollReference.current;
        if (!element) return;
        const { clientHeight, scrollHeight, scrollTop } = element;
        setMetrics(previous => (
            previous.clientHeight === clientHeight && previous.scrollHeight === scrollHeight && previous.scrollTop === scrollTop
                ? previous
                : { clientHeight, scrollHeight, scrollTop }
        ));
    }, []);

    useLayoutEffect(() => {
        const scroll = scrollReference.current;
        const contents = contentsReference.current;
        if (!scroll || !contents) return;

        const observer = new ResizeObserver(refreshMetrics);
        observer.observe(scroll);
        observer.observe(contents);
        refreshMetrics();
        return () => observer.disconnect();
    }, [refreshMetrics]);

    useLayoutEffect(() => {
        const key = selectedPaths[0]?.join('.');
        const index = key === undefined ? undefined : indices.get(key);
        const element = scrollReference.current;
        const previous = previousReveal.current;
        previousReveal.current = { key, scope: revealScope, visible: index !== undefined };
        if (index === undefined || !element) return;
        if (previous?.visible && previous.key === key && previous.scope === revealScope) return;

        const target = virtual ? undefined : contentsReference.current?.children[index]?.querySelector<HTMLElement>('[data-node-path]');
        if (!virtual && !target) return;

        const viewportTop = element.scrollTop;
        const viewportHeight = element.clientHeight;
        const viewportBottom = viewportTop + viewportHeight;
        const bounds = target?.getBoundingClientRect();
        const rowTop = bounds
            ? bounds.top - element.getBoundingClientRect().top - element.clientTop + viewportTop
            : offsets[index];
        const rowBottom = bounds ? rowTop + bounds.height : offsets[index + 1] - 2 * uiScale;
        if (rowTop < viewportBottom && rowBottom > viewportTop) return;

        element.scrollTop = rowTop >= viewportBottom
            ? Math.min(rowTop, rowBottom - viewportHeight)
            : Math.max(rowTop, rowBottom - viewportHeight);
        refreshMetrics();
    }, [indices, offsets, refreshMetrics, revealScope, selectedPaths, uiScale, virtual]);

    const mountedIndices = [];
    if (virtual) {
        const start = Math.max(0, timelineRowAtOffset(offsets, metrics.scrollTop) - OVERSCAN_ROWS);
        const end = Math.min(rows.length, timelineRowAtOffset(offsets, metrics.scrollTop + metrics.clientHeight) + OVERSCAN_ROWS + 1);
        for (let index = start; index < end; index++) mountedIndices.push(index);

        // Keep focus, adjacent tab stops and the native drag source alive while seeking.
        for (const key of [focusedKey, draggedKey, contextMenuPath]) {
            const index = key === undefined ? undefined : indices.get(key);
            if (index !== undefined && !mountedIndices.includes(index)) mountedIndices.push(index);
        }
        const focus = focusedKey === undefined ? undefined : indices.get(focusedKey);
        if (focus !== undefined) {
            for (const direction of [-1, 1]) {
                let neighbor = focus + direction;
                while (rows[neighbor] && rows[neighbor].kind !== 'command') neighbor += direction;
                if (rows[neighbor] && !mountedIndices.includes(neighbor)) mountedIndices.push(neighbor);
            }
        }
        mountedIndices.sort((a, b) => a - b);
    }

    const onSeek = (ratio: number) => {
        const element = scrollReference.current;
        if (!element) return;
        element.scrollTop = (element.scrollHeight - element.clientHeight) * ratio;
        refreshMetrics();
    };

    return (
        <div style={{ display: 'flex', flex: 1, gap: `${8 * uiScale}px`, minHeight: 0 }}>
            <div
                aria-label={virtual ? 'Timeline commands' : undefined}
                className="zerith-scrollbar"
                onScroll={refreshMetrics}
                ref={scrollReference}
                role={virtual ? 'region' : undefined}
                style={{
                    display: 'flex',
                    flex: 1,
                    flexDirection: 'column',
                    gap: `${2 * uiScale}px`,
                    minHeight: 0,
                    minWidth: 0,
                    overflowY: 'auto',
                    userSelect: 'none',
                    WebkitUserSelect: 'none',
                }}
                tabIndex={virtual ? 0 : undefined}
            >
                <div
                    ref={contentsReference}
                    style={virtual
                        ? { flexShrink: 0, height: offsets.at(-1), overflowAnchor: 'none', position: 'relative' }
                        : { display: 'flex', flexDirection: 'column', gap: `${2 * uiScale}px` }}
                >
                    {virtual ? mountedIndices.map(index => {
                        const row = rows[index];
                        return (
                            <div
                                className="zerith-timeline-window-row"
                                key={row.key}
                                onDragEnd={row.kind === 'command' ? () => setDraggedKey(undefined) : undefined}
                                onDragStart={row.kind === 'command' ? () => setDraggedKey(row.key) : undefined}
                                onFocus={row.kind === 'command' ? () => {
                                    setFocusedKey(row.key);
                                    refreshMetrics();
                                } : undefined}
                                style={{
                                    height: offsets[index + 1] - offsets[index] - 2 * uiScale,
                                    left: 0,
                                    position: 'absolute',
                                    right: 0,
                                    top: offsets[index],
                                }}
                            >
                                {renderRow(row)}
                            </div>
                        );
                    }) : rows.map(row => <div key={row.key}>{renderRow(row)}</div>)}
                </div>

                {endDropZone}
                {rows.length === 0 && <TimelineEmptyState />}
            </div>

            <TimelineMinimap
                onSeek={onSeek}
                rows={minimapRows}
                uiScale={uiScale}
                viewportHeightRatio={metrics.clientHeight / Math.max(1, metrics.scrollHeight)}
                viewportStartRatio={metrics.scrollTop / Math.max(1, metrics.scrollHeight - metrics.clientHeight)}
            />
        </div>
    );
}
