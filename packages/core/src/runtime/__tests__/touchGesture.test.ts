import { describe, expect, it } from 'vitest';

import { TOUCH_HOLD_MS, trackTouch } from '../touchGesture';

describe('trackTouch', () => {
    it('treats the hold threshold as exclusive and the CSS-pixel slop as inclusive', () => {
        const start = { clientX: 10, clientY: 20, pointerId: 7, timeStamp: 100 };
        const touch = trackTouch(start);

        expect(touch.isTap({ ...start, clientX: 22, timeStamp: start.timeStamp + TOUCH_HOLD_MS - 1 })).toBe(true);
        const holdRelease = { ...start, timeStamp: start.timeStamp + TOUCH_HOLD_MS };
        expect(touch.isStationary(holdRelease)).toBe(true);
        expect(touch.isTap(holdRelease)).toBe(false);
        expect(touch.isTap({ ...start, clientX: 19, clientY: 29 })).toBe(false);
    });

    it('ignores other pointers and rejects a drag that returns to its starting point', () => {
        const start = { clientX: 10, clientY: 20, pointerId: 7, timeStamp: 100 };
        const touch = trackTouch(start);

        touch.move({ ...start, clientX: 30, pointerId: 8 });
        expect(touch.moved).toBe(false);
        expect(touch.isTap({ ...start, pointerId: 8 })).toBe(false);

        touch.move({ ...start, clientX: 30 });
        touch.move(start);
        expect(touch.moved).toBe(true);
        expect(touch.isStationary(start)).toBe(false);
        expect(touch.isTap(start)).toBe(false);
    });

    it('keeps the original coordinates, time and ID when Pixi reuses an event', () => {
        const event = { clientX: 10, clientY: 20, pointerId: 7, timeStamp: 100 };
        const touch = trackTouch(event);
        event.clientX = 40;
        event.clientY = 50;
        event.pointerId = 8;
        event.timeStamp = 600;

        expect(touch.pointerId).toBe(7);
        expect(touch.isTap({ clientX: 10, clientY: 20, pointerId: 7, timeStamp: 650 })).toBe(false);
        expect(touch.isTap({ clientX: 10, clientY: 20, pointerId: 7, timeStamp: 120 })).toBe(true);
    });
});
