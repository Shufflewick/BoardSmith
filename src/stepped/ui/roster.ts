// Who sits at a table and who is looking at it, as its host names them. For display only: it grants no seat any view or move.

/** One seat the host names. */
export interface RosterPlayer {
  readonly seat: number;
  readonly name: string;
}

/** The seat the page shows, or a spectator, who holds none. */
export type Viewer = number | 'spectator';

/** The players a host seats and the one its page shows. A world's lists only the seats held now, so the host sends it again as they change. */
export interface Roster {
  readonly viewer: Viewer;
  readonly players: readonly RosterPlayer[];
}

type Fields = { readonly [key: string]: unknown };

const isSeat = (seat: unknown): seat is number => Number.isInteger(seat) && (seat as number) >= 1;
const isPlayer = (player: unknown): player is RosterPlayer => {
  const { seat, name } = (player ?? {}) as Fields;
  return isSeat(seat) && typeof name === 'string' && name.trim() !== '';
};

// In order, so a later check may rely on players being read. Array.from reads a posted list's gaps, which every() would skip.
const CHECKS: readonly { readonly valid: (fields: Fields) => boolean; readonly problem: string }[] = [
  { valid: ({ players }) => Array.isArray(players) && Array.from(players).every(isPlayer), problem: 'players must list { seat, name } for each seat, seat a whole number of 1 or more and name text that is not blank.' },
  { valid: ({ players }) => new Set((players as RosterPlayer[]).map(({ seat }) => seat)).size === (players as RosterPlayer[]).length, problem: 'players must list each seat once.' },
  { valid: ({ viewer }) => viewer === 'spectator' || isSeat(viewer), problem: "viewer must be the seat the page shows, or 'spectator' for a viewer who holds none." },
  {
    valid: ({ viewer, players }) => viewer === 'spectator' || (players as RosterPlayer[]).some(({ seat }) => seat === viewer),
    problem: "viewer must be one of the seats players lists; send 'spectator' for a viewer who holds none.",
  },
];

// The roster a host's roster message names, with only its own fields, or why the page ignores the message.
export function readRoster(received: object): Roster | string {
  const message = received as Fields;
  const problem = CHECKS.find(({ valid }) => !valid(message))?.problem;
  if (problem !== undefined) return `[boardsmith] The host's roster message was ignored, so the page keeps the players it had: ${problem}`;
  const players = (message.players as RosterPlayer[]).map(({ seat, name }) => ({ seat, name }));
  return { viewer: message.viewer as Viewer, players };
}
