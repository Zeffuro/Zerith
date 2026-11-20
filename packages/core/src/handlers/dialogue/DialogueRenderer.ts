import { Container, Graphics, HTMLText, Sprite, Text, type TextStyleOptions, type Texture } from 'pixi.js';

import type { IAnimationManager, IAssetManager, IDisplayManager } from '../../interfaces/managers';
import type { PresentationAccessibility } from '../../runtime/presentationAccessibility';
import type { ReducedMotionPreference } from '../../runtime/reducedMotion';
import type { ChoiceBounds } from '../choice/ChoiceRenderer';
import type { DialogueLayoutMetrics } from './DialogueLayout';

import { stageTextScale } from '../../runtime/presentationAccessibility';
import { loadTextureAsset } from '../../runtime/textureAssets';
import { calculateDialogueLayout } from './DialogueLayout';
import { DialogueOverflow } from './DialogueOverflow';

export interface DialogueRendererConfig {
    backgroundAlpha?: number;
    backgroundColor?: number;
    borderColor?: number;
    borderWidth?: number;
    boxHeight?: number;
    boxWidth?: number;
    boxX?: number;
    boxY?: number;
    isDialogueActive?: () => boolean;
    messageStyle?: Partial<TextStyleOptions>;
    nameStyle?: Partial<TextStyleOptions>;
    presentationAccessibility?: PresentationAccessibility;
}

export class DialogueRenderer {
    #choiceBounds?: ChoiceBounds;
    #epoch = 0;
    #message = '';
    #overflow?: DialogueOverflow;
    #portraitRequest = 0;
    #portraitSide?: 'left' | 'right';
    #prompt?: { destroy: () => void; graphic: Graphics };
    #releaseLayout?: () => void;
    #speakerFill?: number | string;
    private readonly animations: IAnimationManager;
    private readonly assets: IAssetManager;
    private background!: Graphics;
    private readonly config: DialogueRendererConfig;
    private container: Container | undefined;
    private readonly display: IDisplayManager;
    private messageMask!: Graphics;
    private messageText!: HTMLText;
    private nameText!: Text;
    private portraitSprite!: Sprite;

    constructor(
        config: DialogueRendererConfig,
        animations: IAnimationManager,
        display: IDisplayManager,
        assets: IAssetManager,
    ) {
        this.config = config;
        this.animations = animations;
        this.display = display;
        this.assets = assets;
    }

    public clearMessage() {
        this.#overflow?.reset();
        this.setMessageText('');
    }

    public createPromptBlinker(motion: ReducedMotionPreference): { destroy: () => void } {
        this.#prompt?.destroy();
        const blinker = new Graphics().poly([0, 0, 15, 0, 7.5, 10]).fill(0xFF_FF_FF);
        this.positionPrompt(blinker, this.layout());
        this.container?.addChild(blinker);
        let blinking = false;
        const stopBlinking = () => {
            if (!blinking) return;
            blinking = false;
            this.animations.killTweensOf(blinker);
        };
        const updateMotion = () => {
            if (blinker.destroyed) return;
            if (motion.enabled) {
                stopBlinking();
                blinker.alpha = 1;
            } else if (!blinking) {
                blinking = true;
                void this.animations.to(blinker, { alpha: 0, duration: 0.5, repeat: -1, yoyo: true });
            }
        };
        const unsubscribe = motion.subscribe(updateMotion);
        const destroy = () => {
            if (this.#prompt?.graphic === blinker) this.#prompt = undefined;
            unsubscribe();
            stopBlinking();
            if (!blinker.destroyed) blinker.destroy();
        };
        const prompt = { destroy, graphic: blinker };
        this.#prompt = prompt;
        updateMotion();
        return prompt;
    }

    public destroy(): void {
        this.retire();
        this.#releaseLayout?.();
        this.#releaseLayout = undefined;
        this.#portraitSide = undefined;
        this.#overflow?.destroy();
        this.#overflow = undefined;
        this.#prompt?.destroy();
        this.container?.removeFromParent();
        this.container?.destroy({ children: true });
        this.container = undefined;

        this.portraitSprite?.removeFromParent();
        this.portraitSprite?.destroy();
    }

    public ensureUI() {
        if (this.container) return;

        this.container = new Container();
        this.portraitSprite = new Sprite();
        this.display.getLayer('sprites').addChild(this.portraitSprite);

        this.background = new Graphics();
        this.#message = '';
        this.#speakerFill = undefined;

        this.nameText = new Text({
            style: {
                fontFamily: 'Arial',
                fontWeight: 'bold',
                ...this.config.nameStyle,
            },
            text: ''
        });

        this.messageText = new HTMLText({
            style: {
                align: 'left',
                breakWords: true,
                fill: '#ffffff',
                fontFamily: 'Arial',
                wordWrap: true,
                ...this.config.messageStyle,
            },
            text: ''
        });
        this.messageMask = new Graphics();
        // Pixi's stencil mask collects the Graphics geometry. includeInBuild hides it from normal rendering.
        this.messageText.mask = this.messageMask;
        this.#overflow = new DialogueOverflow(this.display, this.container, this.messageText, this.messageMask,
            this.config.isDialogueActive ?? (() => true));

        this.container.addChild(this.background, this.nameText, this.messageText, this.messageMask);
        this.refreshLayout();
        this.display.getLayer('ui').addChild(this.container);
        const refresh = () => this.refreshLayout();
        const releaseStyle = this.config.presentationAccessibility?.subscribe(refresh);
        const releaseViewport = this.display.subscribeViewport?.(refresh);
        this.#releaseLayout = () => { releaseStyle?.(); releaseViewport?.(); };
    }


    public getMessageText(): string {
        return this.#message;
    }

    public hidePortrait() {
        this.#portraitRequest++;
        this.portraitSprite.visible = false;
    }

    public reset() {
        this.destroy();
        this.container = undefined;
    }

    public retire(): void { this.#epoch++; this.#portraitRequest++; }

    public scrollMessage(direction: 'down' | 'up'): boolean {
        return this.#overflow?.scroll(direction) ?? false;
    }

    public setChoiceBounds(bounds?: ChoiceBounds): void {
        this.#choiceBounds = bounds;
        if (this.container && !this.container.destroyed) this.updateVisibility(this.layout());
    }

    public setFontFamily(family?: string): void {
        this.messageText.style.fontFamily = family ?? this.config.messageStyle?.fontFamily ?? 'Arial';
        this.nameText.style.fontFamily = family ?? this.config.nameStyle?.fontFamily ?? 'Arial';
    }

    public setMessageText(text: string) {
        this.#message = text;
        this.messageText.text = this.config.presentationAccessibility?.appearance.highContrast ? contrastMarkup(text) : text;
        this.#overflow?.scheduleMeasure();
    }

    public setSpeaker(displayName: string, fill: number | string) {
        this.nameText.text = displayName;
        this.#speakerFill = fill;
        this.nameText.style.fill = this.config.presentationAccessibility?.appearance.highContrast ? 0xFF_FF_FF : fill;
    }

    public setTextSize(size: number): void {
        const previousSize = Number.parseFloat(String(this.config.messageStyle?.fontSize ?? 28));
        const previousNameSize = Number.parseFloat(String(this.config.nameStyle?.fontSize ?? Math.max(32, previousSize + 4)));
        const nameSize = Number.isFinite(previousNameSize) && previousSize > 0
            ? size * previousNameSize / previousSize
            : size + 4;
        this.config.messageStyle = { ...this.config.messageStyle, fontSize: size };
        this.config.nameStyle = { ...this.config.nameStyle, fontSize: nameSize };
        this.refreshLayout();
    }

    public async showPortrait(portraitUrl: string, side: 'left' | 'right', owns: () => boolean = () => true) {
        if (!owns()) return;
        const epoch = this.#epoch, portrait = this.portraitSprite, request = ++this.#portraitRequest;
        const texture = await loadTextureAsset<Texture>(this.assets, portraitUrl);
        if (!owns() || epoch !== this.#epoch || request !== this.#portraitRequest || portrait !== this.portraitSprite || portrait.destroyed) return;
        this.portraitSprite.texture = texture;
        this.portraitSprite.visible = true;
        this.portraitSprite.anchor.set(0.5, 1);
        this.#portraitSide = side;
        this.positionPortrait(this.layout(), side);
    }

    public async syncPortrait(portraitUrl: string | undefined, side: 'left' | 'right', owns: () => boolean = () => true): Promise<void> {
        if (!owns()) return;
        if (!portraitUrl) {
            this.hidePortrait();
            return;
        }

        await this.showPortrait(portraitUrl, side, owns);
    }

    private layout(): DialogueLayoutMetrics {
        const appearance = this.config.presentationAccessibility?.appearance;
        const size = appearance?.textSize;
        return calculateDialogueLayout({
            config: {
                ...this.config,
                ...(size === undefined ? {} : {
                    messageStyle: { ...this.config.messageStyle, fontSize: size },
                    nameStyle: { ...this.config.nameStyle, fontSize: Math.max(size + 4, size * 1.2) },
                }),
                textScale: stageTextScale(this.display, appearance?.uiScale),
            },
            displayHeight: this.display.height,
            displayWidth: this.display.width,
        });
    }

    private positionPortrait(layout: DialogueLayoutMetrics, side: 'left' | 'right'): void {
        const sprite = this.portraitSprite;
        sprite.position.set(side === 'right' ? layout.portraitRightX : layout.portraitLeftX, layout.portraitBaselineY);
        const scale = Math.min(layout.portraitMaxHeight / sprite.texture.height, layout.portraitMaxWidth / sprite.texture.width);
        sprite.scale.set(side === 'right' ? -scale : scale, scale);
    }

    private positionPrompt(prompt: Graphics, layout: DialogueLayoutMetrics): void {
        const width = Math.min(15, layout.padding, layout.boxWidth / 3, layout.boxHeight / 2);
        const inset = Math.min(layout.padding / 2, layout.boxWidth / 4, layout.boxHeight / 4);
        prompt.scale.set(width / 15);
        prompt.position.set(layout.boxX + layout.boxWidth - inset - width, layout.boxY + layout.boxHeight - inset - width * 2 / 3);
    }

    private refreshLayout(): void {
        if (!this.container || this.container.destroyed) return;
        const { backgroundOpacity, highContrast, textOpacity } = this.config.presentationAccessibility?.appearance ?? {};
        const layout = this.layout();
        this.updateVisibility(layout);
        this.background.clear().roundRect(layout.boxX, layout.boxY, layout.boxWidth, layout.boxHeight, 10)
            .fill({ alpha: backgroundOpacity ?? (highContrast ? 1 : this.config.backgroundAlpha ?? 0.85), color: highContrast ? 0x00_00_00 : this.config.backgroundColor ?? 0x00_00_00 })
            .stroke({ color: highContrast ? 0xFF_FF_FF : this.config.borderColor ?? 0xFF_FF_FF,
                width: highContrast ? Math.max(2, this.config.borderWidth ?? 2) : this.config.borderWidth ?? 2 });
        this.nameText.alpha = this.messageText.alpha = textOpacity ?? 1;
        this.nameText.style.fill = highContrast ? 0xFF_FF_FF : this.#speakerFill ?? this.config.nameStyle?.fill ?? 0xFF_FF_FF;
        this.messageText.style.fill = highContrast ? 0xFF_FF_FF : this.config.messageStyle?.fill ?? 0xFF_FF_FF;
        this.setMessageText(this.#message);
        this.messageText.style.fontSize = layout.messageFontSize;
        this.nameText.style.fontSize = layout.nameFontSize;
        this.nameText.position.set(layout.nameX, layout.nameY);
        this.#overflow?.layout(layout);
        if (this.#portraitSide && this.portraitSprite.visible) this.positionPortrait(layout, this.#portraitSide);
        if (this.#prompt) this.positionPrompt(this.#prompt.graphic, layout);
    }

    private updateVisibility(layout: DialogueLayoutMetrics): void {
        const bounds = this.#choiceBounds;
        this.container!.visible = !bounds || bounds.y >= layout.boxY + layout.boxHeight || bounds.y + bounds.height <= layout.boxY
            || bounds.x >= layout.boxX + layout.boxWidth || bounds.x + bounds.width <= layout.boxX;
    }
}

function contrastMarkup(text: string): string {
    if (!text.includes('<') || typeof document === 'undefined') return text;
    const template = document.createElement('template');
    template.innerHTML = text;
    for (const node of template.content.querySelectorAll('link, style')) node.remove();
    for (const node of template.content.querySelectorAll<HTMLElement>('[style], [color], [bgcolor]')) {
        node.removeAttribute('color');
        node.removeAttribute('bgcolor');
        for (const property of ['background', 'background-color', 'color', 'text-shadow', '-webkit-text-fill-color', '-webkit-text-stroke']) {
            node.style?.removeProperty(property);
        }
    }
    return template.innerHTML;
}
