import { Container, type FederatedPointerEvent, Graphics, Text, type TextStyleOptions } from 'pixi.js';

import type { IDisplayManager } from '../../interfaces/managers';
import type { PresentationAccessibility } from '../../runtime/presentationAccessibility';

import { stageTextScale } from '../../runtime/presentationAccessibility';
import { trackTouch } from '../../runtime/touchGesture';

export type ChoiceBounds = Readonly<{ height: number; width: number; x: number; y: number }>;

export interface ChoiceConfig {
    backgroundAlpha?: number;
    backgroundColor?: number;
    borderColor?: number;
    borderWidth?: number;
    selectedBackgroundAlpha?: number;
    selectedBackgroundColor?: number;
    selectedBorderColor?: number;
    textStyle?: Partial<TextStyleOptions>;
}

export interface ChoiceOption {
    label: string;
}

const presentations = new WeakMap<Container, () => boolean>();

export class ChoiceRenderer {
    readonly #accessibility?: PresentationAccessibility;
    readonly #onBounds?: (bounds?: ChoiceBounds) => void;
    #releaseLayout?: () => void;
    #selected = 0;
    private activeChoiceContainer: Container | undefined;
    private readonly config: Required<ChoiceConfig>;
    private readonly display: IDisplayManager;
    private fontFamily: string | undefined;
    private readonly options: { background: Graphics; button: Container; label: string; text: Text }[] = [];

    constructor(display: IDisplayManager, config: Required<ChoiceConfig>, accessibility?: PresentationAccessibility, onBounds?: (bounds?: ChoiceBounds) => void) {
        this.display = display;
        this.config = config;
        this.#accessibility = accessibility;
        this.#onBounds = onBounds;
    }

    public create(
        options: ChoiceOption[],
        onHover: (index: number) => void,
        onSelect: (index: number) => void,
    ): Container {
        this.destroy();

        const choiceContainer = new Container();
        this.activeChoiceContainer = choiceContainer;
        this.#selected = 0;
        let touch: { gesture: ReturnType<typeof trackTouch>; option: number } | undefined;
        const cancelTouch = (pointerId: number) => {
            if (touch?.gesture.pointerId === pointerId) touch = undefined;
        };

        for (const [index, option] of options.entries()) {
            const button = new Container();
            button.eventMode = 'static';
            button.cursor = 'pointer';

            const background = new Graphics();

            const text = new Text({
                style: {
                    align: 'center',
                    fill: 0xFF_FF_FF,
                    fontFamily: 'Arial',
                    fontSize: 28,
                    ...this.config.textStyle,
                    ...(this.fontFamily ? { fontFamily: this.fontFamily } : {})
                },
                text: option.label
            });
            text.anchor.set(0.5);

            button.addChild(background, text);
            this.options.push({ background, button, label: option.label, text });

            button.on('pointerover', () => {
                onHover(index);
            });

            button.on('pointerdown', (event: FederatedPointerEvent) => {
                event.stopPropagation();
                if (event.pointerType === 'touch') {
                    if (event.isPrimary) touch = { gesture: trackTouch(pointerSample(event)), option: index };
                    return;
                }
                onSelect(index);
            });
            button.on('globalpointermove', (event: FederatedPointerEvent) => {
                if (touch?.option === index) touch.gesture.move(event);
            });
            button.on('pointerup', (event: FederatedPointerEvent) => {
                if (event.pointerType !== 'touch' || touch?.option !== index || touch.gesture.pointerId !== event.pointerId) return;
                const { gesture } = touch;
                touch = undefined;
                event.stopPropagation();
                if (!this.display.canvas?.inert && gesture.isTap(pointerSample(event))) onSelect(index);
            });
            button.on('pointerupoutside', (event: FederatedPointerEvent) => {
                if (touch?.option === index) cancelTouch(event.pointerId);
            });

            choiceContainer.addChild(button);
        }

        const refresh = () => this.refreshLayout();
        refresh();
        const layer = this.display.getLayer('ui');
        presentations.set(choiceContainer, () => this.activeChoiceContainer === choiceContainer
            && choiceContainer.parent === layer && !layer.destroyed && layer.visible && layer.renderable
            && !choiceContainer.destroyed && choiceContainer.visible && choiceContainer.renderable
            && choiceContainer.children.length === this.options.length && this.options.every(({ background, button, label, text }, index) =>
                choiceContainer.children[index] === button && button.parent === choiceContainer && !button.destroyed && button.visible && button.renderable
                && button.children[0] === background && button.children[1] === text && !text.destroyed && text.visible && text.renderable && text.text === label));
        layer.addChild(choiceContainer);
        const releaseStyle = this.#accessibility?.subscribe(refresh);
        const releaseViewport = this.display.subscribeViewport?.(refresh);
        // Pixi does not forward native touch cancellation.
        const document = this.display.canvas?.ownerDocument;
        const onPointerCancel = (event: PointerEvent) => cancelTouch(event.pointerId);
        const onTouchCancel = (event: TouchEvent) => {
            for (const { identifier } of event.changedTouches) cancelTouch(identifier);
        };
        document?.addEventListener('pointercancel', onPointerCancel, true);
        document?.addEventListener('touchcancel', onTouchCancel, true);
        this.#releaseLayout = () => {
            releaseStyle?.();
            releaseViewport?.();
            document?.removeEventListener('pointercancel', onPointerCancel, true);
            document?.removeEventListener('touchcancel', onTouchCancel, true);
        };
        return choiceContainer;
    }

    public destroy(): void {
        const container = this.activeChoiceContainer;
        this.activeChoiceContainer = undefined;
        this.#releaseLayout?.();
        this.#releaseLayout = undefined;
        this.options.length = 0;
        if (container) {
            this.#onBounds?.();
            presentations.delete(container);
            if (!container.destroyed) container.destroy({ children: true });
        }
    }

    public setFontFamily(family?: string): void { this.fontFamily = family; }

    public setSelected(index: number): void {
        this.#selected = index;
        this.refreshLayout();
    }

    private refreshLayout(): void {
        if (!this.activeChoiceContainer || this.activeChoiceContainer.destroyed || this.options.length === 0) return;
        const appearance = this.#accessibility?.appearance;
        const uiScale = appearance?.uiScale ?? 1;
        const viewport = this.display.viewportScale ?? 1;
        const { height, width } = this.display;
        const buttonWidth = Math.min(600 * uiScale, width * (uiScale === 1 ? 0.75 : 0.9));
        const spacing = Math.min(15 * uiScale, height * 0.16 / this.options.length);
        const usableHeight = height * 0.94 - spacing * (this.options.length - 1);
        const rowHeight = Math.min(Math.max(60 * uiScale, 44 / viewport), usableHeight / this.options.length);
        const configuredSize = Number.parseFloat(String(this.config.textStyle.fontSize ?? 28));
        const textSize = appearance?.textSize === undefined ? configuredSize : appearance.textSize + 4;
        const fontSize = Math.max(1, Math.min(rowHeight * 0.62, textSize * stageTextScale(this.display, uiScale)));
        const demand = this.options.map(({ text }) => {
            text.alpha = appearance?.textOpacity ?? 1;
            text.style.fill = appearance?.highContrast ? 0xFF_FF_FF : this.config.textStyle.fill ?? 0xFF_FF_FF;
            text.style.fontSize = fontSize;
            text.style.wordWrap = true;
            text.style.breakWords = true;
            text.style.wordWrapWidth = Math.max(1, buttonWidth - 24);
            text.scale.set(1);
            return this.display.canvas?.isConnected ? Math.max(0, text.height / 0.86 - rowHeight) : 0;
        });
        const extra = demand.reduce((total, value) => total + value, 0);
        const ratio = extra > 0 ? Math.min(1, (usableHeight - rowHeight * this.options.length) / extra) : 0;
        const occupied = this.options.length * rowHeight + extra * ratio + spacing * (this.options.length - 1);
        const x = (width - buttonWidth) / 2;
        let y = (height - occupied) / 2;
        this.#onBounds?.({ height: occupied, width: buttonWidth, x, y });
        for (const [index, { background, button, text }] of this.options.entries()) {
            const buttonHeight = rowHeight + demand[index] * ratio;
            this.styleButton(background, buttonWidth, buttonHeight, index === this.#selected);
            button.position.set(x, y);
            text.position.set(buttonWidth / 2, buttonHeight / 2);
            if (this.display.canvas?.isConnected && text.height > buttonHeight * 0.86) text.scale.set(buttonHeight * 0.86 / text.height);
            y += buttonHeight + spacing;
        }
    }

    private styleButton(background: Graphics, width: number, height: number, selected: boolean): void {
        const appearance = this.#accessibility?.appearance;
        const highContrast = appearance?.highContrast === true;
        background.clear();
        background.roundRect(0, 0, width, height, 10);
        background.fill({
            alpha: appearance?.backgroundOpacity ?? (highContrast ? 1 : (selected ? this.config.selectedBackgroundAlpha : this.config.backgroundAlpha)),
            color: highContrast ? 0x00_00_00 : (selected ? this.config.selectedBackgroundColor : this.config.backgroundColor)
        });
        const borderWidth = highContrast ? Math.max(2, this.config.borderWidth) : this.config.borderWidth;
        if (borderWidth > 0) {
            background.stroke({
                color: highContrast ? (selected ? 0xFF_D5_4A : 0xFF_FF_FF) : (selected ? this.config.selectedBorderColor : this.config.borderColor),
                width: borderWidth
            });
        }
    }
}

export function captureChoiceRendering(container: Container): (() => boolean) | undefined {
    return presentations.get(container);
}

function pointerSample(event: FederatedPointerEvent) {
    const nativeEvent = event.nativeEvent;
    return {
        clientX: event.clientX,
        clientY: event.clientY,
        pointerId: event.pointerId,
        timeStamp: nativeEvent && 'timeStamp' in nativeEvent ? nativeEvent.timeStamp : event.timeStamp
    };
}

