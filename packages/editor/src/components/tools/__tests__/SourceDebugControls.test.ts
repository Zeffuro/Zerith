import type { Engine } from '@zeffuro/zerith-core';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

import type { SourceDebugSnapshot } from '../../../services/sourceDebugController';

import { SourceDebugControls } from '../SourceDebugControls';

const mock = vi.hoisted(() => {
    let snapshot: SourceDebugSnapshot;
    const controller = {
        armCurrent: vi.fn(), cancel: vi.fn(), continue: vi.fn(), dispose: vi.fn(),
        getSnapshot: vi.fn(() => snapshot), inspect: vi.fn(), pull: vi.fn(() => snapshot), runCheckpoint: vi.fn(), runScene: vi.fn(),
    };
    return { controller, get: vi.fn(() => controller), set: (value: SourceDebugSnapshot) => { snapshot = value; } };
});
vi.mock('../../../services/sourceDebugController', () => ({ getSourceDebugController: mock.get }));

function render(value = snapshot()) {
    mock.set(value);
    return renderToStaticMarkup(createElement(SourceDebugControls, { engine: {} as Engine, uiScale: 1 }));
}
function snapshot(overrides: Partial<SourceDebugSnapshot> = {}): SourceDebugSnapshot {
    return { active: false, checkpoints: [], commands: 0, phase: 'idle', scenes: [], status: 'Refresh project targets to begin.', targets: [], ...overrides };
}
beforeEach(() => { vi.clearAllMocks(); });

it('renders explicit controls without capturing source, selecting a baseline, or disposing the controller', () => {
    const html = render();
    expect(html).toContain('Refresh project targets'); expect(html).toContain('Choose a scene entry');
    expect(html).toContain('Dialogue and choices wait for input.'); expect(html).toContain('No earlier playthrough state is inferred.');
    expect(html).toContain('Arm current playback'); expect(html).toContain('Run to target');
    expect(mock.controller.getSnapshot).toHaveBeenCalledOnce();
    for (const action of ['inspect', 'armCurrent', 'runCheckpoint', 'runScene', 'cancel', 'continue', 'dispose', 'pull'] as const) expect(mock.controller[action]).not.toHaveBeenCalled();
});

it('bounds the rendered target page to 100 while reporting the complete result count', () => {
    const targets = Array.from({ length: 251 }, (_, index) => ({ key: String(index), path: [index], selector: { kind: 'lineId' as const, value: `line-${index}` }, unit: { kind: 'scene' as const, name: 'Opening' } }));
    const html = render(snapshot({ scenes: ['Opening'], targets }));
    expect(html.match(/type="radio"/gu)).toHaveLength(100); expect(html).toContain('1–100 of 251 targets');
    expect(html).toContain('line-99'); expect(html).not.toContain('line-100');
    expect(html.match(/<button[^>]*>Next targets<\/button>/u)?.[0]).not.toContain('disabled');
});

it('distinguishes identical selector text using authored unit and exact path', () => {
    const targets = ['A', 'B'].map((name, index) => ({ key: name, path: [index, 'body', 0], selector: { kind: 'label' as const, value: 'shared' }, unit: { kind: 'macro' as const, name } }));
    const html = render(snapshot({ targets }));
    expect(html).toContain('macro A · label shared · 0 › body › 0');
    expect(html).toContain('macro B · label shared · 1 › body › 0');
    expect(html).toContain('Selected target: (choose an exact target)');
});

it.each(['held', 'source-stale'] as const)('keeps explicit Continue available for %s source validation', phase => {
    const html = render(snapshot({ active: true, commands: 7, phase, status: 'Stopped before the selected command.' }));
    expect(html.match(/<button[^>]*>Continue debugger<\/button>/u)?.[0]).not.toContain('disabled');
    expect(html.match(/<button[^>]*>Cancel debugger<\/button>/u)?.[0]).not.toContain('disabled');
    expect(html).toContain('7 commands');
});

it('prevents refreshing or arming during scene loading while leaving cancellation available', () => {
    const html = render(snapshot({ active: true, phase: 'loading', status: 'Loading validated scene entry.' }));
    expect(html.match(/<button[^>]*>Refresh project targets<\/button>/u)?.[0]).toContain('disabled');
    expect(html.match(/<button[^>]*>Arm current playback<\/button>/u)?.[0]).toContain('disabled');
    expect(html.match(/<button[^>]*>Cancel debugger<\/button>/u)?.[0]).not.toContain('disabled');
});
