export interface LobbySeatRange {
  readonly min: number;
  readonly max: number;
  readonly bots: readonly number[];
}

export interface StartLobbyView {
  readonly type: 'start_lobby';
  readonly players: ReadonlyArray<{ readonly name: string; readonly mine: boolean }>;
  readonly bots: readonly number[];
  readonly host: boolean;
  readonly missing: number;
  readonly starting: boolean;
}

export type RealtimeLobbyMessage = StartLobbyView | { readonly type: 'lobby_started' };

export function lobbyCheckIn(range: LobbySeatRange, clients: Iterable<string>) {
  const capacity = range.max - range.bots.length;
  const checkedIn = Array.from(clients);
  const [host] = checkedIn;
  const players = checkedIn.slice(0, capacity);
  const present = players.length + range.bots.length;
  const seatCount = Math.max(range.min, present, ...range.bots);
  return { host, players, seatCount, missing: seatCount - present };
}

export function startLobbyView(
  range: LobbySeatRange,
  checkIn: ReturnType<typeof lobbyCheckIn>,
  recipient: string,
  starting: boolean,
): StartLobbyView {
  return {
    type: 'start_lobby',
    players: checkIn.players.map((client, index) => ({ name: `Player ${index + 1}`, mine: recipient === client })),
    bots: range.bots,
    host: recipient === checkIn.host,
    missing: checkIn.missing,
    starting,
  };
}
