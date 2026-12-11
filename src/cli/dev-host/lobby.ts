import type { GameOptionSelection } from '../../session/game-option-selection.js';

export interface LobbySeatRange {
  readonly min: number;
  readonly max: number;
  readonly bots: readonly number[];
}

/**
 * One seat as a lobby message shows it to ONE recipient. It never carries the
 * holder's client id: that id is how the host knows who is who (reconnects,
 * the one-person debug rule), so a page that learned another's could connect
 * as them. `mine` says whether the recipient holds the seat.
 */
export interface LobbySeat {
  seat: number;
  /** Someone holds the seat (they may be away); false means open or bot. */
  held: boolean;
  /** The recipient holds this seat. */
  mine: boolean;
  name: string;
  color?: string;
  connected: boolean;
  /** A bot plays this seat now: the live roster, not the startup `--bot` list. */
  bot: boolean;
  /** The seat's player options, colour aside, which Table setup shows and sets. */
  playerOptions: Record<string, unknown>;
}

export type LobbyPhase = 'lobby' | 'playing';

/** Browsers wait here under `--lobby` until the host presses Start. */
export interface CheckInLobby {
  readonly type: 'lobby';
  readonly stage: 'check-in';
  readonly players: ReadonlyArray<{ readonly name: string; readonly mine: boolean }>;
  readonly bots: readonly number[];
  readonly host: boolean;
  readonly missing: number;
  readonly starting: boolean;
}

/** Once a game exists: the seats a browser with none can take. */
export interface SeatsLobby {
  type: 'lobby';
  stage: 'seats';
  /** Whether debugging is on; see `MultiplayerHost.debugOn`. */
  debug: boolean;
  phase: LobbyPhase;
  seats: LobbySeat[];
  minPlayers: number;
  playerCount: number;
  /**
   * The game options the next (re)start uses: `--game-option`/`--preset`
   * at startup, then each accepted `configure`. The page shows these, never
   * the declared defaults, which may not be what is applied.
   */
  gameOptions: GameOptionSelection;
  /** The names of the game's scenarios this table can start from. */
  scenarios: readonly string[];
  /** The scenario the next (re)start opens from, or null for the game's normal start. */
  scenario: string | null;
  requestId?: string | null;
}

export type LobbyFrame = CheckInLobby | SeatsLobby;

export function canTakeSeat(seat: LobbySeat): boolean {
  return !(seat.held && seat.connected);
}

export function lobbyCheckIn(range: LobbySeatRange, clients: Iterable<string>) {
  const capacity = range.max - range.bots.length;
  const checkedIn = Array.from(clients);
  const [host] = checkedIn;
  const players = checkedIn.slice(0, capacity);
  const present = players.length + range.bots.length;
  const seatCount = Math.max(range.min, present, ...range.bots);
  return { host, players, seatCount, missing: seatCount - present };
}

export function checkInLobby(
  range: LobbySeatRange,
  checkIn: ReturnType<typeof lobbyCheckIn>,
  recipient: string,
  starting: boolean,
): CheckInLobby {
  return {
    type: 'lobby',
    stage: 'check-in',
    players: checkIn.players.map((client, index) => ({ name: `Player ${index + 1}`, mine: recipient === client })),
    bots: range.bots,
    host: recipient === checkIn.host,
    missing: checkIn.missing,
    starting,
  };
}
