// Pairs each touch pointer with the touch whose pointerdown came just before its touchstart, since iOS Safari can drop pointerup (#2159).
export function touchPointers(): {
  pointerDown(event: PointerEvent): void;
  touchStart(event: TouchEvent): void;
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
