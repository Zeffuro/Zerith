import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlayerPreferences } from '../playerPreferences';

import { createDefaultPlayerPreferences } from '../playerPreferences';
import { installPlayerShellInput } from '../playerShellInput';
import { buildPlayerSettings } from '../playerShellSettings';

vi.mock('@zeffuro/zerith-core', () => import('../../../../core/src/runtime/touchGesture'));

class ElementFixture extends EventTarget {
    attributes = new Map<string, string>();
    checked = false;
    children: ElementFixture[] = [];
    dataset: Record<string, string> = {};
    hidden = false;
    max = '';
    min = '';
    tag: string;
    textContent = '';
    type = '';
    value = '';

    constructor(tag: string) {
        super();
        this.tag = tag;
    }

    append(...nodes: ElementFixture[]) { this.children.push(...nodes); }
    nodes(tag: string): ElementFixture[] {
        return this.children.flatMap(child => [...(child.tag === tag ? [child] : []), ...child.nodes(tag)]);
    }
    setAttribute(key: string, value: string) { this.attributes.set(key, value); }
}

function settingsFixture(characters: Readonly<Record<string, string>>, characterVoiceVolumes: Readonly<Record<string, number>> = {}) {
    const root = new ElementFixture('div');
    const change = vi.fn<(next: PlayerPreferences) => void>();
    const display = {
        dispose: vi.fn(),
        getState: () => ({ available: true, fullscreen: false, pending: false, status: '' }),
        setFullscreen: vi.fn(),
        subscribe: () => vi.fn(),
    };
    buildPlayerSettings(root as unknown as HTMLElement, {
        ...createDefaultPlayerPreferences(), characterVoiceVolumes,
    }, change, vi.fn(), display, undefined, undefined, characters);
    return { change, root };
}

describe('player settings controls', () => {
    beforeEach(() => {
        vi.stubGlobal('document', Object.assign(new EventTarget(), {
            createElement: (tag: string) => new ElementFixture(tag),
        }));
    });
    afterEach(() => vi.unstubAllGlobals());

    it('reports accessibility slider values and toggles independently without replacing controls', () => {
        const { change, root } = settingsFixture({});
        const inputs = root.nodes('input');
        const sliders = [
            ['UI scale', 'uiScale', '1', '2', '2', '200%'],
            ['Text opacity', 'textOpacity', '0', '1', '0.4', '40%'],
            ['Text background opacity', 'backgroundOpacity', '0', '1', '0', '0%'],
            ['Text size', 'textSize', '14', '72', '72', '72'],
        ] as const;
        for (const [label, key, min, max, value, valueText] of sliders) {
            const slider = inputs.find(input => input.attributes.get('aria-label') === label);
            if (!slider) throw new Error(`Missing slider ${label}`);
            expect([slider.min, slider.max]).toEqual([min, max]);
            slider.value = value;
            slider.dispatchEvent(new Event('input'));
            expect(slider.attributes.get('aria-valuetext')).toBe(valueText);
            expect(change.mock.lastCall?.[0][key]).toBe(Number(value));
        }
        for (const [label, key] of [['High contrast', 'highContrast'], ['Reduced motion', 'reducedMotion']] as const) {
            const input = root.nodes('label').find(row => row.children[0].textContent === label)?.nodes('input')[0];
            if (!input) throw new Error(`Missing toggle ${label}`);
            input.checked = true;
            input.dispatchEvent(new Event('change'));
            expect(change.mock.lastCall?.[0][key]).toBe(true);
        }
        expect(root.nodes('input')).toEqual(inputs);
    });

    it('adjusts duplicate speakers independently by exact IDs and keeps the same input nodes', () => {
        const { change, root } = settingsFixture({ ['__proto__']: 'Narrator', ' Aria ': 'Aria', Aria: 'Aria' }, { ' Aria ': 0.45 });
        const sliders = root.nodes('input').filter(input => input.attributes.get('aria-label')?.endsWith('voice volume'));
        expect(sliders.map(input => [input.attributes.get('aria-label'), input.attributes.get('aria-valuetext')])).toEqual(expect.arrayContaining([
            ['Aria ( Aria ) voice volume', '45%'], ['Aria (Aria) voice volume', '100%'], ['Narrator voice volume', '100%'],
        ]));
        const first = sliders.find(input => input.attributes.get('aria-label') === 'Aria ( Aria ) voice volume');
        const second = sliders.find(input => input.attributes.get('aria-label') === 'Aria (Aria) voice volume');
        const narrator = sliders.find(input => input.attributes.get('aria-label') === 'Narrator voice volume');
        if (!first || !second || !narrator) throw new Error('A character slider was missing');
        second.value = '0';
        second.dispatchEvent(new Event('input'));
        narrator.value = '0.75';
        narrator.dispatchEvent(new Event('input'));
        first.value = '1';
        first.dispatchEvent(new Event('input'));
        expect(change.mock.calls.map(([value]) => value.characterVoiceVolumes)).toEqual([
            { ' Aria ': 0.45, Aria: 0 }, { ['__proto__']: 0.75, ' Aria ': 0.45, Aria: 0 }, { ['__proto__']: 0.75, Aria: 0 },
        ]);
        expect(root.nodes('input')).toContain(second);
        expect(second.attributes.get('aria-valuetext')).toBe('0%');
        expect(first.attributes.get('aria-valuetext')).toBe('100%');
    });

    it('retains the current volume when a change would exceed the map capacity', () => {
        const full = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [String(index), 0.5]));
        const { change, root } = settingsFixture({ Aria: 'Aria' }, full);
        const slider = root.nodes('input').find(input => input.attributes.get('aria-label') === 'Aria voice volume');
        expect(slider?.value).toBe('1');
        if (!slider) throw new Error('Aria slider missing');
        slider.value = '0.2';
        slider.dispatchEvent(new Event('input'));
        expect(slider.value).toBe('1');
        expect(slider.attributes.get('aria-valuetext')).toBe('100%');
        expect(root.nodes('p').find(node => node.textContent.includes('limit was reached'))?.hidden).toBe(false);
        expect(change).not.toHaveBeenCalled();
    });

    it('lets native ranges, selects and toggles handle their keys inside the modal', () => {
        const windowEvents = new EventTarget();
        class SelectFixture extends ElementFixture {}
        vi.stubGlobal('addEventListener', (type: string, listener: EventListener) => windowEvents.addEventListener(type, listener));
        vi.stubGlobal('removeEventListener', (type: string, listener: EventListener) => windowEvents.removeEventListener(type, listener));
        vi.stubGlobal('HTMLInputElement', ElementFixture);
        vi.stubGlobal('HTMLSelectElement', SelectFixture);
        vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const canvas = new ElementFixture('canvas');
        const slider = new ElementFixture('input');
        slider.type = 'range';
        const checkbox = new ElementFixture('input');
        checkbox.type = 'checkbox';
        const select = new SelectFixture('select');
        const back = vi.fn();
        const dispose = installPlayerShellInput({
            back, canAdvanceTouch: () => true, canvas: canvas as unknown as HTMLCanvasElement, input: undefined, isBusy: () => false, isOpen: () => true,
            load: vi.fn(), next: vi.fn(), open: vi.fn(), root: new ElementFixture('div') as unknown as HTMLElement,
            save: vi.fn(),
        });
        const gameKey = vi.fn();
        windowEvents.addEventListener('keydown', gameKey);
        const press = (key: string, target = slider) => {
            const event = new Event('keydown', { cancelable: true });
            Object.defineProperties(event, { key: { value: key }, target: { value: target } });
            windowEvents.dispatchEvent(event);
            return event.defaultPrevented;
        };
        for (const key of ['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp']) {
            expect(press(key)).toBe(false);
        }
        for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ', 'w']) expect(press(key, select)).toBe(false);
        expect(press(' ', checkbox)).toBe(false);
        expect(press('Escape')).toBe(true);
        expect(back).toHaveBeenCalledOnce();
        expect(gameKey).not.toHaveBeenCalled();
        dispose();
        press('ArrowDown');
        expect(gameKey).toHaveBeenCalledOnce();
    });
});
