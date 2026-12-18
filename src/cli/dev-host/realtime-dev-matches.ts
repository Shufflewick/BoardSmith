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

interface DevMatch {
  readonly relay: RealtimeRelay;
  readonly match: MatchIdentity;
  readonly bots: readonly number[];
  // Each browser's seat in this match, while its page plays it.
  readonly seated: Map<string, number>;
  // The browsers with a page in this match, so a second tab sharing one's id keeps no seat of its own.
  readonly playing: Set<string>;
  // Seats from the matches New game replaced, kept for the browsers that held them until each comes back.
  readonly kept: Map<string, number>;
}

const NEW_GAME_REASON = 'New game started a new match. Reload the page to join it.';

// The match the dev relay plays, which a bar's New game replaces with a fresh one, from the scenario it picks, on the same seats and bots.
// `started` hears each switch, so the host's clock follows the new relay.
export function createRealtimeDevMatches(
  game: RealtimeGame<unknown, InputValue>,
  startRelay: (match: MatchIdentity, bots: readonly number[], recovers: boolean) => RealtimeRelay,
  started: () => void,
) {
  const scenarios = Object.keys(game.scenarios ?? {});
  const bars = new Set<WebSocket>();
  let scenario: string | null = null;
  let current: DevMatch | null = null;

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
    const replaced = current;
    const match: MatchIdentity = { id: randomUUID(), seed: randomUUID(), seats, ...(scenario === null ? {} : { scenario }) };
    const kept = new Map([...(replaced?.kept ?? []), ...(replaced?.seated ?? [])]);
    replaced?.relay.end(NEW_GAME_REASON);
    // Only the first match may recover one its pages bring back from before the host restarted.
    const relay = startRelay(match, bots, replaced === null);
    relay.holdSeats([...kept.values()]);
    current = { relay, match, bots, seated: new Map(), playing: new Set(), kept };
    started();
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
    const at = current;
    const own = client !== null && !at.playing.has(client) ? client : null;
    if (own !== null) at.playing.add(own);
    const kept = reservedSeat === undefined && own !== null ? at.kept.get(own) : undefined;
    const connection = at.relay.join((message) => {
      if (message.type === 'snapshot' && own !== null && message.seat !== null) {
        at.seated.set(own, message.seat);
        at.kept.delete(own);
      }
      send(message);
    }, kept ?? reservedSeat);
    return {
      receive: connection.receive,
      leave: () => {
        connection.leave();
        if (own === null) return;
        at.playing.delete(own);
        at.seated.delete(own);
      },
    };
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
