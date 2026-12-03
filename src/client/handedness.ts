/** Which hand a player steers with on a touch screen. A right-handed player wants movement under the left thumb. */
export type Handedness = 'right' | 'left';

const KEY = 'boardsmith-handedness';

function stored(): Handedness {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'left' ? 'left' : 'right';
  } catch {
    // Storage can be blocked (private browsing, sandboxed frame).
    return 'right';
  }
}

let current = stored();
const listeners = new Set<(value: Handedness) => void>();

/**
 * The player's handedness, a BoardSmith setting every game shares. Read it when placing touch controls, such as
 * the touch D-pad. The game offers the player the choice and calls `set`, which is kept across reloads.
 */
export const handedness = {
  get(): Handedness {
    return current;
  },
  set(value: Handedness): void {
    current = value;
    try {
      localStorage.setItem(KEY, value);
    } catch {
      // Blocked storage: the change still applies for this visit.
    }
    listeners.forEach((listener) => listener(value));
  },
  /** Call `listener` with each change. Returns the unsubscribe. */
  onChange(listener: (value: Handedness) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
