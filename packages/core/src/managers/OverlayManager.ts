import { Container, FederatedPointerEvent, Graphics, Text } from 'pixi.js';

import type {
    IDisplayManager,
    IEventBus,
} from '../interfaces/managers';
import type { NavigationDirection } from '../interfaces/managers';
import type {
    IOverlayConfigProvider,
    IThemeProvider,
} from '../interfaces/providers';
import type { MenuPanel } from '../types';

import { PanelFocusManager } from '../ui/PanelFocusManager';
import { createButton, registerFocusableButton } from '../ui/UIComponents';

export interface OverlayConfig {
    backgroundAlpha?: number;
    backgroundColor?: number;
    buttonAlpha?: number;
    buttonColor?: number;
    buttonHeight?: number;
    buttonHoverColor?: number;
    buttonSpacing?: number;
    buttonWidth?: number;
    fontFamily?: string;
    fontSize?: number;
    textColor?: number;
    uiScale?: number;
}

export interface OverlayManagerDeps {
    display: Pick<IDisplayManager, 'height' | 'width'>;
    events: Pick<IEventBus, 'off' | 'on'>;
    overlayConfigProvider: IOverlayConfigProvider;
    overlayLayer: Container;
    themeProvider: IThemeProvider;
}

type OverlayPresentation = { current: (root: Container) => boolean; layer: Container; roots: () => Container[] };
const presentations = new WeakMap<object, OverlayPresentation>();

export class OverlayManager {
    public config: Required<OverlayConfig>;
    public get focus(): PanelFocusManager {
        if (!this._focus) {
            this._focus = new PanelFocusManager();
        }
        return this._focus;
    }
    public get isOpen(): boolean {
        return this._isOpen;
    }
    private _focus: PanelFocusManager | undefined;
    private _isOpen = false;
    private _onBack: (() => void) | undefined;
    private _onConfirm: (() => void) | undefined;
    private _onNavigate: ((direction: NavigationDirection) => void) | undefined;
    private acquirePlaybackPause: (() => () => void) | undefined;
    private busy = 0;
    private container: Container | undefined;
    private readonly deps: OverlayManagerDeps;
    private panelContainer: Container | undefined;
    private panels: MenuPanel[] = [];
    private releasePlaybackPause: (() => void) | undefined;
    private sceneLoadingText: Text | undefined;

    constructor(deps: OverlayManagerDeps) {
        this.deps = deps;
        this.config = this.deps.overlayConfigProvider.getConfig();
        if (Object.getPrototypeOf(this) === OverlayManager.prototype) {
            const layer = deps.overlayLayer;
            const roots = () => [this.container, this.panelContainer].filter((root): root is Container => root !== undefined);
            presentations.set(this, { current: root => this._isOpen && this.deps.overlayLayer === layer && roots().includes(root), layer, roots });
        }

        const events = this.deps.events;
        events.on('menu:toggle', this.onMenuToggle);
        events.on('scene:loading', this.onSceneLoading);
        events.on('scene:loaded', this.onSceneLoaded);
    }

    public acquireBusy(): () => void {
        this.busy++;
        let released = false;
        return () => { if (!released) { released = true; this.busy = Math.max(0, this.busy - 1); } };
    }

    public close() {
        if (!this._isOpen || this.busy > 0) return;
        this._isOpen = false;
        this.unsubscribeInput();
        this.clearAll();
        this.releasePlaybackPause?.();
        this.releasePlaybackPause = undefined;
    }

    public closePanel() {
        if (this.panelContainer) {
            this.panelContainer.destroy({ children: true });
            this.panelContainer = undefined;
        }
    }

    public configurePlaybackPause(acquire: () => () => void): void {
        this.acquirePlaybackPause = acquire;
    }

    public destroy() {
        this.busy = 0;
        this.close();
        const events = this.deps.events;
        events.off('menu:toggle', this.onMenuToggle);
        events.off('scene:loading', this.onSceneLoading);
        events.off('scene:loaded', this.onSceneLoaded);
    }

    public hasPanel(id: string): boolean {
        return this.panels.some(panel => panel.id === id);
    }

    public open() {
        if (this._isOpen) return;
        this.releasePlaybackPause = this.acquirePlaybackPause?.();
        this._isOpen = true;
        this.subscribeInput();
        this.showMainMenu();
    }

    public registerPanel(panel: MenuPanel) {
        if (!this.panels.some(p => p.id === panel.id)) {
            this.panels.push(panel);
        }
    }

    public removePanel(id: string) {
        this.panels = this.panels.filter(p => p.id !== id);
    }

    public scale(value: number): number {
        return Math.round(value * this.config.uiScale);
    }

    /*
    public setFocus(fm: PanelFocusManager) {
        this._focus = fm;
    }
    */

    public showPanel(panel: MenuPanel) {
        if (this.busy > 0) return;
        this.config = this.deps.overlayConfigProvider.getConfig();
        if (this.panelContainer) this.closePanel();

        if (this.container) this.container.visible = false;
        
        this._focus = new PanelFocusManager();
        this._focus.onBack = this.handlePanelBack.bind(this);

        const { container } = panel.build({
            display: {
                height: this.deps.display.height,
                width: this.deps.display.width,
            },
            focus: this._focus,
            onClose: this.handlePanelBack.bind(this),
            overlayConfig: this.config,
            theme: this.deps.themeProvider.getTheme(),
        });

        this.panelContainer = container;
        this.deps.overlayLayer.addChild(this.panelContainer);

        this._focus.focusInitial(0);
    }

    public toggle() {
        if (this._isOpen) this.close();
        else this.open();
    }

    private clearAll() {
        this.closePanel();
        if (this.container) {
            this.container.destroy({ children: true });
            this.container = undefined;
        }
        this.hideSceneLoading();
    }
    private handlePanelBack() {
        if (this.busy > 0) return;
        this.closePanel();
        if (this.container) this.container.visible = true;
        this.rebuildMainMenuFocus();
    }

    private hideSceneLoading() {
        if (!this.sceneLoadingText) return;
        this.sceneLoadingText.destroy();
        this.sceneLoadingText = undefined;
    }

    private readonly onMenuToggle = () => this.toggle();

    private readonly onSceneLoaded = () => this.hideSceneLoading();

    private readonly onSceneLoading = (sceneName: string) => this.showSceneLoading(sceneName);

    private rebuildMainMenuFocus() {
        this.showMainMenu();
    }


    private showMainMenu() {
        this.clearAll();
        this.config = this.deps.overlayConfigProvider.getConfig();

        const w = this.deps.display.width;
        const h = this.deps.display.height;
        const theme = this.deps.themeProvider.getTheme();

        this.container = new Container();
        this.container.eventMode = 'static';

        const bg = new Graphics()
            .rect(0, 0, w, h)
            .fill({ alpha: this.config.backgroundAlpha, color: this.config.backgroundColor });
        bg.eventMode = 'static';
        bg.on('pointerdown', (event: FederatedPointerEvent) => event.stopPropagation());
        this.container.addChild(bg);

        const title = new Text({
            style: {
                fill: this.config.textColor,
                fontFamily: this.config.fontFamily,
                fontSize: this.config.fontSize + 10,
                fontWeight: 'bold'
            },
            text: 'PAUSED'
        });
        title.anchor.set(0.5);
        title.position.set(w / 2, 35);
        this.container.addChild(title);

        const buttons: { action: () => void; label: string; }[] = [];
        for (const panel of this.panels) {
            buttons.push({ action: () => this.showPanel(panel), label: panel.label });
        }
        buttons.push({ action: () => this.close(), label: 'Resume' });

        this._focus = new PanelFocusManager();
        this._focus.onBack = () => this.close();

        const menuConfig = { ...this.config };
        menuConfig.buttonHeight = Math.min(menuConfig.buttonHeight, Math.max(24, (h - 140) / buttons.length - menuConfig.buttonSpacing));
        menuConfig.fontSize = Math.min(menuConfig.fontSize, menuConfig.buttonHeight * 0.6);
        const totalHeight = buttons.length * (menuConfig.buttonHeight + menuConfig.buttonSpacing);
        let y = Math.max(95, (h / 2) - (totalHeight / 2));

        for (const { action, label } of buttons) {
            const button = createButton(theme, menuConfig, { label, x: w / 2, y }, action);
            this.container.addChild(button);
            registerFocusableButton(theme, menuConfig, this._focus, button, action);
            y += menuConfig.buttonHeight + menuConfig.buttonSpacing;
        }

        this._focus.focusInitial(0);
        this.deps.overlayLayer.addChild(this.container);
    }

    private showSceneLoading(sceneName: string) {
        this.hideSceneLoading();
        this.config = this.deps.overlayConfigProvider.getConfig();

        const label = sceneName ? `Loading ${sceneName}...` : 'Loading...';
        const loadingText = new Text({
            style: {
                fill: this.config.textColor,
                fontFamily: this.config.fontFamily,
                fontSize: this.scale(16)
            },
            text: label
        });
        loadingText.anchor.set(1, 1);
        const display = this.deps.display;
        loadingText.position.set(display.width - this.scale(20), display.height - this.scale(20));
        this.sceneLoadingText = loadingText;
        this.deps.overlayLayer.addChild(loadingText);
    }

    private subscribeInput() {
        this._onNavigate = (direction: NavigationDirection) => {
            this._focus?.navigate(direction);
        };
        this._onConfirm = () => {
            this._focus?.confirm();
        };
        this._onBack = () => {
            this._focus?.back();
        };
        const events = this.deps.events;
        events.on('input:navigate', this._onNavigate);
        events.on('input:confirm', this._onConfirm);
        events.on('input:back', this._onBack);
    }

    private unsubscribeInput() {
        const events = this.deps.events;
        if (this._onNavigate) {
            events.off('input:navigate', this._onNavigate);
            this._onNavigate = undefined;
        }
        if (this._onConfirm) {
            events.off('input:confirm', this._onConfirm);
            this._onConfirm = undefined;
        }
        if (this._onBack) {
            events.off('input:back', this._onBack);
            this._onBack = undefined;
        }
        this._focus = undefined;
    }
}

export function preserveOverlayPresentation(overlay: object, clear: () => void, owns: () => boolean): void {
    const presentation = presentations.get(overlay);
    if (!presentation) { if (owns()) clear(); return; }
    const { layer } = presentation;
    const roots = presentation.roots().filter(root => !root.destroyed && root.parent === layer);
    try {
        for (const root of roots) root.removeFromParent();
        if (owns()) clear();
    } finally {
        for (const root of roots) {
            if (!layer.destroyed && !root.destroyed && !root.parent && presentation.current(root)) layer.addChild(root);
        }
    }
}
