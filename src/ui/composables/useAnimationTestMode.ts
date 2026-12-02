// Vue-free so boardsmith/testing can re-export it without Vue; never tied to prefersReducedMotion, which is a real a11y preference.

/**
 * A single recorded animation event.
 *
 * `from`/`to` are container/anchor IDENTITIES (assertable strings), not DOM
 * rects or hidden values — e.g. a hand/deck/discard-pile name, or an anchor
 * attribute value. Geometry (rects, deltas) and other non-secret diagnostic
 * data belongs in `meta`.
 */
export interface AnimationTrace {
  kind: 'flip' | 'fly' | 'element';
  /** data-bs-el-id / element id / caller-supplied identifier, or null if not applicable */
  element: string | null;
  /** Container / anchor identity the element animated FROM (assertable) */
  from: string | undefined;
  /** Container / anchor identity the element animated TO (assertable) */
  to: string | undefined;
  /** Non-secret diagnostic data only — rects, deltaX/deltaY, elementData. NEVER hidden-info values. */
  meta?: Record<string, unknown>;
}

let enabled = false;

let trace: AnimationTrace[] = [];

/**
 * Enable animation test mode. While enabled, `recordTrace()` pushes onto the
 * trace buffer; while disabled it is a no-op.
 */
export function enableAnimationTestMode(): void {
  enabled = true;
}

/**
 * Disable animation test mode. Stops further recording but does NOT clear
 * already-recorded entries — call `clearAnimationTrace()` separately for
 * that (mirrors `_clearShownWarnings()`'s explicit-reset pattern).
 */
export function disableAnimationTestMode(): void {
  enabled = false;
}

export function isAnimationTestModeEnabled(): boolean {
  return enabled;
}

export function recordTrace(entry: AnimationTrace): void {
  if (!enabled) return;
  trace.push(entry);
}

/** Get the recorded trace entries in insertion order. */
export function getAnimationTrace(): readonly AnimationTrace[] {
  return trace;
}

/**
 * Clear the recorded trace buffer (test isolation between cases). Mirrors
 * `_clearShownWarnings()` in `src/utils/dev.ts`.
 */
export function clearAnimationTrace(): void {
  trace = [];
}
