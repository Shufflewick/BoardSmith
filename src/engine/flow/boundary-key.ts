// Compare these keys, never seat sets: a round that closes and reopens has the same seats on both sides.

/** The minimal flow-state shape this key is derived from. */
export interface BoundaryKeyState {
  /** Whether the flow has finished. Yields the distinguished terminal key. */
  complete?: boolean;
  /** Serialized flow position. ONLY `path` is read — see the header. */
  position?: {
    /** The frame index stack — the sole material that moves at a real boundary. */
    path?: number[];
  };
}

const TERMINAL_KEY = 'flow:complete';

const UNKNOWN_KEY = 'flow:unknown';

/**
 * A durable, identity-bearing token naming which turn/round this flow position
 * is. Equal keys mean the same round; different keys mean the round moved.
 *
 * Tolerates `undefined`/`null` (returning a stable {@link UNKNOWN_KEY}) rather
 * than throwing, mirroring `dueSeats`.
 */
export function flowBoundaryKey(flowState: BoundaryKeyState | undefined | null): string {
  if (!flowState) return UNKNOWN_KEY;
  if (flowState.complete) return TERMINAL_KEY;

  const path = flowState.position?.path ?? [];
  return `flow:p=${path.join('.')}`;
}
