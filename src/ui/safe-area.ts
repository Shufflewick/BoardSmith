import type { SafeArea } from './host/format.js';

// In an iframe env(safe-area-inset-*) is wrong (Chrome reads 0, Safari the parent's), so the host posts the insets (#1611).
export function applySafeArea({ top, right, bottom, left }: SafeArea): void {
  for (const [side, inset] of Object.entries({ top, right, bottom, left })) document.documentElement.style.setProperty(`--bsg-safe-${side}`, `${inset}px`);
}
