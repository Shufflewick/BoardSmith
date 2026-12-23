// iOS Safari can end a touch with no pointerup or pointercancel (#2159), so a control that follows a touch pointer also
// watches the touch itself. A browser sends a touch's pointerdown just before its touchstart, which pairs the two.
export function touchPointers(): {
  pointerDown(event: PointerEvent): void;
  touchStart(event: TouchEvent): void;
  /** The pointers whose touches this touchend or touchcancel ends. */
  ended(event: TouchEvent): number[];
} {
  let pending: number | null = null;
  const pointers = new Map<number, number>();
  return {
    pointerDown(event) {
      if (event.pointerType === 'touch') pending = event.pointerId;
    },
    touchStart(event) {
      const touch = event.changedTouches[0];
      if (pending !== null && touch) pointers.set(touch.identifier, pending);
      pending = null;
    },
    ended(event) {
      return Array.from(event.changedTouches).flatMap((touch) => {
        const pointer = pointers.get(touch.identifier);
        pointers.delete(touch.identifier);
        return pointer === undefined ? [] : [pointer];
      });
    },
  };
}
