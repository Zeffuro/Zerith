import type { RuntimeCheckpointHandle, RuntimeLocalization } from '@zeffuro/zerith-core';
import type { DialogueHandler, Engine, SaveResult } from '@zeffuro/zerith-core';

import type { PlayerDisplayControls } from './desktopDisplayControls';
import type { PlayerPreferences } from './playerPreferences';
import type { PlayerPauseAction, PlayerShellConfig, PlayerTitleAction } from './playerShellConfig';

import { addPlayerButtonArt } from './playerButtonArt';
import { createPlayerLocaleLoader } from './playerLocaleLoad';
import { applyPlayerPreferences, resetPlayerPreferences, writePlayerPreferences } from './playerPreferences';
import { installPlayerReadSkip } from './playerReadSkip';
import { applyPlayerShellAccessibility, applyPlayerShellAppearance } from './playerShellAppearance';
import { button, element, focusable } from './playerShellDom';
import { installPlayerShellInput } from './playerShellInput';
import { buildPlayerSettings } from './playerShellSettings';
import './playerShell.css';

export interface PlayerShell {
    dispose(): void;
    openMenu?: () => void;
    start(): Promise<void>;
}

export interface PlayerShellContext {
    androidTouchControls?: boolean;
    baseUrl: string;
    canvas: HTMLCanvasElement;
    characters?: Readonly<Record<string, string>>;
    commitSave?: (slot: number, save: () => SaveResult | void) => Promise<SaveResult | void>;
    config: PlayerShellConfig;
    defaults: PlayerPreferences;
    display: PlayerDisplayControls;
    engine: Engine;
    gameplayControls?: HTMLElement;
    localization?: RuntimeLocalization;
    preferences: PlayerPreferences;
    setGameplaySuspended?: (suspended: boolean) => boolean | void;
    startScene: string;
    stopAccessibilitySpeech?: () => void;
    warning?: string;
}

type Action = PlayerPauseAction | PlayerTitleAction;
type View = 'confirm' | 'history' | 'load' | 'pause' | 'save' | 'settings' | 'title';
const LABELS: Record<Action, string> = {
    continue: 'Continue', history: 'History', load: 'Load', 'new-game': 'New Game',
    resume: 'Resume', save: 'Save', settings: 'Settings', title: 'Return to title',
};

export function createDefaultPlayerShell(context: PlayerShellContext): PlayerShell {
    const { baseUrl, canvas, config, defaults, display, engine, startScene } = context;
    const root = element('div', 'zerith-player-shell');
    const panel = element('section', 'zerith-shell-panel');
    const header = element('header', 'zerith-shell-header');
    const heading = element('h1');
    heading.id = 'zerith-shell-heading';
    const content = element('div', 'zerith-shell-content');
    const status = element('p', 'zerith-shell-status');
    status.setAttribute('role', 'status');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', heading.id);
    header.append(heading);
    panel.append(header, content, status);
    root.append(panel);
    applyPlayerShellAppearance(root, config);
    if (config.background) {
        const background = element('img', 'zerith-shell-background');
        background.src = new URL(config.background, baseUrl).toString();
        background.alt = '';
        root.prepend(background);
    }
    root.hidden = true;
    const stage = canvas.parentElement;
    const touchStage = context.androidTouchControls ? stage : undefined;
    touchStage?.classList.add('zerith-android-stage');
    const touchMenu = touchStage && context.gameplayControls?.querySelector<HTMLButtonElement>('.zerith-story-menu');
    const menuArt = touchMenu ? addPlayerButtonArt(touchMenu, 'menu', config.buttonArt, baseUrl) : undefined;
    (stage ?? document.body).append(root);
    document.title = config.title;
    let view: View = 'title';
    let origin: 'pause' | 'title' = 'title';
    let preferences = { ...context.preferences };
    let warning = context.warning ?? '';
    let releaseRenderSuspension: (() => void) | undefined;
    let releaseSuspension: (() => void) | undefined;
    let releaseVoicePause: (() => void) | undefined;
    let disposeView: (() => void) | undefined;
    let busy = false;
    let disposed = false;
    let pendingFocusKey: string | undefined;
    let nextFocusId = 0;
    const focusIds = new WeakMap<object, string>();
    const focusId = (target: object) => {
        const known = focusIds.get(target);
        if (known) return known;
        const id = `history-${++nextFocusId}`;
        focusIds.set(target, id);
        return id;
    };
    let confirmation: { accept: () => void; cancel: () => void; message: string } | undefined;
    let resolveStart: (() => void) | undefined;
    const started = new Promise<void>(resolve => { resolveStart = resolve; });
    const localeLoader = createPlayerLocaleLoader(context.localization, () => engine.flow.acquireSuspension?.());
    const dialogue = engine.getHandler('dialogue') as DialogueHandler | undefined;
    const stopAccessibilitySpeech = context.stopAccessibilitySpeech ?? (() => globalThis.speechSynthesis?.cancel());
    const apply = () => {
        applyPlayerShellAccessibility(root, preferences);
        if (touchStage) touchStage.dataset.highContrast = String(preferences.highContrast);
        applyPlayerPreferences(engine, preferences, dialogue);
        if (!preferences.selfVoicing) stopAccessibilitySpeech();
    };
    apply();

    const releaseRendering = () => {
        const release = releaseRenderSuspension;
        releaseRenderSuspension = undefined;
        release?.();
    };
    const focusControl = (key?: string) => {
        const controls = focusable(root);
        (controls.find(node => key !== undefined && node.dataset.focusKey === key) ?? controls[0])?.focus();
    };
    const close = () => {
        if (disposed) return;
        engine.stopHistoryVoice?.();
        disposeView?.();
        disposeView = undefined;
        root.hidden = true;
        canvas.inert = false;
        engine.overlay.close();
        releaseSuspension?.();
        releaseSuspension = undefined;
        releaseVoicePause?.();
        releaseVoicePause = undefined;
        releaseRendering();
        engine.setInputEnabled(true);
        if (context.setGameplaySuspended?.(false) !== true) canvas.focus();
    };
    const show = (next: View, focusKey?: string) => {
        if (disposed) return;
        if (view === 'history' && next !== 'history') engine.stopHistoryVoice?.();
        engine.setSkipping(undefined);
        if (root.hidden) {
            releaseSuspension = engine.flow.acquireSuspension?.();
            releaseVoicePause = engine.acquireVoicePause();
            releaseRenderSuspension = engine.display.acquireRenderSuspension?.();
            engine.setInputEnabled(false);
            engine.overlay.close();
            stopAccessibilitySpeech();
            context.setGameplaySuspended?.(true);
            canvas.inert = true;
            root.hidden = false;
        }
        view = next;
        if (busy) pendingFocusKey = focusKey;
        render(focusKey);
    };
    const goBack = () => {
        if (busy) return;
        if (view === 'confirm') confirmation?.cancel();
        else if (view === 'pause') close();
        else if (view !== 'title') show(origin, view);
    };
    const openPause = () => {
        if (!engine.isStarted || !root.hidden) return;
        origin = 'pause';
        show('pause');
    };
    const confirm = (message: string, from: string, accept: () => void) => {
        const previous = view;
        confirmation = { accept, cancel: () => show(previous, from), message };
        show('confirm');
    };
    const run = async (focusKey: string, action: () => Promise<void> | void) => {
        if (busy || disposed) return;
        busy = true;
        pendingFocusKey = focusKey;
        status.textContent = '';
        const buttons = [...root.querySelectorAll<HTMLButtonElement>('button')];
        const previousDisabled = buttons.map(node => node.disabled);
        for (const node of buttons) node.disabled = true;
        panel.setAttribute('aria-busy', 'true');
        try { await action(); }
        catch (error) {
            warning = error instanceof Error ? error.message : 'The game could not complete that action.';
            if (!disposed && !root.hidden && (view === 'history' || view === 'pause')) render(focusKey);
        }
        finally {
            busy = false;
            panel.removeAttribute('aria-busy');
            if (!disposed && !root.hidden) {
                for (const [index, node] of buttons.entries()) { node.disabled = previousDisabled[index]; }
                status.textContent = warning;
                focusControl(pendingFocusKey);
            }
            pendingFocusKey = undefined;
        }
    };
    const begin = async () => {
        localeLoader.invalidate();
        engine.stop();
        engine.clear();
        context.localization?.setSelection(preferences.locale);
        await engine.scenes.jumpToScene(startScene);
        if (disposed) return;
        close();
        engine.start();
        resolveStart?.();
    };
    const load = async (slot: number) => {
        const loaded = await localeLoader.load(preferences.locale, async owns => {
            const saved = await engine.saves.load(slot);
            if (!owns()) return;
            if (!saved) throw new Error('This save could not be read.');
            if (!engine.scenes.hasScene(saved.sceneName)) throw new Error('The scene in this save is unavailable.');
            await engine.applySaveState(saved);
        });
        if (disposed || !loaded) return;
        close();
        engine.start();
        resolveStart?.();
    };
    const rollback = (handle: RuntimeCheckpointHandle, focusKey: string) => {
        warning = '';
        void run(focusKey, async () => {
            await engine.restoreCheckpoint(handle);
            if (!disposed) close();
        });
    };
    const latestSave = () => engine.saves.listSlots(config.saveSlots)
        .filter(meta => meta !== undefined)
        .filter(meta => engine.scenes.hasScene(meta.sceneName))
        .toSorted((a, b) => b.savedAt - a.savedAt)[0];
    const perform = (action: Action) => {
        warning = '';
        switch (action) {
        case 'continue': {
            const latest = latestSave();
            if (latest) void run(action, () => load(latest.slot));
        
        break;
        }
        case 'new-game': {
        void run(action, begin);
        break;
        }
        case 'resume': {
        close();
        break;
        }
        case 'title': {
            confirm('Return to the title menu? Progress since your last save will be lost.', action, () => {
                engine.stop();
                engine.clear();
                origin = 'title';
                show('title');
            });
        
        break;
        }
        default: { show(action);
        }
        }
    };
    const render = (focusKey?: string) => {
        disposeView?.();
        disposeView = undefined;
        content.replaceChildren();
        header.replaceChildren(heading);
        root.dataset.view = view;
        root.dataset.origin = origin;
        panel.removeAttribute('aria-describedby');
        status.textContent = warning;
        if (view === 'title' || view === 'pause') {
            heading.textContent = view === 'title' ? config.title : 'Paused';
            if (view === 'title' && config.subtitle) content.append(element('p', 'zerith-shell-subtitle', config.subtitle));
            const actions = view === 'title' ? config.titleActions : config.pauseActions;
            const menu = element('nav', 'zerith-shell-menu');
            menu.setAttribute('aria-label', view === 'title' ? 'Title menu' : 'Pause menu');
            for (const action of actions) {
                const control = button(config.actionLabels?.[action] ?? LABELS[action], () => perform(action));
                control.dataset.focusKey = action;
                if (action === 'continue') control.disabled = !latestSave();
                if (action === 'settings') addPlayerButtonArt(control, 'settings', config.buttonArt, baseUrl);
                menu.append(control);
            }
            if (view === 'pause') {
                const back = button('Step back', () => {
                    const handle = engine.checkpoints.backTarget();
                    if (handle) rollback(handle, 'step-back');
                });
                back.dataset.focusKey = 'step-back';
                back.disabled = !engine.checkpoints.backTarget();
                menu.append(back);
            }
            content.append(menu);
            if (view === 'title') content.append(element('p', 'zerith-shell-note', touchStage
                ? 'Tap the menu icon in the top-right corner while playing to access saves and settings.'
                : `Press ${engine.config.input?.menuKey ?? 'Escape'}, right-click, or touch and hold to open the game menu.`));
        } else {
            const titles = { confirm: 'Confirm', history: 'History', load: 'Load game', save: 'Save game', settings: 'Settings' };
            heading.textContent = titles[view];
            if (view !== 'confirm') {
                const back = button('Back', goBack);
                back.dataset.focusKey = 'back';
                addPlayerButtonArt(back, 'back', config.buttonArt, baseUrl);
                header.append(back);
            }
            if (view === 'settings') {
                disposeView = buildPlayerSettings(content, preferences, next => {
                    preferences = next;
                    apply();
                    const result = writePlayerPreferences(config.rememberSettings ? engine.config.storage : undefined, preferences);
                    warning = result.warning ?? '';
                    status.textContent = warning;
                }, () => {
                    const result = resetPlayerPreferences(config.rememberSettings ? engine.config.storage : undefined, defaults);
                    preferences = result.preferences;
                    warning = result.warning ?? '';
                    apply();
                    render('reset-settings');
                }, display, origin === 'pause' ? () => { close(); engine.setSkipping(preferences.skipMode); } : undefined,
                context.localization, context.characters, engine.theme.boxAlpha);
            } else if (view === 'confirm' && confirmation) {
                const message = element('p', 'zerith-shell-confirmation', confirmation.message);
                message.id = 'zerith-shell-confirmation';
                panel.setAttribute('aria-describedby', message.id);
                const accept = button('Confirm', confirmation.accept);
                accept.dataset.focusKey = 'confirm';
                content.append(message, button('Cancel', confirmation.cancel), accept);
            } else if (view === 'history') {
                if (origin === 'pause') {
                    content.append(element('h2', undefined, 'Earlier moments'));
                    const moments = engine.checkpoints.list();
                    if (moments.length === 0) content.append(element('p', 'zerith-shell-note', 'No earlier moments are available yet.'));
                    else content.append(element('p', 'zerith-shell-note', 'Choose a moment to return to. Later progress will be replaced.'));
                    for (const [index, moment] of moments.toReversed().entries()) {
                        const { speaker, text } = moment.metadata;
                        const label = `${moments.length - index}. ${speaker ? `${speaker}: ` : ''}${text || 'Story moment'}`;
                        const key = focusId(moment.handle);
                        const control = button(label, () => rollback(moment.handle, key));
                        control.dataset.focusKey = key;
                        content.append(control);
                    }
                    content.append(element('h2', undefined, 'Dialogue history'));
                }
                const entries = engine.history.getAll();
                if (entries.length === 0) content.append(element('p', 'zerith-shell-note', 'No dialogue yet.'));
                for (const entry of entries) {
                    const line = element('article', 'zerith-shell-history');
                    line.append(element('h3', undefined, entry.speaker), element('p', undefined, entry.text));
                    if (entry.readState) line.append(element('span', 'zerith-shell-note', entry.readState.wasRead ? 'Previously read' : 'New line'));
                    if (entry.voice) {
                        const replay = button('Replay voice', () => {
                            const locale = context.localization?.getSelection();
                            const owns = () => !disposed && !busy && view === 'history' && !root.hidden && !root.inert
                                && context.localization?.getSelection() === locale;
                            status.textContent = '';
                            void engine.playHistoryVoice(entry, owns).then(result => {
                                if (result?.reason === 'failed' && owns()) status.textContent = 'The recorded voice could not be played.';
                            });
                        });
                        replay.setAttribute('aria-label', `Replay voice for ${entry.speaker}: ${entry.text.slice(0, 80)}`);
                        replay.dataset.focusKey = focusId(entry);
                        line.append(replay);
                    }
                    content.append(line);
                }
            } else buildSlots();
        }
        if (!busy) focusControl(focusKey);
    };
    const buildSlots = () => {
        const slots = element('div', 'zerith-shell-slots');
        for (let slot = 1; slot <= config.saveSlots; slot++) {
            const key = `slot-${slot}`;
            const meta = engine.saves.getMeta(slot);
            const row = button(`Slot ${slot}`, () => {
                warning = '';
                if (view === 'save') {
                    const save = () => { void run(view === 'confirm' ? 'confirm' : key, async () => {
                        const write = () => engine.saves.save(slot);
                        const result = context.commitSave ? await context.commitSave(slot, write) : write();
                        warning = `Saved to slot ${slot}.${result?.historyOmitted ? ' Earlier moments omitted because save storage is full.' : ''}`;
                        show('save', key);
                    }); };
                    if (engine.saves.hasSlot(slot)) confirm(`Replace the save in slot ${slot}?`, key, save);
                    else save();
                } else {
                    const accept = () => { void run(view === 'confirm' ? 'confirm' : key, () => load(slot)); };
                    if (origin === 'pause') confirm('Load this save? Progress since your last save will be lost.', key, accept);
                    else accept();
                }
            });
            row.classList.add('zerith-shell-slot');
            row.dataset.focusKey = key;
            row.disabled = view === 'load' && (!meta || !engine.scenes.hasScene(meta.sceneName));
            if (meta) {
                row.append(element('span', 'zerith-shell-save-date', new Date(meta.savedAt).toLocaleString()),
                    element('span', 'zerith-shell-save-preview', meta.previewText || meta.sceneName));
            } else row.append(element('span', 'zerith-shell-save-preview', engine.saves.hasSlot(slot) ? 'Unreadable save' : 'Empty'));
            slots.append(row);
        }
        content.append(slots);
    };
    const onCheckpointsChanged = () => {
        if (!disposed && !busy && !root.hidden && origin === 'pause' && (view === 'pause' || view === 'history')) {
            render((document.activeElement as HTMLElement | null)?.dataset?.focusKey);
        }
    };
    engine.events.on('checkpoint:changed', onCheckpointsChanged);
    const onMenuToggle = () => { engine.overlay.close(); if (root.hidden) openPause(); else goBack(); };
    engine.events.on('menu:toggle', onMenuToggle);
    const openSlots = (action: 'load' | 'save') => {
        if (!engine.isStarted || !root.hidden || !config.pauseActions.includes(action)) return;
        origin = 'pause';
        show(action);
    };
    const disposeInput = installPlayerShellInput({
        back: goBack, canAdvanceTouch: () => engine.flow.currentInteraction !== 'choice'
            && (!touchStage || (!engine.isPaused && !engine.overlay.isOpen && !engine.flow.isRestoringPresentation)), canvas,
        gameplayControls: context.gameplayControls, input: engine.config.input,
        isBusy: () => busy, isOpen: () => !root.hidden,
        load: () => openSlots('load'),
        next: () => { if (engine.isStarted) { engine.events.emit('input:skip'); engine.events.emit('input:next'); } }, open: openPause,
        root,
        save: () => openSlots('save'),
        touchStage,
    });
    const disposeReadSkip = installPlayerReadSkip({
        getMode: () => preferences.skipMode,
        isEnabled: () => !disposed && root.hidden && engine.isStarted,
        setSkipping: mode => engine.setSkipping(mode),
    });
    return {
        dispose: () => {
            disposed = true;
            engine.stopHistoryVoice?.();
            localeLoader.dispose();
            disposeView?.();
            disposeInput();
            disposeReadSkip();
            engine.events.off('menu:toggle', onMenuToggle);
            engine.events.off('checkpoint:changed', onCheckpointsChanged);
            releaseSuspension?.();
            releaseVoicePause?.();
            releaseRendering();
            canvas.inert = false;
            if (touchStage) {
                touchStage.classList.remove('zerith-android-stage');
                delete touchStage.dataset.highContrast;
            }
            menuArt?.remove();
            root.remove();
            resolveStart?.();
        },
        openMenu: openPause,
        start: () => { origin = 'title'; show('title'); return started; },
    };
}
