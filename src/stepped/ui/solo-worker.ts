import type { Answer, SoloRun, TableRequest } from '../../ui/host/format.js';
import type { GameRules, Timer } from '../moves.js';
import { createSoloRun, thrownWords } from '../solo.js';
import type { Json } from '../state.js';

type Run = ReturnType<typeof createSoloRun<unknown, unknown>>;
type Request = { readonly requestId: string } & TableRequest;

// The run to start, once, then the table page's requests, and `next` whenever the page has shown the position named and may be shown what the game owes: its work or a bot's move.
export type ToSolo = ({ readonly type: 'start' } & SoloRun) | ({ readonly type: 'request' } & Request) | { readonly type: 'next'; readonly position: number };

export type FromSolo =
  | {
      readonly type: 'shown';
      // Counts up from 1, so a `next` for an older position is passed over.
      readonly position: number;
      readonly shown: ReturnType<Run['shown']>;
      readonly events: readonly Json[];
      readonly deadlineAt: number | null;
      readonly run: SoloRun;
    }
  | { readonly type: 'broke'; readonly reason: string }
  | { readonly type: 'answer'; readonly requestId: string; readonly result: Answer<{ readonly next?: unknown }> };

// A browser worker's own global scope is one.
export interface SoloPort {
  postMessage(message: FromSolo): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<ToSolo>) => void): void;
}

export const soloBroke = (message: string): string => `This solo run cannot go on: ${message}`;

// A browser runs a longer wait at once.
const LONGEST_WAIT_MS = 2 ** 31 - 1;

const sameLimit = (a: Timer | null, b: Timer | null): boolean => a?.window === b?.window && a?.idle === b?.idle;

// Runs out the time limit the game is under. One that ran out stays run out until the game sets another.
function soloClock(ranOut: (window: string | number) => void) {
  let timer: Timer | null = null;
  let deadline: number | null = null;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const wait = (): void => {
    if (timer === null || deadline === null) return;
    const left = deadline - Date.now();
    if (left > 0) {
      waiting = setTimeout(wait, Math.min(left, LONGEST_WAIT_MS));
      return;
    }
    deadline = null;
    ranOut(timer.window);
  };
  return {
    // The limit the game is under now: when it ends, or null for none.
    follow(next: Timer | null): number | null {
      if (sameLimit(timer, next)) return deadline;
      clearTimeout(waiting);
      timer = next;
      deadline = next === null ? null : Date.now() + next.seconds * 1000;
      wait();
      return deadline;
    },
  };
}

// The rules, their work, their clock and the bots run here, apart from the page, so the page still answers while a bot searches.
export function serveSolo(game: GameRules<unknown>, port: SoloPort): void {
  let run: Run | null = null;
  let position = 0;
  const show = (from: Run, events: readonly unknown[]): void => {
    position += 1;
    port.postMessage({ type: 'shown', position, shown: from.shown(), events: events as readonly Json[], deadlineAt: clock.follow(from.timer()), run: from.run() });
  };
  // What the game's own code may break: the page hears why, and the run is over.
  const guarded = (act: () => void, said: (message: string) => string = soloBroke): void => {
    try {
      act();
    } catch (error) {
      port.postMessage({ type: 'broke', reason: said(thrownWords(error)) });
    }
  };
  const clock = soloClock((window) =>
    guarded(() => {
      const events = run!.expire(window);
      if (events !== null) show(run!, events);
    }),
  );

  const asked = (at: Run, request: Request): void => {
    const { requestId } = request;
    let result: Answer<{ readonly next?: unknown; readonly events?: readonly unknown[] }>;
    try {
      result = request.op === 'nextPick' ? at.nextPick(request.payload) : request.op === 'undo' ? at.undo(request.payload) : at.play(request.payload);
    } catch (error) {
      // The run stands as it was before the move, so the player may make another.
      result = { ok: false, reason: thrownWords(error) };
    }
    if (request.op !== 'nextPick' && result.ok) {
      const { events = [] } = result;
      guarded(() => show(at, events));
      result = { ok: true };
    }
    port.postMessage({ type: 'answer', requestId, result: result as Answer<{ readonly next?: unknown }> });
  };

  const start = (kept: SoloRun): void => {
    guarded(
      () => {
        run = createSoloRun(game, kept);
      },
      (message) => message,
    );
    if (run !== null) guarded(() => show(run!, run!.opening));
  };

  port.addEventListener('message', ({ data }) => {
    if (data.type === 'start') return start(data);
    guarded(() => {
      if (run === null) throw new Error('the page asked for a move before its run had started.');
      if (data.type === 'request') return asked(run, data);
      const events = data.position === position ? run.step() : null;
      if (events !== null) show(run, events);
    });
  });
}
