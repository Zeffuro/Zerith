import { Container, Graphics, Text } from 'pixi.js';

import type { IDisplayManager } from '../interfaces/managers';
import type { PresentationAccessibility } from '../runtime/presentationAccessibility';
import type { BaseCommand, CommandHandler, ExecutionContext } from '../types';
import type { Theme } from '../utils/Theme';

import { stageTextScale } from '../runtime/presentationAccessibility';
import { presentationExecutionSignal } from '../runtime/presentationExecution';

export interface ScreenTextCommand extends BaseCommand {
    duration?: number;
    style?: 'caption' | 'card' | 'title';
    text: string;
    type: 'screen_text';
}

interface ScreenTextOptions {
    accessibility?: PresentationAccessibility;
    announce: (text: string) => void;
    font: () => string | undefined;
    interpolate: (text: string) => string;
    theme: Theme;
}

const layouts = {
    caption: { size: 1, width: 0.84, y: 0.83 },
    card: { size: 1.4, width: 0.68, y: 0.5 },
    title: { size: 2, width: 0.84, y: 0.27 },
};

export class ScreenTextHandler implements CommandHandler<ScreenTextCommand> {
    public autoNext = true;
    public type = 'screen_text' as const;
    #cancel?: () => void;
    #revision = 0;
    private readonly display: IDisplayManager;
    private readonly options: ScreenTextOptions;

    constructor(display: IDisplayManager, options: ScreenTextOptions) {
        this.display = display;
        this.options = options;
    }

    public destroy(): void {
        this.reset();
    }

    public async execute(command: ScreenTextCommand, context?: ExecutionContext): Promise<void> {
        const signal = presentationExecutionSignal(context);
        if (signal?.aborted) return;
        const revision = ++this.#revision;
        const current = () => this.#revision === revision && !signal?.aborted;
        this.#cancel?.();
        if (!current()) return;

        const duration = command.duration ?? 1500;
        if (duration <= 0) return;
        const text = this.options.interpolate(command.text);
        if (!current()) return;
        const layer = this.display.getLayer('ui');
        if (!current()) return;
        const font = this.options.font();
        if (!current()) return;
        const { panel, update } = this.createPanel(text, command.style ?? 'card', font);
        if (!current()) {
            panel.destroy({ children: true });
            return;
        }
        let settle: () => void;
        const releaseAppearance = this.options.accessibility?.subscribe(update);
        const releaseViewport = this.display.subscribeViewport?.(update);
        const completed = new Promise<void>(resolve => { settle = resolve; });
        const cancel = () => {
            if (this.#cancel !== cancel) return;
            this.#cancel = undefined;
            signal?.removeEventListener('abort', cancel);
            releaseAppearance?.();
            releaseViewport?.();
            clearTimeout(timer);
            settle();
            if (!panel.destroyed) panel.destroy({ children: true });
        };
        const timer = setTimeout(cancel, duration);
        this.#cancel = cancel;
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            layer.addChild(panel);
            if (current()) this.options.announce(text);
            await completed;
        } finally {
            cancel();
        }
    }

    public reset(): void {
        this.#revision++;
        this.#cancel?.();
    }

    private createPanel(text: string, style: NonNullable<ScreenTextCommand['style']>, font?: string) {
        const { height, width } = this.display;
        const { theme } = this.options;
        const layout = layouts[style];
        const padding = Math.min(24, width * 0.025, height * 0.035);
        const label = new Text({
            style: {
                align: 'center',
                breakWords: true,
                fill: 0xFF_FF_FF,
                fontFamily: font ?? theme.fontFamily,
                fontWeight: style === 'title' ? 'bold' : 'normal',
                wordWrap: true,
                wordWrapWidth: width * layout.width,
            },
            text,
        });
        label.anchor.set(0.5);
        const background = new Graphics();
        const panel = new Container();
        panel.position.set(width / 2, height * layout.y);
        panel.addChild(background, label);

        const update = () => {
            if (panel.destroyed) return;
            const appearance = this.options.accessibility?.appearance;
            const highContrast = appearance?.highContrast === true;
            label.alpha = appearance?.textOpacity ?? 1;
            label.style.fontSize = (appearance?.textSize ?? theme.fontSize) * layout.size * stageTextScale(this.display, appearance?.uiScale);
            label.scale.set(1);
            const maxHeight = height * Math.min(layout.y, 1 - layout.y) * 2 - padding * 4;
            if (label.height > maxHeight && maxHeight > 0) label.scale.set(maxHeight / label.height);
            const boxWidth = label.width + padding * 2;
            const boxHeight = label.height + padding * 2;
            background.clear().roundRect(-boxWidth / 2, -boxHeight / 2, boxWidth, boxHeight, padding / 2)
                .fill({ alpha: appearance?.backgroundOpacity ?? (highContrast ? 1 : theme.boxAlpha), color: highContrast ? 0x00_00_00 : theme.boxColor })
                .stroke({ color: highContrast ? 0xFF_FF_FF : (style === 'title' ? theme.accentColor : theme.borderColor),
                    width: highContrast ? Math.max(2, theme.borderWidth) : theme.borderWidth });
        };
        update();
        return { panel, update };
    }
}
