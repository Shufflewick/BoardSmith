import type { TableHostMessageOf, Unchecked } from './tableProtocol.js';

// In an iframe env(safe-area-inset-*) is wrong (Chrome reads 0, Safari the parent's), so the host posts the insets (#1611).

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

export function applySafeAreaInsets(message: Unchecked<TableHostMessageOf<'safe_area'>>): void {
  const bad = SIDES.filter((side) => {
    const value = message[side];
    return typeof value !== 'number' || !Number.isFinite(value) || value < 0;
  });
  if (bad.length > 0) {
    console.error(
      `[boardsmith] The host's safe_area message was ignored, so the game keeps the safe areas it had: ` +
        `${bad.join(', ')} must each be a number of CSS pixels, 0 or more. ` +
        `Send all four of top, right, bottom, left, e.g. { type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 }.`,
    );
    return;
  }
  for (const side of SIDES) document.documentElement.style.setProperty(`--bsg-safe-${side}`, `${message[side] as number}px`);
}
