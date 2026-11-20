import type { ReactElement } from 'react';

import { isValidElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ index: 0, slots: [] as unknown[] }));
vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), useState: (initial: unknown) => {
    const index = state.index++;
    state.slots[index] ??= initial;
    return [state.slots[index], (value: unknown) => { state.slots[index] = value; }];
} }));

import { LocalizationNamespaceFilter } from '../LocalizationNamespaceFilter';
import { buildLocalizationPanelRows, filterLocalizationPanelRows } from '../localizationPanelModel';
import { LocalizationPseudoControls } from '../LocalizationPseudoControls';

function change(elements: ReturnType<typeof render>, label: string, value: string) {
    const element = elements.find(element => element.props['aria-label'] === label)!;
    (element.props.onChange as (event: unknown) => void)({ currentTarget: { value } });
}
function nodes(value: unknown): ReactElement<Record<string, unknown>>[] {
    if (Array.isArray(value)) return value.flatMap(node => nodes(node));
    if (!isValidElement(value)) return [];
    const element = value as ReactElement<Record<string, unknown>>;
    return [element, ...nodes(element.props.children)];
}
function render(onCreate = vi.fn(async () => {}), busy = false, sourceReady = true) {
    state.index = 0;
    return nodes(LocalizationPseudoControls({ busy, onCreate, sourceReady, uiScale: 1 }));
}

beforeEach(() => { state.index = 0; state.slots = []; });

describe('pseudo locale creation controls', () => {
    it('makes the new locale and bounded expansion explicit and delegates only the selected values', () => {
        const create = vi.fn(async () => {});
        let elements = render(create);
        change(elements, 'New pseudo locale ID', 'test-expanded');
        change(elements, 'Pseudo locale expansion percent', '50');
        elements = render(create);
        const button = elements.find(element => element.type === 'button')!;
        expect(button.props.disabled).toBe(false);
        (button.props.onClick as () => void)();
        expect(create).toHaveBeenCalledExactlyOnceWith('test-expanded', 50);
        const expansion = elements.find(element => element.props['aria-label'] === 'Pseudo locale expansion percent')!;
        expect(expansion.props).toMatchObject({ max: 100, min: 0, step: 1, type: 'number' });
    });

    it('disables creation for busy, invalid source and empty new IDs, and sends blank expansion for validation', () => {
        expect(render(undefined, true).find(element => element.type === 'button')?.props.disabled).toBe(true);
        expect(render(undefined, false, false).find(element => element.type === 'button')?.props.disabled).toBe(true);
        const create = vi.fn(async () => {});
        const elements = render(create);
        change(elements, 'New pseudo locale ID', '');
        expect(render(create).find(element => element.type === 'button')?.props.disabled).toBe(true);
        change(render(create), 'New pseudo locale ID', 'qps');
        change(render(create), 'Pseudo locale expansion percent', '');
        (render(create).find(element => element.type === 'button')?.props.onClick as () => void)();
        expect(create).toHaveBeenCalledExactlyOnceWith('qps', Number.NaN);
    });
});


it('keeps the empty all-namespaces sentinel distinct from a real namespace named all through selection and filtering', () => {
    const rows = buildLocalizationPanelRows({ sceneNamespaces: { first: 'all', second: 'other' }, scenePaths: {}, scenes: { first: [{ lineId: 'one', text: 'One', type: 'dialogue' }], second: [{ lineId: 'two', text: 'Two', type: 'dialogue' }] } });
    let selected = '';
    const renderFilter = () => nodes(LocalizationNamespaceFilter({ namespace: selected, namespaces: ['all', 'other'], onChange: value => { selected = value; }, uiScale: 1 }));
    const elements = renderFilter();
    expect(elements.filter(element => element.type === 'option').map(element => element.props.value)).toEqual(['', 'all', 'other']);
    expect(filterLocalizationPanelRows(rows, { namespace: selected })).toHaveLength(2);
    (elements.find(element => element.type === 'select')?.props.onChange as (event: unknown) => void)({ currentTarget: { value: 'all' } });
    expect(renderFilter().find(element => element.type === 'select')?.props.value).toBe('all');
    expect(filterLocalizationPanelRows(rows, { namespace: selected }).map(row => row.lineId)).toEqual(['one']);
});
