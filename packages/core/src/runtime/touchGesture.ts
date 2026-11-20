export const TOUCH_HOLD_MS = 550;
const TOUCH_SLOP = 12;

type TouchPoint = Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerId' | 'timeStamp'>;

export function trackTouch({ clientX, clientY, pointerId, timeStamp }: TouchPoint) {
    let moved = false;
    const outsideSlop = (event: TouchPoint) => Math.hypot(event.clientX - clientX, event.clientY - clientY) > TOUCH_SLOP;
    const isStationary = (event: TouchPoint) => event.pointerId === pointerId && !moved && !outsideSlop(event);

    return {
        isStationary,
        isTap(event: TouchPoint): boolean {
            return isStationary(event) && event.timeStamp - timeStamp < TOUCH_HOLD_MS;
        },
        move(event: TouchPoint): void {
            if (event.pointerId === pointerId && outsideSlop(event)) moved = true;
        },
        get moved(): boolean { return moved; },
        pointerId
    };
}
