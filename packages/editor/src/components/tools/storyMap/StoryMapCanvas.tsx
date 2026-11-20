import type { PointerEvent } from 'react';

import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';

import type { StoryMapBounds, StoryMapRoute, StoryMapSize } from '../../../services/storyMap/storyMapGeometry';
import type { StoryMap, StoryMapEdge, StoryMapNode, StoryMapPosition } from '../../../services/storyMap/storyMapModel';
import type { StoryMapPreferences } from '../../../services/storyMap/storyMapPreferences';

import { centerStoryMap, fitStoryMap, intersectsStoryMap, routeStoryMap, storyMapNodeBounds, storyMapNodeSize, storyMapViewport, zoomStoryMap } from '../../../services/storyMap/storyMapGeometry';
import { nextStoryMapNode } from '../../../services/storyMap/storyMapModel';
import { editorTheme as t } from '../../../theme/editorTheme';
import { StoryMapOverview } from './StoryMapOverview';

type Gesture = { capture: SVGElement; id?: string; map: StoryMap; origin: StoryMapPosition; pointer: StoryMapPosition; pointerId: number; zoom: number };
type GesturePosition = { id?: string; map: StoryMap; position: StoryMapPosition };
type Properties = {
    bounds?: StoryMapBounds;
    map: StoryMap;
    onOpen: (node: StoryMapNode) => void;
    onResize: (size: StoryMapSize) => void;
    onSelect: (id: string) => void;
    onSelectRoute: (edge: StoryMapEdge) => void;
    positions: Record<string, StoryMapPosition>;
    preferences: StoryMapPreferences;
    routes: StoryMapRoute[];
    selectedId?: string;
    selectedRoute?: StoryMapEdge;
    size: StoryMapSize;
    update: (value: StoryMapPreferences) => void;
    visited: Set<string>;
    visitedEdges: Set<string>;
};

const directions = { ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up' } as const;
const { height, width } = storyMapNodeSize;

export function StoryMapCanvas({ bounds, map, onOpen, onResize, onSelect, onSelectRoute, positions, preferences, routes, selectedId, selectedRoute, size, update, visited, visitedEdges }: Properties) {
    const svgReference = useRef<SVGSVGElement>(null);
    const gesture = useRef<Gesture>(undefined);
    const [preview, setPreview] = useState<GesturePosition>();
    const arrow = useId();
    const current = preview?.map === map ? preview : undefined;
    const displayPositions = useMemo(() => current?.id ? { ...positions, [current.id]: current.position } : positions, [current, positions]);
    const displayRoutes = useMemo(() => displayPositions === positions ? routes : routeStoryMap(map.edges, displayPositions), [displayPositions, map.edges, positions, routes]);
    const camera = current && !current.id ? { ...preferences, pan: current.position } : preferences;
    const viewport = storyMapViewport(camera, size, 80);
    const visibleNodes = map.nodes.filter(node => node.id === current?.id || intersectsStoryMap(storyMapNodeBounds(displayPositions[node.id]), viewport));
    const visibleRoutes = displayRoutes.filter(route => intersectsStoryMap(route.bounds, viewport));
    const dense = visibleNodes.length > 150 && camera.zoom < .18;
    const batchRoutes = dense || visibleRoutes.length > 500;
    const activeRoute = visibleRoutes.find(route => route.edge === selectedRoute);

    const cancel = useCallback((pointerId?: number) => {
        const drag = gesture.current;
        if (!drag || (pointerId !== undefined && drag.pointerId !== pointerId)) return;
        gesture.current = undefined;
        setPreview(undefined);
        if (drag.capture.hasPointerCapture(drag.pointerId)) drag.capture.releasePointerCapture(drag.pointerId);
    }, []);
    useEffect(() => {
        if (gesture.current && gesture.current.map !== map) cancel();
    }, [cancel, map]);

    const wheel = useEffectEvent((event: WheelEvent, svg: SVGSVGElement) => {
        if (gesture.current) return;
        event.preventDefault();
        const rect = svg.getBoundingClientRect();
        const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        update({ ...preferences, ...zoomStoryMap(camera, camera.zoom * (event.deltaY > 0 ? .9 : 1.1), anchor) });
    });
    useEffect(() => {
        const svg = svgReference.current;
        if (!svg) return;
        const observer = new ResizeObserver(entries => {
            const rect = entries[0]?.contentRect;
            if (rect && rect.width > 0 && rect.height > 0) onResize({ height: rect.height, width: rect.width });
        });
        const onWheel = (event: WheelEvent) => wheel(event, svg);
        observer.observe(svg);
        svg.addEventListener('wheel', onWheel, { passive: false });
        return () => { observer.disconnect(); svg.removeEventListener('wheel', onWheel); };
    }, [onResize]);

    const center = (id: string) => {
        const position = positions[id];
        if (!position) return;
        const zoom = Math.max(preferences.zoom, .45);
        onSelect(id);
        update({ ...preferences, ...centerStoryMap({ x: position.x + width / 2, y: position.y + height / 2 }, size, zoom) });
        requestAnimationFrame(() => svgReference.current?.querySelector<SVGGElement>(`[data-node-id="${CSS.escape(id)}"]`)?.focus());
    };
    const nextPosition = (event: PointerEvent<SVGSVGElement>, drag: Gesture) => {
        const scale = drag.id ? drag.zoom : 1;
        return { x: drag.origin.x + (event.clientX - drag.pointer.x) / scale, y: drag.origin.y + (event.clientY - drag.pointer.y) / scale };
    };
    const zoomAtCenter = (factor: number) => {
        svgReference.current?.focus({ preventScroll: true });
        update({ ...preferences, ...zoomStoryMap(camera, camera.zoom * factor, { x: size.width / 2, y: size.height / 2 }) });
    };

    return <div style={{ display: 'flex', flex: 1, minHeight: 250, overflow: 'hidden', position: 'relative' }}>
        <svg aria-label="Story map canvas" onKeyDown={event => {
            if (event.key === 'Escape' && gesture.current) { event.preventDefault(); event.stopPropagation(); cancel(); return; }
            if (event.altKey || event.ctrlKey || event.metaKey || gesture.current) return;
            const direction = directions[event.key as keyof typeof directions];
            if (direction) {
                event.preventDefault();
                const next = nextStoryMapNode(selectedId ?? map.nodes[0]?.id ?? '', direction, map.nodes, positions);
                if (next) center(next);
                return;
            }
            if (event.key === 'Home') {
                event.preventDefault();
                const start = map.nodes.find(node => node.id === map.startId) ?? map.nodes[0];
                if (start) center(start.id);
                return;
            }
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                const node = map.nodes.find(value => value.id === selectedId);
                if (node) onOpen(node);
                return;
            }
            if (['-', '+', '='].includes(event.key)) {
                event.preventDefault();
                zoomAtCenter(event.key === '-' ? .8 : 1.25);
                return;
            }
            if (event.key.toLowerCase() === 'f' && bounds) {
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
                update({ ...preferences, ...fitStoryMap(bounds, size) });
            }
        }} onLostPointerCapture={event => cancel(event.pointerId)} onPointerCancel={event => cancel(event.pointerId)} onPointerDown={event => {
            if (event.button !== 0 || gesture.current) return;
            const target = event.target as Element;
            const card = target.closest<SVGElement>('[data-node-id]');
            const id = card?.dataset.nodeId;
            const edgeId = target.closest<SVGElement>('[data-edge-id]')?.dataset.edgeId;
            const edge = edgeId ? map.edges.find(candidate => candidate.id === edgeId) : undefined;
            if (edge) { onSelectRoute(edge); return; }
            if (id) onSelect(id);
            const capture = card ?? event.currentTarget;
            gesture.current = { capture, id, map, origin: id ? positions[id] : preferences.pan, pointer: { x: event.clientX, y: event.clientY }, pointerId: event.pointerId, zoom: preferences.zoom };
            capture.setPointerCapture(event.pointerId);
        }} onPointerMove={event => {
            const drag = gesture.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            if (drag.map !== map) { cancel(event.pointerId); return; }
            setPreview({ id: drag.id, map: drag.map, position: nextPosition(event, drag) });
        }} onPointerUp={event => {
            const drag = gesture.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            const position = nextPosition(event, drag);
            cancel(event.pointerId);
            if (drag.map !== map || (position.x === drag.origin.x && position.y === drag.origin.y)) return;
            if (drag.id) update({ ...preferences, positions: { ...preferences.positions, [drag.id]: position } });
            else update({ ...preferences, pan: position });
        }} ref={svgReference} role="group" style={{ background: t.bg.popup, flex: 1, outlineOffset: -2, touchAction: 'none', width: '100%' }} tabIndex={0}>
            <defs><marker id={arrow} markerHeight="8" markerWidth="8" orient="auto" refX="7" refY="4"><path d="M0 0 L8 4 L0 8 Z" fill="context-stroke" /></marker></defs>
            <g transform={`translate(${camera.pan.x} ${camera.pan.y}) scale(${camera.zoom})`}>
                {batchRoutes ? <RouteBatches routes={visibleRoutes} visitedEdges={visitedEdges} /> : visibleRoutes.filter(route => route !== activeRoute).map(route =>
                    <RoutePath arrow={arrow} key={route.edge.id} route={route} visited={visitedEdges.has(route.edge.id)} />)}
                {activeRoute ? <RoutePath arrow={arrow} route={activeRoute} selected visited={visitedEdges.has(activeRoute.edge.id)} /> : undefined}
                {dense ? <path aria-hidden="true" d={visibleNodes.map(node => {
                    const p = displayPositions[node.id];
                    return `M${p.x} ${p.y}h${width}v${height}h-${width}z`;
                }).join(' ')} fill={t.accent.primary} /> : undefined}
                {(dense ? visibleNodes.filter(node => node.id === current?.id) : visibleNodes).map(node => {
                    const position = displayPositions[node.id];
                    const color = nodeAccent(node, visited);
                    return <g aria-label={`${node.kind} ${node.label}${node.missing ? ', missing' : (node.reachable ? '' : ', unreachable')}${visited.has(node.id) ? ', visited' : ''}`} data-node-id={node.id} key={node.id} onClick={() => onSelect(node.id)} onDoubleClick={() => onOpen(node)} onFocus={() => onSelect(node.id)} role="button" style={{ cursor: 'pointer', outline: 'none' }} tabIndex={selectedId === node.id || (!selectedId && node.id === map.nodes[0]?.id) ? 0 : -1} transform={`translate(${position.x} ${position.y})`}>
                        <title>{node.label}</title>
                        <rect fill={t.bg.panel} height={height} rx={node.kind === 'choice' ? 24 : 8} stroke={color} strokeDasharray={!node.reachable && !node.missing ? '4 3' : undefined} strokeWidth={selectedId === node.id ? 4 : 2} width={width} />
                        <text fill={t.text.muted} fontSize={11} x={12} y={22}>{node.kind.toUpperCase()}{visited.has(node.id) ? ' / VISITED' : ''}</text>
                        <text fill={t.text.primary} fontSize={14} x={12} y={47}>{node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}</text>
                    </g>;
                })}
            </g>
        </svg>
        {selectedRoute ? <div aria-label="Highlighted route" style={{ background: t.bg.panel, border: `1px solid ${t.accent.yellow}`, borderRadius: 4, left: 8, maxWidth: '58%', padding: '5px 8px', pointerEvents: 'none', position: 'absolute', top: 8 }}>{selectedRoute.label}</div> : undefined}
        {bounds && map.nodes.length > 1 ? <StoryMapOverview bounds={bounds} camera={camera} map={map} onCenter={point => update({ ...preferences, ...centerStoryMap(point, size, preferences.zoom) })} positions={positions} size={size} /> : undefined}
    </div>;
}

function nodeAccent(node: StoryMapNode, visited: Set<string>): string {
    if (node.missing) return t.accent.red;
    if (visited.has(node.id)) return t.accent.green;
    return node.kind === 'macro' ? t.accent.purple : t.accent.primary;
}

function RouteBatches({ routes, visitedEdges }: { routes: StoryMapRoute[]; visitedEdges: Set<string> }) {
    const batches = { call: [] as string[], story: [] as string[], visited: [] as string[] };
    for (const route of routes) batches[visitedEdges.has(route.edge.id) ? 'visited' : (route.edge.type === 'call' ? 'call' : 'story')].push(route.path);
    return <g aria-hidden="true">
        <path d={batches.story.join(' ')} fill="none" stroke={t.text.muted} vectorEffect="non-scaling-stroke" />
        <path d={batches.call.join(' ')} fill="none" stroke={t.text.muted} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
        {batches.visited.length > 0 ? <path d={batches.visited.join(' ')} data-visited-route="true" fill="none" stroke={t.accent.green} vectorEffect="non-scaling-stroke" /> : undefined}
    </g>;
}

function RoutePath({ arrow, route, selected, visited }: { arrow: string; route: StoryMapRoute; selected?: boolean; visited: boolean }) {
    const color = selected ? t.accent.yellow : (visited ? t.accent.green : t.text.muted);
    return <g data-edge-id={route.edge.id} style={{ cursor: 'pointer' }}>
        <title>{route.edge.label}{visited ? ' / Playtest scene transition' : ''}</title>
        <path d={route.path} fill="none" stroke="transparent" strokeWidth={12} vectorEffect="non-scaling-stroke" />
        <path d={route.path} data-visited-route={visited ? 'true' : undefined} fill="none" markerEnd={`url(#${arrow})`} stroke={color} strokeDasharray={route.edge.type === 'call' ? '6 4' : undefined} strokeWidth={selected || visited ? 3 : 1.5} vectorEffect="non-scaling-stroke" />
    </g>;
}
