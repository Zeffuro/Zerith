import { createRuntimeLocalization } from '@zeffuro/zerith-core/utils/Localization';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDefaultPlayerPreferences, PLAYER_PREFERENCES_KEY } from '../playerPreferences';
import { createDefaultPlayerShell } from '../playerShell';
import { normalizePlayerShellConfig } from '../playerShellConfig';
import { installPlayerShellInput } from '../playerShellInput';
import { buildPlayerSettings } from '../playerShellSettings';

vi.mock('../playerShellSettings', () => ({ buildPlayerSettings: vi.fn() }));
vi.mock('../playerShellInput', () => ({ installPlayerShellInput: vi.fn(() => vi.fn()) }));
vi.mock('../playerReadSkip', () => ({ installPlayerReadSkip: vi.fn(() => vi.fn()) }));
vi.mock('../playerShellDom', () => ({
    button: (label: string, action: () => void) => {
        const node = new FakeElement('button', label);
        node.action = action;
        return node;
    },
    element: (tag: string, _className?: string, text?: string) => new FakeElement(tag, text),
    focusable: (root: FakeElement) => root.querySelectorAll().filter(node => !node.disabled),
}));

class FakeElement {
    action?: () => void;
    attributes = new Map<string, string>();
    children: FakeElement[] = [];
    classList = { add: vi.fn() };
    dataset: Record<string, string> = {};
    disabled = false;
    hidden = false;
    id = '';
    inert = false;
    parentElement?: FakeElement;
    style = { setProperty: vi.fn() };

    tag: string;
    textContent: string;

    constructor(tag: string, text = '') { this.tag = tag; this.textContent = text; }

    append(...nodes: FakeElement[]) {
        for (const node of nodes) {
            node.parentElement = this;
            this.children.push(node);
        }
    }
    click() { if (!this.disabled) this.action?.(); }
    contains(node: unknown): boolean { return this === node || this.children.some(child => child.contains(node)); }
    focus() { Object.defineProperty(document, 'activeElement', { configurable: true, value: this }); }
    prepend(node: FakeElement) {
        node.parentElement = this;
        this.children.unshift(node);
    }
    querySelectorAll(): FakeElement[] {
        return this.children.flatMap(node => [...(node.tag === 'button' ? [node] : []), ...node.querySelectorAll()]);
    }
    remove() {
        if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this);
    }
    removeAttribute(name: string) { this.attributes.delete(name); }
    replaceChildren(...nodes: FakeElement[]) { this.children = []; this.append(...nodes); }
    setAttribute(name: string, value: string) { this.attributes.set(name, value); }
}

function fixture(customDisplay = false, localization?: import('@zeffuro/zerith-core').RuntimeLocalization) {
    const host = new FakeElement('div');
    const canvas = new FakeElement('canvas');
    host.append(canvas);
    vi.stubGlobal('document', { activeElement: undefined, body: host, title: '' });
    const releases: ReturnType<typeof vi.fn>[] = [];
    const acquireRenderSuspension = vi.fn(() => {
        const release = vi.fn();
        releases.push(release);
        return release;
    });
    const flowRelease = vi.fn();
    const storage = { getItem: vi.fn(), removeItem: vi.fn(), setItem: vi.fn() };
    const engine = {
        acquireVoicePause: vi.fn(() => vi.fn()),
        applySaveState: vi.fn(() => Promise.resolve()),
        audio: { setMasterVolume: vi.fn(), setVolume: vi.fn() },
        checkpoints: { backTarget: vi.fn<() => object | undefined>(() => ({})), list: vi.fn<() => { handle: object; metadata: { speaker: string; text: string } }[]>(() => []) },
        clear: vi.fn(),
        config: { storage },
        display: customDisplay ? {} : { acquireRenderSuspension },
        events: { off: vi.fn(), on: vi.fn() },
        flow: { acquireSuspension: vi.fn(() => flowRelease) },
        getHandler: vi.fn(),
        history: { getAll: (): { readState?: { lineId: string; namespace: string; wasRead: boolean }; speaker: string; text: string }[] => [{ speaker: 'Aria', text: 'The current line.' }] },
        isStarted: true,
        overlay: { close: vi.fn() },
        restoreCheckpoint: vi.fn<() => Promise<void>>(() => Promise.resolve()),
        saves: { getMeta: vi.fn(), hasSlot: vi.fn(() => false), listSlots: vi.fn(() => []), load: vi.fn(), save: vi.fn<() => { historyOmitted: boolean } | void>() },
        scenes: { hasScene: vi.fn(() => true), jumpToScene: vi.fn(() => Promise.resolve()) },
        setAutoAdvance: vi.fn(),
        setInputEnabled: vi.fn(),
        setPresentationAccessibility: vi.fn(),
        setSkipping: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        theme: { fontSize: 24 },
    };
    const defaults = createDefaultPlayerPreferences();
    const shell = createDefaultPlayerShell({
        baseUrl: 'http://localhost/', canvas: canvas as unknown as HTMLCanvasElement,
        config: normalizePlayerShellConfig(), defaults, display: {} as never,
        engine: engine as never, localization, preferences: defaults, startScene: 'intro',
    });
    const root = host.children[1];
    const input = vi.mocked(installPlayerShellInput).mock.calls.at(-1)![0];
    const click = (label: string) => {
        const control = root.querySelectorAll().find(node => node.textContent === label);
        expect(control, `Missing button: ${label}`).toBeDefined();
        control!.click();
    };
    const status = () => root.children[0].children[2].textContent;
    return { acquireRenderSuspension, click, engine, input, releases, root, shell, status };
}

describe('player shell rendering suspension', () => {
    beforeEach(() => vi.clearAllMocks());
    afterEach(() => vi.unstubAllGlobals());

    it('labels first visits and previous reads while leaving legacy history unlabelled', async () => {
        const state = fixture();
        state.engine.history.getAll = () => [
            { readState: { lineId: 'first', namespace: 'intro', wasRead: false }, speaker: 'A', text: 'First' },
            { readState: { lineId: 'again', namespace: 'intro', wasRead: true }, speaker: 'A', text: 'Again' },
            { speaker: 'A', text: 'Legacy' },
        ];
        const started = state.shell.start();
        state.click('New Game');
        await started;
        state.input.open();
        state.click('History');
        const texts = (function descendants(node: FakeElement): string[] {
            return [node.textContent, ...node.children.flatMap(child => descendants(child))];
        })(state.root);
        expect(texts.filter(text => text === 'New line')).toHaveLength(1);
        expect(texts.filter(text => text === 'Previously read')).toHaveLength(1);
        state.shell.dispose();
    });

    it('retains one title lease through settings and repeated start, then disposes it once', async () => {
        const state = fixture();
        const started = state.shell.start();
        state.click('Settings');
        state.click('Back');
        void state.shell.start();
        expect(state.acquireRenderSuspension).toHaveBeenCalledTimes(1);
        expect(state.releases[0]).not.toHaveBeenCalled();
        state.shell.dispose();
        state.shell.dispose();
        await started;
        expect(state.releases[0]).toHaveBeenCalledTimes(1);
    });

    it('applies live shell and narrative settings even when the per-game settings write fails', () => {
        const state = fixture();
        state.engine.config.storage.setItem.mockImplementationOnce(() => { throw new Error('Storage unavailable'); });
        void state.shell.start();
        state.click('Settings');
        const [, defaults, change, reset] = vi.mocked(buildPlayerSettings).mock.calls.at(-1)!;
        change({ ...defaults, backgroundOpacity: 0, highContrast: true, textOpacity: 0.4, textSize: 72, uiScale: 2 });
        expect(state.status()).toBe('Player settings could not be saved.');
        expect(state.root.dataset.highContrast).toBe('true');
        expect(state.root.style.setProperty).toHaveBeenLastCalledWith('--zerith-player-ui-scale', '2');
        expect(state.engine.setPresentationAccessibility).toHaveBeenLastCalledWith({ backgroundOpacity: 0, highContrast: true, reducedMotion: false, textOpacity: 0.4, textSize: 72, uiScale: 2 });
        reset();
        expect(state.status()).toBe('');
        expect(state.root.dataset.highContrast).toBe('false');
        expect(state.root.style.setProperty).toHaveBeenLastCalledWith('--zerith-player-ui-scale', '1');
        expect(state.engine.config.storage.setItem).toHaveBeenLastCalledWith(PLAYER_PREFERENCES_KEY, JSON.stringify({ ...defaults, version: 1 }));
        state.shell.dispose();
    });

    it('retains the pause lease through History, Back and title cancellation, then releases on resume', async () => {
        const state = fixture();
        const started = state.shell.start();
        state.click('New Game');
        await started;
        await Promise.resolve();
        expect(state.releases[0]).toHaveBeenCalledTimes(1);
        state.input.open();
        state.click('History');
        expect(state.root.dataset.view).toBe('history');
        state.click('Back');
        state.click('Return to title');
        state.click('Cancel');
        expect(state.root.dataset.view).toBe('pause');
        expect(state.acquireRenderSuspension).toHaveBeenCalledTimes(2);
        expect(state.releases[1]).not.toHaveBeenCalled();
        state.click('Resume');
        state.shell.dispose();
        expect(state.releases[1]).toHaveBeenCalledTimes(1);
        expect(state.root.hidden).toBe(true);
    });

    it('retains the pause lease when returning to title and releases it when a new game starts', async () => {
        const state = fixture();
        const started = state.shell.start();
        state.click('New Game');
        await started;
        await Promise.resolve();
        state.input.open();
        state.click('Return to title');
        state.click('Confirm');
        expect(state.root.dataset.view).toBe('title');
        expect(state.releases[1]).not.toHaveBeenCalled();
        state.click('New Game');
        await vi.waitFor(() => expect(state.root.hidden).toBe(true));
        expect(state.acquireRenderSuspension).toHaveBeenCalledTimes(2);
        expect(state.releases[1]).toHaveBeenCalledTimes(1);
        state.shell.dispose();
    });

    it('holds rendering after a failed scene start and releases after a successful retry', async () => {
        const state = fixture();
        state.engine.scenes.jumpToScene.mockRejectedValueOnce(new Error('Scene unavailable.'));
        const started = state.shell.start();
        state.click('New Game');
        await vi.waitFor(() => expect(state.status()).toBe('Scene unavailable.'));
        expect(state.releases[0]).not.toHaveBeenCalled();
        state.click('New Game');
        await started;
        expect(state.acquireRenderSuspension).toHaveBeenCalledTimes(1);
        expect(state.releases[0]).toHaveBeenCalledTimes(1);
        state.shell.dispose();
    });

    it('holds rendering after an unreadable Continue save and releases after successful loading', async () => {
        const state = fixture();
        state.engine.saves.listSlots.mockReturnValue([{ savedAt: 1, sceneName: 'intro', slot: 1 }] as never);
        state.engine.saves.load.mockImplementationOnce(() => Promise.resolve()).mockResolvedValueOnce({ sceneName: 'intro' });
        const started = state.shell.start();
        state.click('Continue');
        await vi.waitFor(() => expect(state.status()).toBe('This save could not be read.'));
        expect(state.releases[0]).not.toHaveBeenCalled();
        state.click('Continue');
        await started;
        expect(state.acquireRenderSuspension).toHaveBeenCalledTimes(1);
        expect(state.releases[0]).toHaveBeenCalledTimes(1);
        state.shell.dispose();
    });

    it('disposes an open lease while scene loading is pending without restarting rendering later', async () => {
        const state = fixture();
        let complete!: () => void;
        state.engine.scenes.jumpToScene.mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
        const started = state.shell.start();
        state.click('New Game');
        state.shell.dispose();
        await started;
        complete();
        await Promise.resolve();
        await Promise.resolve();
        expect(state.engine.start).not.toHaveBeenCalled();
        expect(state.releases[0]).toHaveBeenCalledTimes(1);
        expect(state.acquireRenderSuspension).toHaveBeenCalledTimes(1);
    });

    it('supports custom displays without rendering suspension', async () => {
        const state = fixture(true);
        const started = state.shell.start();
        state.click('New Game');
        await started;
        state.input.open();
        state.click('Resume');
        state.shell.dispose();
        expect(state.acquireRenderSuspension).not.toHaveBeenCalled();
        expect(state.root.hidden).toBe(true);
    });
});


it('stages a settings language change until New Game or Load and keeps history as displayed', async () => {
    const localizer = createRuntimeLocalization({ defaultLocale: 'fr', locales: { en: { locale: 'en', namespaces: {} }, fr: { locale: 'fr', namespaces: {} } } });
    const h = fixture(false, localizer);
    void h.shell.start();
    h.click('Settings');
    const settings = vi.mocked(buildPlayerSettings).mock.calls.at(-1)!;
    settings[2]({ ...settings[1], locale: { kind: 'locale', locale: 'en' } });
    expect(localizer.getSelection()).toEqual({ kind: 'locale', locale: 'fr' });
    h.click('Back');
    h.click('New Game');
    for (let index = 0; index < 10; index++) await Promise.resolve();
    expect(localizer.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
    expect(h.engine.history.getAll()[0].text).toBe('The current line.');
    h.input.open();
    h.click('Settings');
    const nextSettings = vi.mocked(buildPlayerSettings).mock.calls.at(-1)!;
    nextSettings[2]({ ...nextSettings[1], locale: { kind: 'locale', locale: 'fr' } });
    expect(localizer.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
    h.click('Back');
    h.click('Load');
    h.engine.saves.getMeta.mockReturnValue({ sceneName: 'intro' });
    h.engine.saves.load.mockResolvedValue({ sceneName: 'intro' });
    h.click('Back');
    h.click('Load');
    h.click('Slot 1');
    h.click('Confirm');
    for (let index = 0; index < 10; index++) await Promise.resolve();
    expect(localizer.getSelection()).toEqual({ kind: 'locale', locale: 'fr' });
    h.shell.dispose();
});


it('keeps the previous active language when save validation fails, including after Resume', async () => {
    const localization = createRuntimeLocalization({ defaultLocale: 'en', locales: { en: { locale: 'en', namespaces: {} }, fr: { locale: 'fr', namespaces: {} } } });
    const h = fixture(false, localization);
    void h.shell.start();
    h.click('New Game');
    for (let index = 0; index < 10; index++) await Promise.resolve();
    h.input.open(); h.click('Settings');
    const settings = vi.mocked(buildPlayerSettings).mock.calls.at(-1)!;
    settings[2]({ ...settings[1], locale: { kind: 'locale', locale: 'fr' } });
    h.click('Back');
    h.engine.saves.getMeta.mockReturnValue({ sceneName: 'intro' });
    h.engine.saves.load.mockResolvedValue({ sceneName: 'intro' });
    h.engine.applySaveState.mockRejectedValueOnce(new Error('Required background asset is missing'));
    h.click('Load'); h.click('Slot 1'); h.click('Confirm');
    for (let index = 0; index < 12; index++) await Promise.resolve();
    expect(h.status()).toContain('Required background asset is missing');
    expect(localization.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
    h.click('Cancel'); h.click('Back'); h.click('Resume');
    expect(localization.getSelection()).toEqual({ kind: 'locale', locale: 'en' });
    h.shell.dispose();
});


it('awaits Step back while retaining all menu leases, fences duplicate actions and closes after success', async () => {
    const h = fixture(); const started = h.shell.start(); h.click('New Game'); await started; await Promise.resolve(); h.input.open();
    let finish!: () => void;
    h.engine.restoreCheckpoint.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    h.click('Step back'); h.click('Step back'); h.input.back();
    expect(h.engine.restoreCheckpoint).toHaveBeenCalledTimes(1);
    expect(h.root.hidden).toBe(false); expect(h.releases[1]).not.toHaveBeenCalled();
    finish(); await vi.waitFor(() => expect(h.root.hidden).toBe(true));
    expect(h.releases[1]).toHaveBeenCalledTimes(1); h.shell.dispose();
});

it('selects distinct repeated moments by handle and refreshes pruned future moments after presentation failure', async () => {
    const h = fixture(); const started = h.shell.start(); h.click('New Game'); await started; await Promise.resolve();
    const first = {}, second = {};
    const metadata = { speaker: 'A', text: 'Again' };
    h.engine.checkpoints.list.mockReturnValue([{ handle: first, metadata }, { handle: second, metadata }]);
    h.input.open(); h.click('History');
    h.engine.restoreCheckpoint.mockImplementationOnce(() => {
        h.engine.checkpoints.list.mockReturnValue([{ handle: first, metadata }]);
        return Promise.reject(new Error('Story restored; presentation failed.'));
    });
    h.click('1. A: Again');
    await vi.waitFor(() => expect(h.status()).toBe('Story restored; presentation failed.'));
    expect(h.engine.restoreCheckpoint).toHaveBeenCalledWith(first);
    expect(h.root.querySelectorAll().some(node => node.textContent === '2. A: Again')).toBe(false);
    expect(h.root.hidden).toBe(false); expect(h.releases[1]).not.toHaveBeenCalled();
    h.click('1. A: Again'); await vi.waitFor(() => expect(h.root.hidden).toBe(true)); h.shell.dispose();
});

it('does not close or reenable canvas input after disposal during rollback', async () => {
    const h = fixture(); const started = h.shell.start(); h.click('New Game'); await started; await Promise.resolve(); h.input.open();
    let finish!: () => void; h.engine.restoreCheckpoint.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    h.click('Step back'); h.shell.dispose(); const count = h.engine.setInputEnabled.mock.calls.length;
    finish(); await Promise.resolve(); await Promise.resolve();
    expect(h.engine.setInputEnabled).toHaveBeenCalledTimes(count); expect(h.releases[1]).toHaveBeenCalledTimes(1);
});

it.each([false, true])('reports optional history omission after a successful save: %s', async omitted => {
    const h = fixture();
    if (omitted) h.engine.saves.save.mockReturnValue({ historyOmitted: true });
    const started = h.shell.start(); h.click('New Game'); await started;
    await vi.waitFor(() => expect(h.root.children[0].attributes.has('aria-busy')).toBe(false));
    h.input.open(); h.click('Save'); h.click('Slot 1');
    await vi.waitFor(() => expect(h.status()).toBe(`Saved to slot 1.${omitted ? ' Earlier moments omitted because save storage is full.' : ''}`));
    expect(h.engine.saves.save).toHaveBeenCalledExactlyOnceWith(1); h.shell.dispose();
});
