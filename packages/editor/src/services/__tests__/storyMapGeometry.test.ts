import { describe, expect, it } from 'vitest';

import type { StoryMapEdge, StoryMapNode } from '../storyMap/storyMapModel';

import { fitStoryMap, intersectsStoryMap, routeStoryMap, storyMapBounds, storyMapOverviewPoint, storyMapViewport, zoomStoryMap } from '../storyMap/storyMapGeometry';

const nodes: StoryMapNode[] = ['a', 'b'].map(id => ({ id, kind: 'scene', label: id, missing: false, reachable: true }));
const edge = (id: string, from: string, to: string): StoryMapEdge => ({ from, id, label: id, to, type: 'jump' });

describe('Story Map geometry', () => {
    it('fans out parallel and returning routes and keeps each self loop distinct', () => {
        const positions = { a: { x: 0, y: 100 }, b: { x: 250, y: 100 } };
        const routes = routeStoryMap([edge('out', 'a', 'b'), edge('detour', 'a', 'b'), edge('back', 'b', 'a'), edge('loop', 'a', 'a'), edge('again', 'a', 'a')], positions);
        expect(new Set(routes.map(route => route.path)).size).toBe(5);
        expect(routes[0].path).toMatch(/^M180 /u);
        expect(routes[2].path).toMatch(/^M250 .* 180 /u);
        expect(routes[2].bounds.top).toBeLessThan(routes[0].bounds.top);
        expect(routes[4].bounds.top).toBeLessThan(routes[3].bounds.top);
    });

    it('uses facing vertical ports for stacked cards and retains edges crossing the viewport', () => {
        const [route] = routeStoryMap([edge('down', 'a', 'b')], { a: { x: 10, y: -60 }, b: { x: 10, y: 60 } });
        expect(route.path).toMatch(/^M100 10 .* 100 60$/u);
        expect(intersectsStoryMap(route.bounds, { bottom: 100, left: 0, right: 200, top: 0 })).toBe(true);
    });

    it('routes nonadjacent aligned links past the outside of intervening cards', () => {
        const aligned = { a: { x: 0, y: 0 }, b: { x: 0, y: 110 }, c: { x: 0, y: 220 }, d: { x: 500, y: 0 } };
        const [adjacent, down, right] = routeStoryMap([edge('next', 'a', 'b'), edge('skip', 'a', 'c'), edge('across', 'a', 'd')], aligned);
        expect(adjacent.bounds.right).toBe(90);
        expect(down.bounds.right).toBe(202);
        expect(right.bounds.bottom).toBe(92);
    });

    it('fits a tall graph below the old zoom floor and uses only visible nodes for its bounds', () => {
        const positions = { a: { x: -12, y: -80 }, b: { x: 250, y: 164_000 }, filtered: { x: 200_000, y: 200_000 } };
        const bounds = storyMapBounds(nodes, positions, []);
        expect(bounds?.right).toBe(430);
        const size = { height: 300, width: 620 };
        const camera = fitStoryMap(bounds!, size);
        expect(camera.zoom).toBeLessThan(.01);
        const view = storyMapViewport(camera, size);
        expect(view.top).toBeLessThan(bounds!.top);
        expect(view.bottom).toBeGreaterThan(bounds!.bottom);
        expect(storyMapBounds([], positions, [])).toBeUndefined();
    });

    it('keeps a wheel anchor still and maps letterboxed overview clicks to the drawing', () => {
        const camera = { pan: { x: 40, y: -30 }, zoom: .5 };
        const point = { x: 70, y: 90 };
        const next = zoomStoryMap(camera, 1, point);
        expect(next).toEqual({ pan: { x: 10, y: -150 }, zoom: 1 });
        const bounds = { bottom: 50, left: -100, right: 100, top: -50 };
        expect(storyMapOverviewPoint({ x: 50, y: 50 }, bounds, { height: 100, width: 100 })).toEqual({ x: 0, y: 0 });
        expect(storyMapOverviewPoint({ x: 0, y: 0 }, bounds, { height: 100, width: 100 })).toEqual({ x: -100, y: -50 });
    });
});
