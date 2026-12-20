export interface LobbySeatRange {
  readonly min: number;
  readonly max: number;
  readonly bots: readonly number[];
}

// Browsers wait here under `--lobby` until the host presses Start.
export interface CheckInLobby {
  readonly type: 'lobby';
  readonly stage: 'check-in';
  readonly players: ReadonlyArray<{ readonly name: string; readonly mine: boolean }>;
  readonly bots: readonly number[];
  readonly host: boolean;
  readonly missing: number;
  readonly starting: boolean;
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
