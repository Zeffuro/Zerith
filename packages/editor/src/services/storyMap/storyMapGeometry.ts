import type { StoryMapEdge, StoryMapNode, StoryMapPosition } from './storyMapModel';

export type StoryMapBounds = { bottom: number; left: number; right: number; top: number };
export type StoryMapCamera = { pan: StoryMapPosition; zoom: number };
export type StoryMapRoute = { bounds: StoryMapBounds; edge: StoryMapEdge; path: string };
export type StoryMapSize = { height: number; width: number };

export const storyMapNodeSize: StoryMapSize = { height: 70, width: 180 };
export const minStoryMapZoom = .00001;
export const maxStoryMapZoom = 2;

export function centerStoryMap(point: StoryMapPosition, size: StoryMapSize, zoom: number): StoryMapCamera {
    return { pan: { x: size.width / 2 - point.x * zoom, y: size.height / 2 - point.y * zoom }, zoom };
}

export function fitStoryMap(bounds: StoryMapBounds, size: StoryMapSize): StoryMapCamera {
    const padding = Math.min(48, size.width / 2, size.height / 2);
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    const zoom = Math.max(minStoryMapZoom, Math.min(1, (size.width - padding) / width, (size.height - padding) / height));
    return centerStoryMap({ x: bounds.left + width / 2, y: bounds.top + height / 2 }, size, zoom);
}

export function intersectsStoryMap(left: StoryMapBounds, right: StoryMapBounds): boolean {
    return left.left <= right.right && left.right >= right.left && left.top <= right.bottom && left.bottom >= right.top;
}

export function routeStoryMap(edges: StoryMapEdge[], positions: Record<string, StoryMapPosition>): StoryMapRoute[] {
    const pairs = new Map<string, { count: number; next: number }>();
    for (const edge of edges) {
        const id = routeKey(edge.from, edge.to);
        const pair = pairs.get(id);
        if (pair) pair.count++;
        else pairs.set(id, { count: 1, next: 0 });
    }
    return edges.map(edge => {
        const pair = pairs.get(routeKey(edge.from, edge.to))!;
        const index = pair.next++;
        const reciprocal = edge.from !== edge.to && pairs.has(routeKey(edge.to, edge.from));
        const lane = index - (pair.count - 1) / 2 + (reciprocal ? (edge.from < edge.to ? 1 : -1) * (pair.count + 1) / 2 : 0);
        return traceRoute(edge, positions[edge.from], positions[edge.to], lane, index);
    });
}

export function storyMapBounds(nodes: StoryMapNode[], positions: Record<string, StoryMapPosition>, routes: StoryMapRoute[]): StoryMapBounds | undefined {
    const bounds = { bottom: -Infinity, left: Infinity, right: -Infinity, top: Infinity };
    const include = (rect: StoryMapBounds) => {
        bounds.bottom = Math.max(bounds.bottom, rect.bottom);
        bounds.left = Math.min(bounds.left, rect.left);
        bounds.right = Math.max(bounds.right, rect.right);
        bounds.top = Math.min(bounds.top, rect.top);
    };
    for (const node of nodes) include(storyMapNodeBounds(positions[node.id]));
    for (const route of routes) include(route.bounds);
    return Number.isFinite(bounds.left) ? bounds : undefined;
}

export function storyMapNodeBounds(position: StoryMapPosition): StoryMapBounds {
    return { bottom: position.y + storyMapNodeSize.height, left: position.x, right: position.x + storyMapNodeSize.width, top: position.y };
}

export function storyMapOverviewPoint(point: StoryMapPosition, bounds: StoryMapBounds, size: StoryMapSize): StoryMapPosition {
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    const scale = Math.min(size.width / width, size.height / height);
    return {
        x: bounds.left + Math.min(width, Math.max(0, (point.x - (size.width - width * scale) / 2) / scale)),
        y: bounds.top + Math.min(height, Math.max(0, (point.y - (size.height - height * scale) / 2) / scale)),
    };
}

export function storyMapViewport(camera: StoryMapCamera, size: StoryMapSize, padding = 0): StoryMapBounds {
    return {
        bottom: (size.height + padding - camera.pan.y) / camera.zoom,
        left: (-padding - camera.pan.x) / camera.zoom,
        right: (size.width + padding - camera.pan.x) / camera.zoom,
        top: (-padding - camera.pan.y) / camera.zoom,
    };
}

export function zoomStoryMap(camera: StoryMapCamera, zoom: number, anchor: StoryMapPosition): StoryMapCamera {
    const next = Math.min(maxStoryMapZoom, Math.max(minStoryMapZoom, zoom));
    const ratio = next / camera.zoom;
    return { pan: { x: anchor.x - (anchor.x - camera.pan.x) * ratio, y: anchor.y - (anchor.y - camera.pan.y) * ratio }, zoom: next };
}

function bypassRoute(edge: StoryMapEdge, from: StoryMapPosition, to: StoryMapPosition, lane: number, horizontal: boolean): StoryMapRoute {
    const side = lane < 0 ? -1 : 1;
    const { height, width } = storyMapNodeSize;
    const extent = horizontal ? height : width;
    const port = (horizontal ? from.y : from.x) + (side > 0 ? extent : 0);
    const start = horizontal ? from.x + width / 2 : from.y + height / 2;
    const end = horizontal ? to.x + width / 2 : to.y + height / 2;
    const direction = end > start ? 1 : -1;
    const corridor = port + side * (22 + Math.abs(lane) * 16);
    const corner = corridor - side * 8;
    const point = (offset: number, along: number) => horizontal ? `${along} ${offset}` : `${offset} ${along}`;
    const left = Math.min(port, corridor);
    const right = Math.max(port, corridor);
    const top = Math.min(start, end);
    const bottom = Math.max(start, end);
    return {
        bounds: horizontal ? { bottom: right, left: top, right: bottom, top: left } : { bottom, left, right, top },
        edge,
        path: `M${point(port, start)} L${point(corner, start)} Q${point(corridor, start)} ${point(corridor, start + direction * 8)} L${point(corridor, end - direction * 8)} Q${point(corridor, end)} ${point(corner, end)} L${point(port, end)}`,
    };
}

function cubic(edge: StoryMapEdge, start: StoryMapPosition, first: StoryMapPosition, second: StoryMapPosition, end: StoryMapPosition): StoryMapRoute {
    return {
        bounds: {
            bottom: Math.max(start.y, first.y, second.y, end.y), left: Math.min(start.x, first.x, second.x, end.x),
            right: Math.max(start.x, first.x, second.x, end.x), top: Math.min(start.y, first.y, second.y, end.y),
        },
        edge,
        path: `M${start.x} ${start.y} C${first.x} ${first.y} ${second.x} ${second.y} ${end.x} ${end.y}`,
    };
}

function routeKey(from: string, to: string): string {
    return JSON.stringify([from, to]);
}

function traceRoute(edge: StoryMapEdge, from: StoryMapPosition, to: StoryMapPosition, lane: number, index: number): StoryMapRoute {
    const { height, width } = storyMapNodeSize;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (dx === 0 && dy === 0) {
        const rise = 58 + index * 18;
        return cubic(edge, { x: from.x + width * .72, y: from.y }, { x: from.x + width + rise, y: from.y - rise },
            { x: to.x - rise, y: to.y - rise }, { x: to.x + width * .28, y: to.y });
    }
    if (dx === 0 && Math.abs(dy) >= height * 2) return bypassRoute(edge, from, to, lane, false);
    if (dy === 0 && Math.abs(dx) >= width * 2) return bypassRoute(edge, from, to, lane, true);
    const spread = 18 * lane;
    const slot = Math.max(-24, Math.min(24, spread / 3));
    if (Math.abs(dx) >= width || (Math.abs(dy) < height && Math.abs(dx) > Math.abs(dy))) {
        const right = dx > 0;
        const bend = (right ? 1 : -1) * Math.max(24, Math.min(160, (Math.abs(dx) - width) * .55));
        const start = { x: from.x + (right ? width : 0), y: from.y + height / 2 + slot };
        const end = { x: to.x + (right ? 0 : width), y: to.y + height / 2 + slot };
        return cubic(edge, start, { x: start.x + bend, y: start.y + spread }, { x: end.x - bend, y: end.y + spread }, end);
    }
    const down = dy > 0;
    const bend = (down ? 1 : -1) * Math.max(24, Math.min(160, (Math.abs(dy) - height) * .55));
    const start = { x: from.x + width / 2 + slot, y: from.y + (down ? height : 0) };
    const end = { x: to.x + width / 2 + slot, y: to.y + (down ? 0 : height) };
    return cubic(edge, start, { x: start.x + spread, y: start.y + bend }, { x: end.x + spread, y: end.y - bend }, end);
}
