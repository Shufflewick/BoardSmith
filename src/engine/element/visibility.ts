/**
 * Visibility modes for game elements
 *
 * - 'all': Visible to all players (default)
 * - 'owner': Visible only to the element's owner
 * - 'hidden': Not visible to any player
 * - 'count-only': Players can see count but not contents (e.g., opponent's hand)
 */
export type VisibilityMode = 'all' | 'owner' | 'hidden' | 'count-only';

/**
 * Complete visibility state for an element
 */
export interface VisibilityState {
  /** Base visibility mode */
  mode: VisibilityMode;
  /** Additional players who can see (beyond the mode) */
  addPlayers?: number[];
  /** Players excluded from seeing (only applies to 'all' mode) */
  exceptPlayers?: number[];
  /** Whether this is explicitly set or inherited */
  explicit: boolean;
}

/**
 * Resolve effective visibility for an element given its state and player
 */
export function canPlayerSee(
  visibility: VisibilityState,
  playerPosition: number,
  ownerPosition: number | undefined
): boolean {
  if (visibility.exceptPlayers?.includes(playerPosition)) {
    return false;
  }

  if (visibility.addPlayers?.includes(playerPosition)) {
    return true;
  }

  switch (visibility.mode) {
    case 'all':
      return true;
    case 'owner':
      return ownerPosition !== undefined && playerPosition === ownerPosition;
    case 'hidden':
    case 'count-only':
      return false;
    default:
      return true;
  }
}

export const DEFAULT_VISIBILITY: VisibilityState = {
  mode: 'all',
  explicit: false,
};

// Copy, never share: grants mutate the state in place, which would corrupt snapshots and block undo.
export function copyVisibilityState(state: VisibilityState): VisibilityState {
  return {
    ...state,
    ...(state.addPlayers && { addPlayers: [...state.addPlayers] }),
    ...(state.exceptPlayers && { exceptPlayers: [...state.exceptPlayers] }),
  };
}

// Per-seat views only: it drops the roster restore needs, so seats with the same answer share bytes (#411).
export function redactVisibilityForSeat(
  state: VisibilityState,
  seat: number
): VisibilityState {
  return { mode: redactedModeForSeat(state, seat), explicit: state.explicit };
}

function redactedModeForSeat(state: VisibilityState, seat: number): VisibilityMode {
  if (state.exceptPlayers?.includes(seat)) {
    return state.mode === 'hidden' ? 'hidden' : 'count-only';
  }
  if (state.addPlayers?.includes(seat)) return 'all';
  return state.mode;
}

// 'owner' answers null unless granted outright: ownership is a fact about the element, not the state.
export function redactedVisibilityFor(
  state: VisibilityState,
  seat: number
): VisibilityMode | null {
  const mode = redactedModeForSeat(state, seat);
  if (state.mode === 'owner' && mode !== 'all') return null;
  return mode;
}

export function visibilityFromMode(mode: VisibilityMode): VisibilityState {
  return {
    mode,
    explicit: true,
  };
}

export function resolveVisibility(
  childVisibility: VisibilityState | undefined,
  parentVisibility: VisibilityState | undefined
): VisibilityState {
  if (childVisibility?.explicit) {
    return childVisibility;
  }

  const inherited = parentVisibility ? { ...parentVisibility, explicit: false } : DEFAULT_VISIBILITY;
  const granted = childVisibility?.addPlayers;
  return granted?.length ? grantSeats(inherited, granted) : inherited;
}

export function grantSeats(state: VisibilityState, seats: readonly number[]): VisibilityState {
  const exceptPlayers = state.exceptPlayers?.filter((seat) => !seats.includes(seat));
  return {
    ...state,
    addPlayers: Array.from(new Set([...(state.addPlayers ?? []), ...seats])),
    ...(exceptPlayers && { exceptPlayers }),
  };
}

export function hideSeats(state: VisibilityState, seats: readonly number[]): VisibilityState {
  const addPlayers = state.addPlayers?.filter((seat) => !seats.includes(seat));
  return {
    ...state,
    ...(addPlayers && { addPlayers }),
    exceptPlayers: Array.from(new Set([...(state.exceptPlayers ?? []), ...seats])),
  };
}
