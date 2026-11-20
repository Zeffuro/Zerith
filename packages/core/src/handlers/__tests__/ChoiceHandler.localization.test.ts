import { afterEach, describe, expect, it, vi } from 'vitest';

const renderer = vi.hoisted(() => ({ create: vi.fn(), destroy: vi.fn(), setSelected: vi.fn() }));
vi.mock('../choice/ChoiceRenderer', () => ({ ChoiceRenderer: class { create = renderer.create; destroy = renderer.destroy; setSelected = renderer.setSelected; } }));

import { EventBus } from '../../managers/EventBus';
import { authoredProvenance } from '../../runtime/commandProvenance';
import { createRuntimeLocalization } from '../../runtime/presentationLocalization';
import { ChoiceHandler } from '../ChoiceHandler';

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe('localized choice presentation', () => {
    it('localizes and interpolates labels while injecting the original selected commands with their original indices', async () => {
        vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0; });
        const commands = [{ text: 'Original branch', type: 'plugin.branch' }];
        const command = { options: [{ commands, label: 'Pick {name}', labelId: 'shared' }], type: 'choice' as const };
        const before = JSON.stringify(command);
        const localization = createRuntimeLocalization({ defaultLocale: 'fr', locales: { fr: { locale: 'fr', namespaces: { 'scene.A': { shared: 'Choisir {name}' } } } }, scenes: { A: [command] } });
        const events = new EventBus();
        const selected = vi.fn();
        const flow = { completePresentation: vi.fn(), consumeSkip: vi.fn(), injectCommands: vi.fn() };
        const handler = new ChoiceHandler({} as never, events, flow as never, {}, { interpolate: text => text.replace('{name}', 'Ari'), localizeText: localization.resolve });
        const execution = { executionScene: 'B', generation: 0, occurrence: 3, provenance: authoredProvenance('scene', 'A', [0]) };
        events.on('choice:selected', selected);
        const pending = handler.execute(command, execution);
        expect(renderer.create.mock.calls[0][0]).toEqual([{ label: 'Choisir Ari' }]);
        localization.setSelection({ kind: 'source' });
        events.emit('input:choose', 0);
        await pending;
        expect(selected).toHaveBeenCalledWith(0, 'Choisir Ari');
        expect(flow.injectCommands.mock.calls[0][0]).toBe(commands);
        expect(flow.injectCommands.mock.calls[0][1]).toMatchObject({ entries: [{ origin: { address: { path: [0, 'options', 0, 'commands', 0] } } }], owner: execution });
        expect(JSON.stringify(command)).toBe(before);
    });
});
