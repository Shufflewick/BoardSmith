import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { scenarioSetup, type InputValue, type RealtimeGame } from '../../realtime/game.js';
import type { InputValue as WireInput, MatchIdentity, RelayMessage } from '../../realtime/protocol.js';
import type { createRealtimeRelay, RelayConnection } from './realtime-relay.js';
import { parseSocketMessage } from './socket-message.js';

type RealtimeRelay = ReturnType<typeof createRealtimeRelay>;

/** What the dev bar hears: the game's scenarios, the one new matches start from (null for setup), and the match the page frames (null until one starts). */
export type RealtimeDevNotice =
  | { readonly type: 'dev-state'; readonly scenarios: readonly string[]; readonly scenario: string | null; readonly seats: number | null; readonly match: string | null }
  | { readonly type: 'dev-refused'; readonly reason: string };

/** What the dev bar sends: start a new match for every browser, from a scenario or from setup (null). */
export interface RealtimeDevNewGame {
  readonly type: 'new-game';
  readonly scenario: string | null;
}

// The match the dev relay plays, which a bar's New game replaces with a fresh one, from the scenario it picks, on the same seats and bots.
export function createRealtimeDevMatches(
  game: RealtimeGame<unknown, InputValue>,
  startRelay: (match: MatchIdentity, bots: readonly number[]) => RealtimeRelay,
) {
  const scenarios = Object.keys(game.scenarios ?? {});
  const bars = new Set<WebSocket>();
  let scenario: string | null = null;
  let current: { readonly relay: RealtimeRelay; readonly match: MatchIdentity; readonly bots: readonly number[] } | null = null;
  // Each browser's seat in this match and in the one New game replaced, so every browser that rejoins plays the seat it had.
  let seated = new Map<string, number>();
  let carried = new Map<string, number>();

  const tell = (socket: WebSocket, notice: RealtimeDevNotice) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(notice));
  };
  const state = (): RealtimeDevNotice => ({
    type: 'dev-state',
    scenarios,
    scenario,
    seats: current?.match.seats ?? null,
    match: current?.match.id ?? null,
  });

  const start = (seats: number, bots: readonly number[]) => {
    const match: MatchIdentity = { id: randomUUID(), seed: randomUUID(), seats, ...(scenario === null ? {} : { scenario }) };
    current = { relay: startRelay(match, bots), match, bots };
    carried = seated;
    seated = new Map();
    for (const bar of bars) tell(bar, state());
  };

  const newGame = (socket: WebSocket, wanted: string | null) => {
    try {
      if (current === null) throw new Error('No match has started yet. Start one from the lobby, then pick New game.');
      if (wanted !== null) scenarioSetup(game, wanted);
    } catch (error) {
      tell(socket, { type: 'dev-refused', reason: error instanceof Error ? error.message : String(error) });
      return;
    }
    scenario = wanted;
    start(current.match.seats, current.bots);
  };

  const watch = (socket: WebSocket) => {
    bars.add(socket);
    tell(socket, state());
    socket.on('message', (raw) => {
      const message = parseSocketMessage(raw);
      if (message?.type !== 'new-game' || (message.scenario !== null && typeof message.scenario !== 'string')) return;
      newGame(socket, message.scenario);
    });
    socket.on('close', () => bars.delete(socket));
  };

  // `client` is the browser's dev client id; `reservedSeat` is the lobby's seat for it, as `RealtimeRelay.join` takes it.
  const join = (client: string | null, send: (message: RelayMessage<WireInput>) => void, reservedSeat?: number | null): RelayConnection | null => {
    if (current === null) return null;
    const held = seated;
    const kept = reservedSeat === undefined && client !== null ? carried.get(client) : undefined;
    return current.relay.join((message) => {
      if (message.type === 'snapshot' && client !== null && message.seat !== null) held.set(client, message.seat);
      send(message);
    }, kept ?? reservedSeat);
  };

  return {
    get relay(): RealtimeRelay | null {
      return current?.relay ?? null;
    },
    join,
    start,
    watch,
  };
}
