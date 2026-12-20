import type { Carried, GameRules, Json, PickOffer, PresenceChange } from '../../next/index.js';
import type { Answer } from '../../next/ui/index.js';
import type { RecordedStep, Recording } from '../../next/testing.js';
import { createDevTable, type DevTableShown } from './next-dev-table.js';
import { serveRules } from './rules-worker.js';

// What a worker's table starts from: the moves the table it replaces stood after.
export interface NextTableStart {
  readonly seats: number;
  readonly seed: string;
  readonly moves: readonly RecordedStep[];
  readonly carried: Carried | null;
}

type MoveSoFar = { readonly move: string; readonly picks: Readonly<Record<string, Json>> };

export interface NextTableCalls {
  shown: [[], DevTableShown];
  nextPick: [[seat: number, partial: MoveSoFar], Answer<{ readonly next: PickOffer | null }>];
  play: [[seat: number, submission: MoveSoFar & { readonly step: number }, now: number], Answer];
  due: [[], number | null];
  runDue: [[now: number], void];
  presence: [[seat: number, change: PresenceChange, now: number], Answer];
  present: [[], number[]];
  undo: [[seat: number, request: { readonly step: number }], Answer];
  travel: [[to: number], void];
  carry: [[], Carried | null];
  restart: [[carried: Carried | null], void];
  recording: [[], Recording];
}

// Called from the bundle entry dev-next writes, which fallow cannot see.
// fallow-ignore-next-line unused-export
export function serveNextTable(game: GameRules<unknown> | undefined, index: string): void {
  serveRules({ game }, ({ game: loaded }, data) => {
    if (loaded === undefined) throw new Error(`${index} no longer exports a game written with boardsmith/next.`);
    const { seats, seed, moves, carried } = data as NextTableStart;
    const table = createDevTable(loaded, { seats, seed, carried });
    const dropped = table.resume(moves) ?? null;
    const handlers: { [K in keyof NextTableCalls]: (args: NextTableCalls[K][0]) => NextTableCalls[K][1] } = {
      shown: () => table.shown(),
      nextPick: ([seat, partial]) => table.nextPick(seat, partial),
      play: ([seat, submission, now]) => table.play(seat, submission, now),
      due: () => table.due(),
      runDue: ([now]) => table.runDue(now),
      presence: ([seat, change, now]) => table.presence(seat, change, now),
      present: () => table.present(),
      undo: ([seat, request]) => table.undo(seat, request),
      travel: ([to]) => table.travel(to),
      carry: () => table.carry(),
      restart: ([next]) => table.restart(next),
      recording: () => table.recording(),
    };
    return { ready: { dropped }, handlers };
  });
}
