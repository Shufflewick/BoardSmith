import { searchMove, type BotAnswer, type BotRequest, type Carried, type GameRules, type Json, type PickOffer, type PresenceChange } from '../../stepped/index.js';
import type { Answer } from '../../stepped/ui/index.js';
import type { RecordedStep, Recording } from '../../stepped/testing.js';
import { createDevTable, type BotSearch, type BotSearched, type DevTableShown } from './stepped-dev-table.js';
import { serveRules } from './rules-worker.js';

// What a worker's table starts from: the moves the table it replaces stood after.
export interface SteppedTableStart {
  readonly seats: number;
  readonly seed: string;
  readonly moves: readonly RecordedStep[];
  readonly carried: Carried | null;
  readonly bots: readonly number[];
}

// A bundle runs as the table, or as the bots' search beside it, so the table answers the seats while a bot searches.
export type SteppedWorkerStart = { readonly role: 'table'; readonly start: SteppedTableStart } | { readonly role: 'search' };

type MoveSoFar = { readonly move: string; readonly picks: Readonly<Record<string, Json>> };

export interface SteppedTableCalls {
  shown: [[], DevTableShown];
  nextPick: [[seat: number, partial: MoveSoFar], Answer<{ readonly next: PickOffer | null }>];
  play: [[seat: number, submission: MoveSoFar & { readonly step: number }, now: number], Answer];
  due: [[], number | null];
  runDue: [[now: number], void];
  owed: [[], Answer | { readonly search: BotSearch } | null];
  playBot: [[id: number, answer: BotSearched], Answer | null];
  expire: [[], Answer];
  presence: [[seat: number, change: PresenceChange, now: number], Answer];
  present: [[], number[]];
  undo: [[seat: number, request: { readonly step: number }], Answer];
  travel: [[to: number], void];
  carry: [[], Carried | null];
  restart: [[carried: Carried | null, seed: string], void];
  recording: [[], Recording];
}

export interface SteppedSearchCalls {
  search: [[request: BotRequest], BotAnswer];
}

// Called from the bundle entry dev-stepped writes, which fallow cannot see.
// fallow-ignore-next-line unused-export
export function serveSteppedTable(game: GameRules<unknown> | undefined, index: string): void {
  serveRules({ game }, ({ game: loaded }, data) => {
    if (loaded === undefined) throw new Error(`${index} no longer exports a game written with boardsmith/stepped.`);
    const started = data as SteppedWorkerStart;
    if (started.role === 'search') {
      const searches: { [K in keyof SteppedSearchCalls]: (args: SteppedSearchCalls[K][0]) => SteppedSearchCalls[K][1] } = { search: ([request]) => searchMove(loaded, request) };
      return { ready: { dropped: null }, handlers: searches };
    }
    const { seats, seed, moves, carried, bots } = started.start;
    const table = createDevTable(loaded, { seats, seed, carried, bots });
    const dropped = table.resume(moves) ?? null;
    const handlers: { [K in keyof SteppedTableCalls]: (args: SteppedTableCalls[K][0]) => SteppedTableCalls[K][1] } = {
      shown: () => table.shown(),
      nextPick: ([seat, partial]) => table.nextPick(seat, partial),
      play: ([seat, submission, now]) => table.play(seat, submission, now),
      due: () => table.due(),
      runDue: ([now]) => table.runDue(now),
      owed: () => table.owed(),
      playBot: ([id, answer]) => table.playBot(id, answer),
      expire: () => table.expire(),
      presence: ([seat, change, now]) => table.presence(seat, change, now),
      present: () => table.present(),
      undo: ([seat, request]) => table.undo(seat, request),
      travel: ([to]) => table.travel(to),
      carry: () => table.carry(),
      restart: ([next, nextSeed]) => table.restart(next, nextSeed),
      recording: () => table.recording(),
    };
    return { ready: { dropped }, handlers };
  });
}
