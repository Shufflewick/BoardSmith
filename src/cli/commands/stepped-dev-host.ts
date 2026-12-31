import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { styleText } from 'node:util';
import type { Carried, Json, PresenceChange, SeatColour, Timer } from '../../stepped/index.js';
import type { Answer } from '../../ui/host/format.js';
import type { RecordedPosition, RecordedStep } from '../../stepped/testing.js';
import type { BotSearch, BotSearched, Deal, DevTableShown } from '../dev-host/stepped-dev-table.js';
import type { SteppedSearchCalls, SteppedTableCalls, SteppedTableReady, SteppedTableStart, SteppedWorkerStart } from '../dev-host/stepped-table-worker.js';
import { startRulesWorker, type RulesWorker } from '../dev-host/rules-worker.js';
import { createNodeWorldClock } from '../dev-host/node-world-clock.js';
import { readCarried, writeCarried } from '../dev-host/stepped-carry-store.js';
import { seatPage } from '../dev-host/seat-page.js';
import { PLAYBACK_LIMIT_MS } from '../../stepped/ui/playback.js';
import { withCommandBuildDir } from '../lib/command-build-dir.js';
import { RECORDINGS_DIR } from '../lib/stepped-game.js';
import { getProjectContext } from '../lib/project-context.js';
import { buildRuntimeBundle, cliSourceFile } from './game-runtime.js';
import { toPosix } from '../lib/posix-path.js';

// A request the seat's table page sent, for the table to answer by the call of the same name.
type Asked<K extends 'nextPick' | 'play' | 'undo'> = { readonly type: 'request'; readonly requestId: string; readonly seat: number; readonly op: K; readonly payload: SteppedTableCalls[K][0][1] };

export type FromPage =
  | Asked<'nextPick'>
  | Asked<'play'>
  | Asked<'undo'>
  | { readonly type: 'travel'; readonly to: number }
  | { readonly type: 'restart' }
  // The dev bar's Deal: a new game from the seed, seat count, options and scenario it names.
  | ({ readonly type: 'deal' } & Deal)
  // The dev bar's debug panel: the table starts again from this data, at the position it stands at.
  | { readonly type: 'edit'; readonly data: Json }
  // The dev bar's Run out the timer: the time limit runs out now rather than at its deadline. It names the deadline the bar showed, so a press that crosses the deadline runs out no later limit.
  | { readonly type: 'expire'; readonly deadlineAt: number | null }
  // The dev bar's stand-in for waiting: dev's world clock moves forward to the next wake, which runs now. It names when the wake the bar showed is due, so a late press runs no other.
  | { readonly type: 'wake'; readonly at: number }
  | { readonly type: 'save' }
  // The dev bar's stand-in for the lobby's colour picker: the seat takes the palette's colour of this id.
  | { readonly type: 'colour'; readonly seat: number; readonly colour: string }
  // The seat this page shows, sent when it opens and when it changes seat or switches Follow whose turn it is.
  | { readonly type: 'seat'; readonly seat: number; readonly mode: SeatMode }
  // Whether the board holds the page while it plays back a move's events, sent after each table with events and whenever it changes, naming the last table's eventsId it was shown.
  | { readonly type: 'playback'; readonly holding: boolean; readonly eventsId?: number }
  | { readonly type: 'leave'; readonly seat: number }
  // The seats this page's Debug panel shows, none while it is closed: a world's host works out no others but those the world holds.
  | { readonly type: 'inspect'; readonly seats: readonly number[] };

// A tab follows whose turn it is, playing every seat no bot plays; stays on the seat in its address, or the one chosen where no bot can play; or, with Follow switched off or a seat chosen by name, plays its seat against the bots, which take each seat no tab has open (#2205, #2206).
export type SeatMode = 'following' | 'seated' | 'againstBots';
const SEAT_MODES: readonly string[] = ['following', 'seated', 'againstBots'] satisfies readonly SeatMode[];

export type ToPage =
  | { readonly type: 'answer'; readonly requestId: string; readonly result: SteppedTableCalls['play' | 'nextPick' | 'undo'][1] }
  // The rules stopped running before they answered, so the page cannot know whether its request was taken.
  | { readonly type: 'unreachable'; readonly requestId: string }
  // `deadlineAt` and `serverNow` (the host's clock as the table was sent) as the Pub's game_state carries them, `eventsId` for a page's playback message to name the table it answers, and `deals`, which goes up as the table starts again.
  | ({ readonly type: 'table'; readonly notice?: string; readonly deadlineAt: number | null; readonly serverNow: number; readonly eventsId: number; readonly deals: number; readonly openSeats: readonly number[]; readonly hasBot: boolean; readonly palette: readonly SeatColour[]; readonly seatColours: readonly SeatColour[] } & DevTableShown)
  | { readonly type: 'notice'; readonly notice: string };

export interface SteppedDevHost {
  join(page: (message: ToPage) => void): Promise<{ receive(message: FromPage): Promise<void>; leave(): void }>;
  // Load the saved rules into a new worker and replay the moves into them; the old rules keep running if they do not load.
  reload(file: string): Promise<void>;
  close(): Promise<void>;
}

// Short, so a page reloaded or switched to another seat in a moment does not depart.
const DEPART_GRACE_MS = 2000;

// A page ends its own playback at the limit; past it and a little more, the page is asleep or gone, and the bots stop waiting for it.
const PLAYBACK_WAIT_MS = PLAYBACK_LIMIT_MS + 10_000;

// The time limit a window runs under: it keeps its deadline while the game stays in the window, and its deadline is gone once its time ran out.
interface Clock {
  readonly window: Timer['window'];
  readonly idle: string;
  readonly deadline: number | null;
}

// A new window, or one the game comes back to after a wait, starts a fresh clock, as the platform's does.
function clockAfter(clock: Clock | null, timer: Timer | null, now: number): Clock | null {
  if (timer === null) return null;
  if (clock !== null && clock.window === timer.window && clock.idle === timer.idle) return clock;
  return { window: timer.window, idle: timer.idle, deadline: now + timer.seconds * 1000 };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Each save's rules run in workers the host terminates on the next save, as Node never unloads a module (#885): the table, and the bots' search beside it.
interface SteppedWorkers {
  readonly table: RulesWorker;
  readonly search: RulesWorker;
  readonly hasBot: boolean;
}

async function startSteppedWorkers(cwd: string, rulesPath: string, start: SteppedTableStart): Promise<SteppedWorkers & SteppedTableReady> {
  const workerSource = JSON.stringify(toPosix(cliSourceFile('dev-host/stepped-table-worker.ts')));
  const index = JSON.stringify(join(relative(cwd, rulesPath), 'index.ts'));
  return withCommandBuildDir(cwd, 'dev', async (tempDir) => {
    const bundle = await buildRuntimeBundle({
      rulesPath,
      tempDir,
      name: 'stepped-table',
      context: getProjectContext(cwd),
      exports: [`import { serveSteppedTable } from ${workerSource};`, `serveSteppedTable(rules.game, ${index});`],
    });
    const table = await startRulesWorker(bundle, { role: 'table', start } satisfies SteppedWorkerStart);
    try {
      const search = await startRulesWorker(bundle, { role: 'search' } satisfies SteppedWorkerStart);
      return { table: table.worker, search: search.worker, ...(table.ready as SteppedTableReady) };
    } catch (error) {
      await table.worker.close();
      throw error;
    }
  });
}

// The table `boardsmith dev` hosts for a @boardsmith/engine/stepped game, with the file a campaign keeps what it carried in (null for none), the seats its bots play and boardsmith.json's colorPalette (empty for none). Pages, reloads and saves take turns, so each runs on the rules the one before it left.
export async function startSteppedDevHost(args: { readonly cwd: string; readonly rulesPath: string; readonly seats: number; readonly seed: string; readonly carryStore: string | null; readonly bots: readonly number[]; readonly palette: readonly SeatColour[] }): Promise<SteppedDevHost> {
  const { cwd, rulesPath, carryStore, bots, palette } = args;
  // Each new game gets a seed of its own, so it deals differently from the last, unless the dev bar deals one.
  let deal: Deal = { seed: args.seed, seats: args.seats, options: {} };
  let sittings = 0;
  let carried: Carried | null = carryStore === null ? null : readCarried(carryStore, args.seats);
  // The state an edit started the table from, which a reload keeps and a new game drops.
  let edited: RecordedPosition | null = null;
  let current: SteppedWorkers = await startSteppedWorkers(cwd, rulesPath, { deal, edited, moves: null, carried, bots });
  // The seats the table's bots play: the --bot seats, and while a tab plays against the bots, each seat no tab has open (#2205).
  let seatedBots: readonly number[] = bots;
  let standing: readonly RecordedStep[] = [];
  // Each seat's colour, never two the same: a seat keeps its own through a deal, and a new seat takes the first colour no seat has, as the lobby gives one.
  const coloured = (kept: readonly SeatColour[], seats: number): SeatColour[] => {
    const colours = kept.slice(0, seats);
    for (const colour of palette) if (colours.length < seats && !colours.includes(colour)) colours.push(colour);
    return colours;
  };
  let seatColours = coloured([], args.seats);
  const clock = createNodeWorldClock();
  // How far the dev bar has moved the world's clock past real time, so later moves are stamped after the wakes it ran.
  let ahead = 0;
  const now = (): number => Date.now() + ahead;
  // Wherever the table now stands, its clock runs from the last time its steps were stamped with, or from real time once that has passed.
  const reclock = async (): Promise<void> => {
    const stamped = (step: RecordedStep): number => ('until' in step ? step.until : 'now' in step ? (step.now ?? 0) : 0);
    ahead = (await call('recording')).moves.reduce((most, step) => Math.max(most, stamped(step) - Date.now()), 0);
  };
  // It runs out at its deadline, as the platform's does, or earlier from the dev bar. A new game, a move gone back to and saved rules each start it again.
  let timeLimit: Clock | null = null;
  const deadlines = createNodeWorldClock();
  // Each open page, with the seat it shows once it has said.
  const pages = new Map<(message: ToPage) => void, number | null>();
  // Whether any page has yet said its seat.
  let watched = false;
  const modes = new Map<(message: ToPage) => void, SeatMode>();
  // The seats each page's Debug panel shows, which nobody sits in by looking at them.
  const inspected = new Map<(message: ToPage) => void, readonly number[]>();
  // The seats of tabs closed a moment ago, which no bot takes before the grace, as a reloaded tab comes back to its seat.
  const closing = new Map<number, ReturnType<typeof setTimeout>>();
  const departing = new Map<number, ReturnType<typeof setTimeout>>();
  // The pages the bots wait for, each holding a playback or not yet having said whether the last events it was sent start one, until the wait runs out.
  const held = new Map<(message: ToPage) => void, ReturnType<typeof setTimeout>>();
  // The last table with events each page was sent, which only its answer ends the wait for.
  const lastEvents = new Map<(message: ToPage) => void, number>();
  let tables = 0;
  // How many times the table has started again from a deal or an edit.
  let deals = 0;
  // A world that stays too big is told once in the terminal, however its size changes.
  let wasTooBig = false;
  // Whether the last showing failed, so pages may be behind the table.
  let unshown = false;
  const unwait = (page: (message: ToPage) => void): void => {
    clearTimeout(held.get(page));
    held.delete(page);
  };
  // A page sent events for its seat may play them back, so the bots wait to hear.
  const awaitPlayback = (page: (message: ToPage) => void, table: Extract<ToPage, { type: 'table' }>): void => {
    const seat = pages.get(page);
    if (typeof seat !== 'number' || (seatPage(table, seat).frame?.events.length ?? 0) === 0) return;
    lastEvents.set(page, table.eventsId);
    wait(page);
  };
  // The wait runs from when the events were sent, so a page saying it holds cannot stretch it; an answer to older events leaves the wait for the newer, and one to newer events ends it, as the page answers the newest table it plays nothing of (#2183).
  const heard = (message: Extract<FromPage, { type: 'playback' }>, page: (message: ToPage) => void): void => {
    const waited = lastEvents.get(page);
    if (!message.holding && waited !== undefined && message.eventsId !== undefined && message.eventsId >= waited) unwait(page);
  };
  const wait = (page: (message: ToPage) => void): void => {
    clearTimeout(held.get(page));
    held.set(
      page,
      setTimeout(() => {
        void inTurn(async () => {
          if (!held.has(page)) return;
          unwait(page);
          await show(`Seat ${pages.get(page)}'s page did not say its playback ended within ${PLAYBACK_WAIT_MS / 1000} seconds, so the bots play on.`);
          await playOwed();
        });
      }, PLAYBACK_WAIT_MS),
    );
  };
  const call = <K extends keyof SteppedTableCalls>(type: K, ...callArgs: SteppedTableCalls[K][0]) => current.table.call<SteppedTableCalls[K][1]>(type, callArgs);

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
        await call('runDue', now());
        await show();
      } catch (error) {
        await show(`The world's clock stopped: ${messageOf(error)}`);
        return;
      }
      await playOwed();
    });

  const showing = (seat: number) => [...pages.values()].includes(seat);

  // A presence change the rules refuse or throw at is told, and is tried again at the next showing, as the table did not record it.
  const changePresence = async (seat: number, change: PresenceChange): Promise<string | undefined> => {
    try {
      const result = await call('presence', seat, change, now());
      return result.ok ? undefined : `Seat ${seat}'s ${change} was refused: ${result.reason}`;
    } catch (error) {
      return `Seat ${seat}'s ${change} threw: ${messageOf(error)}`;
    }
  };

  const departAfterGrace = async (seat: number): Promise<void> => {
    if (showing(seat) || !(await call('present')).includes(seat)) return;
    await show(await changePresence(seat, 'depart'));
  };

  // What the pages show and what the world has seen are kept alike: a seat with a page open has arrived, and one with none departs after the grace.
  const settle = async (): Promise<string[]> => {
    const present = new Set(await call('present'));
    const told: string[] = [];
    for (const seat of new Set(pages.values())) {
      if (seat === null) continue;
      clearTimeout(departing.get(seat));
      departing.delete(seat);
      const refused = present.has(seat) ? undefined : await changePresence(seat, 'arrive');
      if (refused !== undefined) told.push(refused);
    }
    for (const seat of present) {
      if (showing(seat) || departing.has(seat)) continue;
      departing.set(
        seat,
        setTimeout(() => {
          departing.delete(seat);
          void inTurn(() => departAfterGrace(seat));
        }, DEPART_GRACE_MS),
      );
    }
    return told;
  };

  // Seated before the table is shown, so the page sees who plays each seat and the bot plays its move, if due, next.
  const seatBots = async (): Promise<string | undefined> => {
    const asked = [...modes.values()];
    // A tab looking at a --bot seat plays no side, so the bot never plays both (#2206).
    const against = [...modes].some(([page, mode]) => {
      const seat = pages.get(page);
      return mode === 'againstBots' && typeof seat === 'number' && !bots.includes(seat);
    });
    const empty = current.hasBot && against && !asked.includes('following') ? Array.from({ length: deal.seats }, (_, i) => i + 1).filter((seat) => !showing(seat) && !closing.has(seat)) : [];
    const wanted = [...new Set([...bots, ...empty])].sort((a, b) => a - b);
    const taken = wanted.filter((seat) => !seatedBots.includes(seat));
    const freed = seatedBots.filter((seat) => !wanted.includes(seat));
    if (taken.length === 0 && freed.length === 0) return undefined;
    await call('setBots', wanted);
    seatedBots = wanted;
    const seats = (list: readonly number[]) => `seat${list.length === 1 ? '' : 's'} ${new Intl.ListFormat('en').format(list.map(String))}`;
    const told = [];
    if (taken.length > 0) told.push(`A bot plays ${seats(taken)}, which no tab has open, while a tab plays against the bots. Switch Follow whose turn it is back on to give ${taken.length === 1 ? 'it' : 'them'} back.`);
    if (freed.length > 0) told.push(`The bot no longer plays ${seats(freed)}.`);
    return told.join(' ');
  };

  // A move gone back to in the move list is looked at, not played on, so no clock runs there, and a move played from it starts a fresh one. Returns the deadline the pages count down to.
  const startTimeLimit = (shown: DevTableShown, serverNow: number): number | null => {
    const armed = shown.at < shown.moves.length ? null : clockAfter(timeLimit, shown.timer, serverNow);
    timeLimit = armed;
    const deadline = armed?.deadline ?? null;
    if (armed === null || deadline === null) deadlines.arm(null, () => {});
    else deadlines.arm(deadline - serverNow, () => void runOutAtDeadline(armed));
    return deadline;
  };

  // A refused message is told only to the page that sent it, while every page is shown the table, which the refused work may have moved on.
  const show = async (notice?: string, to: Iterable<(message: ToPage) => void> = pages.keys(), refused?: { readonly page: (message: ToPage) => void; readonly notice: string }): Promise<void> => {
    let message: (said: string | undefined) => ToPage;
    try {
      const unsettled = await settle();
      const seated = await seatBots();
      const openSeats = [...new Set(pages.values())].filter((seat) => seat !== null).sort((a, b) => a - b);
      const shown = await call('shown', [...openSeats, ...[...inspected.values()].flat()]);
      standing = shown.moves.slice(0, shown.at);
      if (shown.tooBig !== null && !wasTooBig) console.warn(styleText('yellow', `  [boardsmith dev] ${shown.tooBig}`));
      wasTooBig = shown.tooBig !== null;
      const serverNow = Date.now();
      const deadlineAt = startTimeLimit(shown, serverNow);
      tables += 1;
      const table = { type: 'table', ...shown, deadlineAt, serverNow, eventsId: tables, openSeats, deals, hasBot: current.hasBot, palette, seatColours } as const;
      message = (said) => {
        const told = [shown.notice, notice, said, ...unsettled, seated].filter((one) => one !== undefined).join(' ');
        return told === '' ? table : { ...table, notice: told };
      };
      unshown = false;
      clock.arm(shown.nextWake === null ? null : shown.nextWake - now(), () => void runWakes());
    } catch (error) {
      // A table that could not be shown may stand in a later window than the one the deadline was set for.
      deadlines.arm(null, () => {});
      unshown = true;
      message = (said) => ({ type: 'notice', notice: [notice, said, `The table could not be shown: ${messageOf(error)}`].filter((one) => one !== undefined).join(' ') });
    }
    for (const page of to) {
      const sent = message(page === refused?.page ? refused.notice : undefined);
      if (sent.type === 'table') awaitPlayback(page, sent);
      page(sent);
    }
  };

  let searching = false;
  let closed = false;
  // A bot searches outside the turn, so the table answers the seats meanwhile; the table plays the answer only if no step came first, and the search running looks again when it ends.
  const search = (asked: BotSearch): void => {
    if (searching) return;
    searching = true;
    const workers = current;
    void workers.search
      .call<SteppedSearchCalls['search'][1]>('search', [asked.request] satisfies SteppedSearchCalls['search'][0])
      .catch((error: unknown): BotSearched => ({ threw: messageOf(error) }))
      .then((answer) =>
        inTurn(async () => {
          searching = false;
          if (closed) return;
          let played: Answer | null = null;
          try {
            if (workers === current) played = await call('playBot', asked.id, answer);
          } catch (error) {
            return show(`The rules threw: ${messageOf(error)}`);
          }
          if (played !== null) await show(played.ok ? undefined : played.reason);
          if (played?.ok !== false) await playOwed();
        }),
      );
  };

  // The work the game waits on and the bots' moves, each shown as it is made, as the platform makes them after the step before. None is made until a first page has said its seat, so somebody sees the deal.
  const playOwed = async (): Promise<void> => {
    for (;;) {
      if (held.size > 0 || !watched) return;
      let owed: SteppedTableCalls['owed'][1];
      try {
        owed = await call('owed');
      } catch (error) {
        return show(`The rules threw: ${messageOf(error)}`);
      }
      if (owed === null) return;
      if ('search' in owed) return search(owed.search);
      await show(owed.ok ? undefined : owed.reason);
      if (!owed.ok) return;
    }
  };

  const save = async (): Promise<string> => {
    const recording = await call('recording');
    const path = join(RECORDINGS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    mkdirSync(join(cwd, RECORDINGS_DIR), { recursive: true });
    writeFileSync(join(cwd, path), `${JSON.stringify(recording, null, 2)}\n`);
    return path;
  };

  // The seed is kept only once the new game has started from it, so a failed start leaves the host and the table on the same deal.
  const restartWith = async (next: Carried | null): Promise<void> => {
    const nextDeal = { ...deal, seed: `${args.seed}-${sittings + 1}` };
    await call('restart', next, nextDeal);
    sittings += 1;
    deal = nextDeal;
    edited = null;
  };

  // A deal the dev bar asks for starts this sitting again, as New game does on a game that has not ended.
  const dealAgain = async (asked: Deal): Promise<void> => {
    if (asked.seats !== deal.seats) {
      const one = (count: number) => `${count} seat${count === 1 ? '' : 's'}`;
      if (carryStore !== null) throw new Error(`A campaign keeps what each seat carried, so dev deals it at the ${one(deal.seats)} it started with. Run boardsmith dev --players ${asked.seats} --reset to start the campaign again at ${asked.seats}.`);
      const lost = bots.find((bot) => bot > asked.seats);
      if (lost !== undefined) throw new Error(`The bot plays seat ${lost}, which a table of ${asked.seats} does not have. Deal at least ${Math.max(...bots)} seats, or start boardsmith dev with other --bot seats.`);
      if (bots.length >= asked.seats) throw new Error(`The bot plays ${one(bots.length)}, so a table of ${asked.seats} leaves nobody to play it. Deal more seats.`);
      // boardsmith.json's palette was checked against the seats the rules took when dev started, which saved rules may raise.
      if (palette.length > 0 && palette.length < asked.seats) throw new Error(`boardsmith.json "colorPalette" has ${palette.length} colour${palette.length === 1 ? '' : 's'}, but this deal seats ${asked.seats} players: give at least one colour per seat, then restart boardsmith dev.`);
    }
    await call('restart', carried, asked);
    deal = asked;
    edited = null;
    seatColours = coloured(seatColours, deal.seats);
  };

  const recolour = ({ seat, colour }: Extract<FromPage, { type: 'colour' }>): Promise<void> => {
    const chosen = palette.find(({ id }) => id === colour);
    if (chosen === undefined) throw new Error(`boardsmith.json's "colorPalette" has no colour ${colour}. Pick one of ${palette.map(({ id }) => id).join(', ')}.`);
    const holder = seatColours.indexOf(chosen) + 1;
    if (holder !== 0 && holder !== seat) throw new Error(`Seat ${holder} has ${chosen.label}, and no two seats share a colour. Give seat ${holder} another colour first.`);
    seatColours = seatColours.map((had, index) => (index === seat - 1 ? chosen : had));
    return show();
  };

  // A game that has ended carries what it leaves into the next sitting, kept in the project folder; one that has not starts its sitting again.
  const newSitting = async (): Promise<string | undefined> => {
    // A scenario's position is the author's test, not the campaign's progress.
    if (carryStore !== null && deal.scenario !== undefined) {
      await restartWith(carried);
      return 'A sitting dealt from a scenario carries nothing into the campaign, so this one deals the scenario again.';
    }
    if (carryStore !== null && edited !== null) {
      await restartWith(carried);
      return 'A sitting started from an edit carries nothing into the campaign, so this one is dealt again.';
    }
    const next = carryStore === null ? null : await call('carry');
    if (carryStore !== null && next !== null) {
      // Kept only once the next sitting has started from it, so a setup that throws on it leaves the store as it was.
      await restartWith(next);
      await writeCarried(carryStore, next);
      carried = next;
      return `Started the next sitting with what the last one carried, kept in ${relative(cwd, carryStore)}.`;
    }
    await restartWith(carried);
    return carried === null ? undefined : 'The game had not ended, so this sitting starts again from what the last one carried.';
  };

  const answer = async ({ requestId, seat, op, payload }: Extract<FromPage, { type: 'request' }>, page: (message: ToPage) => void): Promise<void> => {
    if (op === 'nextPick') return page({ type: 'answer', requestId, result: await call('nextPick', seat, payload) });
    if (op !== 'play' && op !== 'undo') return page({ type: 'answer', requestId, result: { ok: false, reason: `The table answers nextPick, play and undo, not ${String(op)}.` } });
    const result = op === 'play' ? await call('play', seat, payload, now()) : await call('undo', seat, payload);
    // The table pushes the new views before it answers, as the Pub's does.
    if (result.ok) await show();
    // Rules that stopped while the table was shown may have lost the move with them.
    if (current.table.stopped) return page({ type: 'unreachable', requestId });
    page({ type: 'answer', requestId, result });
    if (result.ok) await playOwed();
  };

  const sitDown = (page: (message: ToPage) => void, seat: number, mode: SeatMode): void => {
    if (!SEAT_MODES.includes(mode)) throw new Error(`The page sent the seat mode ${JSON.stringify(mode)}, not one of ${SEAT_MODES.join(', ')}. Reload the page.`);
    pages.set(page, seat);
    watched = true;
    modes.set(page, mode);
    clearTimeout(closing.get(seat));
    closing.delete(seat);
  };

  // Why a tab that asks to play against the bots gets none, told once as it asks.
  const noBotFor = (): string | undefined => {
    if (!current.hasBot) return 'This game has no bot, so no seat is played for you. Give its rules.game a bot (see Bots in the docs) to play against it.';
    if ([...modes.values()].includes('following')) return 'No bot takes a seat while another tab follows whose turn it is, as that tab plays every seat. Switch Follow whose turn it is off in that tab, or close it, to play against the bot.';
    return undefined;
  };

  // A page still on a seat given up is somebody sitting down in the chair, so it arrives again at the showing.
  const seatChange = async (message: Extract<FromPage, { readonly type: 'seat' | 'leave' | 'colour' }>, page: (message: ToPage) => void): Promise<void> => {
    const { seat } = message;
    if (!(Number.isInteger(seat) && seat >= 1 && seat <= deal.seats)) throw new Error(`There is no seat ${seat} at this table of ${deal.seats}.`);
    if (message.type === 'colour') return recolour(message);
    // A page closed while its message waited its turn shows nothing.
    if (!pages.has(page)) return;
    if (message.type === 'leave') return show(await changePresence(seat, 'leave'));
    sitDown(page, seat, message.mode);
    await show(message.mode === 'againstBots' ? noBotFor() : undefined);
  };

  // The window's time ran out once: it gets no second deadline, however long it lasts, as on the platform. Returns why the rules refused, if they did.
  const runOut = async (): Promise<string | undefined> => {
    const ran = await call('expire');
    if (!ran.ok) return ran.reason;
    if (timeLimit !== null) timeLimit = { ...timeLimit, deadline: null };
    return undefined;
  };

  // Only the time limit still running when its turn comes runs out, and only once, even if the rules refuse its idle move.
  const runOutAtDeadline = (armed: Clock): Promise<void> =>
    inTurn(async () => {
      if (closed || timeLimit !== armed) return;
      timeLimit = { ...armed, deadline: null };
      let refused: string | undefined;
      try {
        refused = await runOut();
      } catch (error) {
        return show(`The time ran out, and the rules threw: ${messageOf(error)}`);
      }
      await show(refused);
      await playOwed();
    });

  const runOutShown = async (deadlineAt: number | null): Promise<void> => {
    if (deadlineAt !== (timeLimit?.deadline ?? null)) throw new Error('The time limit the bar showed has already run out or started again, so dev ran out none. Press Run out the timer again to run out the one it shows now.');
    const refused = await runOut();
    if (refused !== undefined) throw new Error(refused);
    await show();
  };

  // The wake runs at its own time, as the engine refuses one run before it is due.
  const runNextWake = async (at: number): Promise<void> => {
    const due = await call('due');
    if (due !== at) throw new Error('The wake the bar showed is no longer the next one due here, so dev ran none. Press Run next wake again to run the one it shows now.');
    ahead = Math.max(ahead, due - Date.now());
    await call('runDue', now());
    await show();
  };

  // A move gone back to, a new game or an edit starts the time limit again.
  const startOver = async (message: Extract<FromPage, { type: 'travel' | 'restart' | 'deal' | 'edit' }>): Promise<void> => {
    let told: string | undefined;
    if (message.type === 'travel') await call('travel', message.to);
    else if (message.type === 'edit') {
      edited = await call('edit', message.data);
      told = 'Started the table again from the edited state.';
    }
    else if (message.type === 'deal') {
      const { type: _, ...asked } = message;
      await dealAgain(asked);
      // As the page moves a tab on a seat the deal dropped to seat 1, before the bots take the seats no tab has open.
      for (const [open, at] of pages) if (at !== null && at > deal.seats) pages.set(open, 1);
    }
    else told = await newSitting();
    if (message.type !== 'travel') deals += 1;
    timeLimit = null;
    await reclock();
    await show(told);
  };

  const handle = async (message: FromPage, page: (message: ToPage) => void): Promise<void> => {
    if (message.type === 'request') return answer(message, page);
    if (message.type === 'save') return show(`Saved ${await save()}; \`boardsmith test\` replays it.`);
    if (message.type === 'inspect') {
      if (!pages.has(page)) return;
      inspected.set(page, message.seats);
      // The other pages' tables are as they were, unless they were last told the table could not be shown.
      return show(undefined, unshown ? pages.keys() : [page]);
    }
    if ('seat' in message) await seatChange(message, page);
    else if (message.type === 'playback') heard(message, page);
    else if (message.type === 'wake') await runNextWake(message.at);
    else if (message.type === 'expire') await runOutShown(message.deadlineAt);
    else await startOver(message);
    await playOwed();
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
              if (message.type === 'request') {
                const { requestId } = message;
                page(current.table.stopped ? { type: 'unreachable', requestId } : { type: 'answer', requestId, result: { ok: false, reason: messageOf(error) } });
              }
              await show(undefined, pages.keys(), { page, notice: messageOf(error) });
            }
          }),
        leave: () => {
          const seat = pages.get(page);
          pages.delete(page);
          modes.delete(page);
          inspected.delete(page);
          if (typeof seat === 'number' && !showing(seat) && [...modes.values()].includes('againstBots')) {
            clearTimeout(closing.get(seat));
            closing.set(
              seat,
              setTimeout(() => {
                closing.delete(seat);
                void inTurn(async () => {
                  await show();
                  await playOwed();
                });
              }, DEPART_GRACE_MS),
            );
          }
          unwait(page);
          lastEvents.delete(page);
          // Shown again, so the other pages' seat menus drop the seat this page had open.
          void inTurn(async () => {
            await show();
            await playOwed();
          });
        },
      };
    },
    reload(file) {
      return inTurn(async () => {
        let next: Awaited<ReturnType<typeof startSteppedWorkers>>;
        try {
          next = await startSteppedWorkers(cwd, rulesPath, { deal, edited, moves: standing, carried, bots: seatedBots });
        } catch (error) {
          await show(`The rules did not reload: ${messageOf(error)}`);
          return;
        }
        const replaced = current;
        current = next;
        deal = next.deal;
        edited = next.edited;
        timeLimit = null;
        await Promise.all([replaced.table.close(), replaced.search.terminate()]);
        await reclock();
        // Written with /, so the notice reads the same on every platform.
        await show(next.dropped ?? `Reloaded the rules after ${relative(cwd, file).split(sep).join('/')} changed, and replayed the moves.`);
        await playOwed();
      });
    },
    close: async () => {
      closed = true;
      clock.arm(null, () => {});
      deadlines.arm(null, () => {});
      for (const timer of [...departing.values(), ...held.values(), ...closing.values()]) clearTimeout(timer);
      await Promise.all([current.table.close(), current.search.terminate()]);
    },
  };
}
