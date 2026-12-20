import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { styleText } from 'node:util';
import type { PresenceChange } from '../../next/index.js';
import type { RecordedStep } from '../../next/testing.js';
import type { DevTableShown } from '../dev-host/next-dev-table.js';
import type { NextTableCalls, NextTableStart } from '../dev-host/next-table-worker.js';
import { startRulesWorker, type RulesWorker } from '../dev-host/rules-worker.js';
import { createNodeWorldClock } from '../dev-host/node-world-clock.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { RECORDINGS_DIR } from '../lib/next-game.js';
import { getProjectContext } from '../lib/project-context.js';
import { buildRuntimeBundle, cliSourceFile, toPosix } from './game-runtime.js';

// A request the seat's table page sent, for the table to answer by the call of the same name.
type Asked<K extends 'nextPick' | 'play' | 'undo'> = { readonly type: 'request'; readonly requestId: string; readonly seat: number; readonly op: K; readonly payload: NextTableCalls[K][0][1] };

export type FromPage =
  | Asked<'nextPick'>
  | Asked<'play'>
  | Asked<'undo'>
  | { readonly type: 'travel'; readonly to: number }
  | { readonly type: 'restart' }
  | { readonly type: 'save' }
  // The seat this page shows, sent when it opens and when it changes seat.
  | { readonly type: 'seat'; readonly seat: number }
  | { readonly type: 'leave'; readonly seat: number };

export type ToPage =
  | { readonly type: 'answer'; readonly requestId: string; readonly result: NextTableCalls['play' | 'nextPick' | 'undo'][1] }
  | ({ readonly type: 'table'; readonly notice?: string } & DevTableShown)
  | { readonly type: 'notice'; readonly notice: string };

export interface NextDevHost {
  join(page: (message: ToPage) => void): Promise<{ receive(message: FromPage): Promise<void>; leave(): void }>;
  // Load the saved rules into a new worker and replay the moves into them; the old rules keep running if they do not load.
  reload(file: string): Promise<void>;
  close(): Promise<void>;
}

// Short, so a page reloaded or switched to another seat in a moment does not depart.
const DEPART_GRACE_MS = 2000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Each save's rules run in a worker the host terminates on the next save, as Node never unloads a module (#885).
async function startNextTable(cwd: string, rulesPath: string, start: NextTableStart): Promise<{ readonly worker: RulesWorker; readonly dropped: string | null }> {
  const workerSource = JSON.stringify(toPosix(cliSourceFile('dev-host/next-table-worker.ts')));
  const index = JSON.stringify(join(relative(cwd, rulesPath), 'index.ts'));
  const { worker, ready } = await withCommandBuildDir(cwd, 'dev', async (tempDir) =>
    startRulesWorker(
      await buildRuntimeBundle({
        rulesPath,
        tempDir,
        name: 'next-table',
        context: getProjectContext(cwd),
        exports: [`import { serveNextTable } from ${workerSource};`, `serveNextTable(rules.game, ${index});`],
      }),
      start,
    ),
  );
  return { worker, dropped: (ready as { readonly dropped: string | null }).dropped };
}

// The table `boardsmith dev` hosts for a boardsmith/next game. Pages, reloads and saves take turns, so each runs on the rules the one before it left.
export async function startNextDevHost(args: { readonly cwd: string; readonly rulesPath: string; readonly seats: number; readonly seed: string }): Promise<NextDevHost> {
  const { cwd, rulesPath, seats, seed } = args;
  let current = (await startNextTable(cwd, rulesPath, { seats, seed, moves: [] })).worker;
  let standing: readonly RecordedStep[] = [];
  const clock = createNodeWorldClock();
  // Each open page, with the seat it shows once it has said.
  const pages = new Map<(message: ToPage) => void, number | null>();
  // The seats that arrived and have not departed or left since.
  const present = new Set<number>();
  const departing = new Map<number, ReturnType<typeof setTimeout>>();
  const call = <K extends keyof NextTableCalls>(type: K, ...callArgs: NextTableCalls[K][0]) => current.call<NextTableCalls[K][1]>(type, callArgs);

  let turn: Promise<void> = Promise.resolve();
  const inTurn = (work: () => Promise<void>): Promise<void> => {
    const run = turn.then(work);
    turn = run.catch((error: unknown) => console.error(styleText('red', `  [boardsmith dev] ${messageOf(error)}`)));
    return turn;
  };

  // A world's clock runs on real time: the next wake runs when it falls due, then the table is shown again.
  const runWakes = (): Promise<void> =>
    inTurn(async () => {
      try {
        await call('runDue', Date.now());
        await show();
      } catch (error) {
        await show(`The world's clock stopped: ${messageOf(error)}`);
      }
    });

  const showing = (seat: number) => [...pages.values()].includes(seat);

  const changePresence = async (seat: number, change: PresenceChange): Promise<void> => {
    if (change === 'arrive') present.add(seat);
    else present.delete(seat);
    const result = await call('presence', seat, change, Date.now());
    await show(result.ok ? undefined : `Seat ${seat}'s ${change} was refused: ${result.reason}`);
  };

  const arriveIfShown = async (seat: number): Promise<void> => {
    clearTimeout(departing.get(seat));
    departing.delete(seat);
    if (showing(seat) && !present.has(seat)) await changePresence(seat, 'arrive');
  };

  // Departing waits out the grace, then runs in turn, unless a page has opened on the seat since.
  const departLater = (seat: number): void => {
    if (showing(seat) || !present.has(seat) || departing.has(seat)) return;
    departing.set(
      seat,
      setTimeout(() => {
        departing.delete(seat);
        void inTurn(async () => {
          if (!showing(seat) && present.has(seat)) await changePresence(seat, 'depart');
        });
      }, DEPART_GRACE_MS),
    );
  };

  const show = async (notice?: string, to: Iterable<(message: ToPage) => void> = pages.keys()): Promise<void> => {
    let message: ToPage;
    try {
      const shown = await call('shown');
      standing = shown.moves.slice(0, shown.at);
      const told = [shown.notice, notice].filter((said) => said !== undefined).join(' ');
      message = { type: 'table', ...shown, ...(told === '' ? {} : { notice: told }) };
      const due = await call('due');
      clock.arm(due === null ? null : due - Date.now(), () => void runWakes());
    } catch (error) {
      message = { type: 'notice', notice: `${notice === undefined ? '' : `${notice} `}The table could not be shown: ${messageOf(error)}` };
    }
    for (const page of to) page(message);
  };

  const save = async (): Promise<string> => {
    const recording = await call('recording');
    const path = join(RECORDINGS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    mkdirSync(join(cwd, RECORDINGS_DIR), { recursive: true });
    writeFileSync(join(cwd, path), `${JSON.stringify(recording, null, 2)}\n`);
    return path;
  };

  const answer = async ({ requestId, seat, op, payload }: Extract<FromPage, { type: 'request' }>, page: (message: ToPage) => void): Promise<void> => {
    if (op === 'nextPick') return page({ type: 'answer', requestId, result: await call('nextPick', seat, payload) });
    if (op !== 'play' && op !== 'undo') return page({ type: 'answer', requestId, result: { ok: false, reason: `The table answers nextPick, play and undo, not ${String(op)}.` } });
    const result = op === 'play' ? await call('play', seat, payload, Date.now()) : await call('undo', seat, payload);
    // The table pushes the new views before it answers, as the Pub's does.
    if (result.ok) await show();
    return page({ type: 'answer', requestId, result });
  };

  // Which seat a page shows, or the seat it gives up: a page still on a seat given up is somebody sitting down in the chair.
  const seatChange = async (message: Extract<FromPage, { readonly type: 'seat' | 'leave' }>, page: (message: ToPage) => void): Promise<void> => {
    const { seat } = message;
    if (!(Number.isInteger(seat) && seat >= 1 && seat <= seats)) throw new Error(`There is no seat ${seat} at this table of ${seats}.`);
    if (message.type === 'leave') await changePresence(seat, 'leave');
    else {
      const was = pages.get(page) ?? null;
      pages.set(page, seat);
      if (was !== null && was !== seat) departLater(was);
    }
    return arriveIfShown(seat);
  };

  // A new game has seen nobody arrive, so every seat with a page open arrives again.
  const restartTable = async (): Promise<void> => {
    await call('restart');
    present.clear();
    for (const seat of new Set(pages.values())) if (seat !== null) await changePresence(seat, 'arrive');
  };

  const handle = async (message: FromPage, page: (message: ToPage) => void): Promise<void> => {
    if (message.type === 'request') return answer(message, page);
    if (message.type === 'seat' || message.type === 'leave') return seatChange(message, page);
    if (message.type === 'travel') await call('travel', message.to);
    if (message.type === 'restart') await restartTable();
    await show(message.type === 'save' ? `Saved ${await save()}; \`boardsmith test\` replays it.` : undefined);
  };

  return {
    async join(page) {
      pages.set(page, null);
      await inTurn(() => show(undefined, [page]));
      return {
        receive: (message) =>
          inTurn(async () => {
            try {
              await handle(message, page);
            } catch (error) {
              if (message.type === 'request') page({ type: 'answer', requestId: message.requestId, result: { ok: false, reason: messageOf(error) } });
              await show(messageOf(error));
            }
          }),
        leave: () => {
          const seat = pages.get(page) ?? null;
          pages.delete(page);
          if (seat !== null) departLater(seat);
        },
      };
    },
    reload(file) {
      return inTurn(async () => {
        let next: Awaited<ReturnType<typeof startNextTable>>;
        try {
          next = await startNextTable(cwd, rulesPath, { seats, seed, moves: standing });
        } catch (error) {
          await show(`The rules did not reload: ${messageOf(error)}`);
          return;
        }
        const replaced = current;
        current = next.worker;
        await replaced.close();
        await show(next.dropped ?? `Reloaded the rules after ${relative(cwd, file)} changed, and replayed the moves.`);
      });
    },
    close: () => {
      clock.arm(null, () => {});
      for (const timer of departing.values()) clearTimeout(timer);
      return current.close();
    },
  };
}
