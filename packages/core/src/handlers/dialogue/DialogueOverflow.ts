import { type Container, type FederatedPointerEvent, Graphics, type HTMLText } from 'pixi.js';

import type { IDisplayManager } from '../../interfaces/managers';
import type { DialogueLayoutMetrics } from './DialogueLayout';

type Direction = 'down' | 'up';

export class DialogueOverflow {
    #controls?: Record<Direction, Graphics>;
    readonly #display: IDisplayManager;
    #frame?: number;
    readonly #isActive: () => boolean;
    #layout?: DialogueLayoutMetrics;
    #limit = 0;
    readonly #mask: Graphics;
    #offset = 0;
    readonly #root: Container;
    readonly #text: HTMLText;

    constructor(display: IDisplayManager, root: Container, text: HTMLText, mask: Graphics, isActive: () => boolean) {
        this.#display = display;
        this.#root = root;
        this.#text = text;
        this.#mask = mask;
        this.#isActive = isActive;
    }

    public destroy(): void {
        if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
        this.#frame = undefined;
    }

    public layout(layout: DialogueLayoutMetrics): void {
        this.#layout = layout;
        this.measure();
    }

    public reset(): void {
        this.#offset = 0;
        this.#limit = 0;
        if (this.#controls) this.#controls.up.visible = this.#controls.down.visible = false;
    }

    public scheduleMeasure(): void {
        if (this.#frame !== undefined || !this.#display.canvas?.isConnected || typeof requestAnimationFrame !== 'function') return;
        this.#frame = requestAnimationFrame(() => {
            this.#frame = undefined;
            this.measure();
        });
    }

    public scroll(direction: Direction): boolean {
        if (!this.#layout || this.#limit <= 0 || this.#root.destroyed || !this.#isActive()) return false;
        const delta = this.#layout.messageHeight * (direction === 'down' ? 0.75 : -0.75);
        this.#offset = Math.min(this.#limit, Math.max(0, this.#offset + delta));
        this.positionText();
        return true;
    }

    private makeControl(direction: Direction): Graphics {
        const control = new Graphics();
        control.label = `zerith-dialogue-scroll-${direction}`;
        control.eventMode = 'static';
        control.cursor = 'pointer';
        control.on('pointerdown', (event: FederatedPointerEvent) => {
            if (!this.scroll(direction)) return;
            event.preventDefault();
            event.stopPropagation();
        });
        this.#root.addChild(control);
        return control;
    }

    private measure(): void {
        const layout = this.#layout;
        if (!layout || this.#root.destroyed) return;
        const { messageHeight, messageWidth, messageX, messageY } = layout;
        this.#text.style.wordWrapWidth = messageWidth;
        const actualHeight = this.#display.canvas?.isConnected && this.#text.text ? this.#text.height : 0;
        const scrollable = actualHeight > messageHeight + 1;
        const viewport = this.#display.viewportScale || 1;
        const size = Math.min(36 / viewport, messageHeight / 2, messageWidth / 5);
        const width = scrollable ? Math.max(1, messageWidth - size - layout.padding / 2) : messageWidth;
        this.#text.style.wordWrapWidth = width;
        this.#limit = scrollable ? Math.max(0, this.#text.height - messageHeight) : 0;
        this.#offset = Math.min(this.#offset, this.#limit);
        this.#mask.clear().rect(messageX, messageY, width, messageHeight).fill(0xFF_FF_FF);
        if (scrollable) {
            const controls = this.#controls ??= { down: this.makeControl('down'), up: this.makeControl('up') };
            const x = messageX + messageWidth - size;
            for (const direction of ['up', 'down'] as const) {
                const control = controls[direction];
                const sign = direction === 'up' ? -1 : 1;
                const center = size / 2;
                control.position.set(x, messageY + (direction === 'down' ? messageHeight - size : 0));
                control.clear().roundRect(0, 0, size, size, size / 5).fill(0x00_00_00)
                    .stroke({ color: 0xFF_FF_FF, width: 2 })
                    .poly([size / 4, center - sign * size / 10, size * 0.75, center - sign * size / 10, center, center + sign * size / 6])
                    .fill(0xFF_FF_FF);
            }
        }
        this.positionText();
    }

    private positionText(): void {
        const layout = this.#layout;
        if (!layout) return;
        this.#text.position.set(layout.messageX, layout.messageY - this.#offset);
        if (this.#controls) {
            this.#controls.up.visible = this.#offset > 0;
            this.#controls.down.visible = this.#offset < this.#limit;
        }
    }
}
