// In an iframe env(safe-area-inset-*) is wrong (Chrome reads 0, Safari the parent's), so the host posts the insets (#1611).

const SIDES = ['top', 'right', 'bottom', 'left'] as const;

export type SafeAreaInsets = Record<(typeof SIDES)[number], number>;

// A host's safe_area message as it arrives, before each side is checked.
export type SafeAreaMessage = { readonly [Side in (typeof SIDES)[number]]?: unknown };

// The insets a host's safe_area message carries, or why the page ignores it.
export function readSafeAreaInsets(message: SafeAreaMessage): SafeAreaInsets | string {
  const bad = SIDES.filter((side) => {
    const value = message[side];
    return typeof value !== 'number' || !Number.isFinite(value) || value < 0;
  });
  if (bad.length > 0) {
    return `[boardsmith] The host's safe_area message was ignored, so the page keeps the safe areas it had: ` +
      `${bad.join(', ')} must each be a number of CSS pixels, 0 or more. ` +
      `Send all four of top, right, bottom, left, e.g. { type: 'safe_area', top: 47, right: 0, bottom: 34, left: 0 }.`;
  }
  return Object.fromEntries(SIDES.map((side) => [side, message[side] as number])) as SafeAreaInsets;
}

export function applySafeAreaInsets(message: SafeAreaMessage): void {
  const insets = readSafeAreaInsets(message);
  if (typeof insets === 'string') {
    console.error(insets);
    return;
  }
  for (const side of SIDES) document.documentElement.style.setProperty(`--bsg-safe-${side}`, `${insets[side]}px`);
}
