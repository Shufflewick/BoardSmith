/// <reference path="../types/node-globals.d.ts" />
// Runs under Playwright, never vitest: `boardsmith smoke` bundles it with the spec, so a game needs no Playwright of its own.
import { test, type Browser, type BrowserContext, type CDPSession, type Frame, type Locator, type Page } from '@playwright/test';
import {
  actWithinPageTime,
  anyWithinPageTime,
  clocks,
  DEV_HOST_ALIVE_PATH,
  lastErrorsLand,
  lookWithinPageTime,
  PageClock,
  PageFrozen,
  ranOut,
  stopwatch,
  TRY_MS,
  withinPageTime,
} from './browser-smoke-clock.js';
import { PHONE_VIEWPORTS, sidewaysKey, sidewaysProblem, sidewaysScrolls } from './browser-smoke-layout.js';
import { chooseFromMenu, reopening, type DevHostMenu, type PressWithin } from './browser-smoke-menu.js';
import {
  clickArrived,
  clickReached,
  guardClicks,
  MODAL_DIALOGS,
  numberToEnter,
  pageControls,
  pageDialogs,
  pointerTookIt,
  PRESS_MARK,
  tracePointerWork,
  type PageControl,
  type Reached,
  watchThePointer,
} from './browser-smoke-page.js';
import {
  answered,
  choiceNotOffered,
  closedBarLayout,
  dealOptionStates,
  dealSeed,
  DEFAULT_SMOKE_SEED,
  inputFor,
  noClosedBarStarts,
  note,
  readyToTake,
  recordGreyed,
  recordPutOff,
  recordResolved,
  selectionsDiffer,
  SMOKE_ANNOTATION,
  SMOKE_SEEDS_ENV,
  SMOKE_SPEC_PATH,
  smokeActions,
  smokeDealPlayers,
  smokeDealSteps,
  smokeFailure,
  smokeProblems,
  smokeRecord,
  smokeSeeds,
  smokeSteps,
  smokeWalkLimit,
  smokeWorldSeats,
  startAnswering,
  stepAt,
  walkStopped,
  type DealOptionField,
  type DealOptionState,
  type ResolvedAction,
  type ResolvedMemory,
  type SeatAttempts,
  type SmokeDeal,
  type SmokeInputs,
  type SmokeInputView,
  type SmokeLayout,
  type SmokeWalk,
  type TypedValue,
  typedFrom,
} from './browser-smoke-verdict.js';

export type { SmokeInput, SmokeInputs, SmokeInputView } from './browser-smoke-verdict.js';
export { defineRealtimeSmokeTest, type RealtimeSmokeControl, type RealtimeSmokeTestOptions } from './browser-realtime-smoke.js';

export interface SmokeTestOptions {
  /**
   * Every action a player can take in this game, by the name its rules give it. The walk must take
   * each one at least once, unless {@link unreachable} names it, and fails on an action the game
   * offers that is not listed here. The chunk that adds an action adds its name here.
   */
  readonly actions: readonly string[];
  /**
   * The seed a table's games are dealt from, or a list of seeds, each walked in turn. The default
   * is {@link DEFAULT_SMOKE_SEED}. Every run with the same seeds walks the same games, so a failure
   * is walked again exactly by `boardsmith smoke`. Choose a seed whose deal offers an action that
   * only some deals offer (the cards a player is dealt decide it, say), rather than naming that
   * action in {@link unreachable}. An input reads the deal's seed (`seed` in what it reads), so a
   * deal can make its own choice, such as which character a player picks. A world is dealt by
   * `boardsmith dev` from its own seed and takes none.
   *
   * A deal is dealt at the game's `minPlayers`, as `boardsmith dev` starts, unless it names how
   * many players sit at it: `{ seed: 'Kim', players: 3 }`, for an action only a fuller table
   * offers. The walk acts for every seat of each deal. A deal can name the game options it is dealt
   * with, `{ seed: 'tar', gameOptions: { firstTower: 'Tar Works' } }`, for an action only those
   * options offer, such as one waiting on a random setup draw the option fixes; it is dealt with
   * the options `boardsmith dev` starts with for any it leaves out. A deal can name how many steps
   * the walk takes on it instead of {@link steps}, `{ seed: 'tar', steps: 60 }`, so a deal added
   * for one action that comes early does not walk as long as the main deal.
   */
  readonly seed?: SmokeDeal | readonly SmokeDeal[];
  /**
   * The listed actions no walk from a fresh game can reach, whatever the deal, each with a sentence
   * saying why: one offered only in a position play does not get to, such as a draw by threefold
   * repetition. The walk does not require them unless it sees one enabled, which it then must take
   * like any other; it fails if one fails. One it takes anyway is reported, so the declaration can
   * be removed. A declaration never changes the walk, so one the walk never reaches has it walk all
   * its {@link steps}. An action that ends the game, or that needs another seat to act first, does
   * not belong here: the walk starts a new game when a game ends, acts for every seat at a table,
   * and plays the {@link seats} a world's spec names.
   */
  readonly unreachable?: Readonly<Record<string, string>>;
  /** How many actions the walk takes at most on each deal that names no `steps` of its own. The default is {@link DEFAULT_SMOKE_STEPS}. */
  readonly steps?: number;
  /**
   * The values the walk types in an action's text or number fields, by action and then by pick
   * name, for a field whose value the game checks: a name only another player has, a number
   * only the rules accept. Without one the walk types "smoke test" in a text field and the field's
   * least number in a number field. For a pick of choices, the value is the label of the choice to
   * press; without one the walk presses the first. A value is the text or number itself, or a
   * function of what the page shows (`texts(selector)`), for a value known only once the game is
   * under way, such as the name of a player standing in the same square. A function that returns
   * nothing has the walk cancel the action and take it again once it gives a value, or once the
   * game has moved on; it is still required. The walk asks a function before opening its action
   * too, to take it while the page shows its value, so a function only reads the page. The game
   * refusing a value given here fails the walk, as any failed action does.
   */
  readonly inputs?: SmokeInputs;
  /**
   * The seats the walk plays in a world: how many (the first seats the world gives, 1, 2...), or
   * which, by number. Each plays in a browser of its own, a step each in turn, so an action that
   * needs another player there (one that names a player standing in the same place) can be taken.
   * The first walks the world; each other takes what only it is offered first, and otherwise
   * follows the first, taking the action it took last, so the seats stay together. Choose seats the
   * world brings together, as a seed is chosen at a table: seats that arrive in the same place,
   * say. An input can name the others (`otherSeats` in what it reads), and an action whose input
   * reads a value off the page now is taken first, while what it reads is there. The default is the
   * one seat the world gives the page. A table takes none: the walk already acts for every seat
   * there.
   */
  readonly seats?: number | readonly number[];
}

const DEFAULT_SMOKE_STEPS = 60;

const GAME_FRAME_PATHS = ['/__boardsmith-play', '/__boardsmith-world'];

// Every wait counts on the page's clock, so a loaded machine stretches a wait rather than failing it (#609).

const SHELL_WAIT_MS = 90_000;

const TURN_WAIT_MS = 30_000;

const PRESS_MS = 5_000;

const IDLE_STEPS = 5;

/**
 * Registers the smoke test for the game `boardsmith dev` serves at the configured base URL. Call it
 * once, at the top level of `tests/browser/smoke.spec.ts`.
 */
export function defineSmokeTest(options: SmokeTestOptions): void {
  test('seat a player, take every offered action, press every board control', async ({ page, browser }) => {
    const chosen = process.env[SMOKE_SEEDS_ENV];
    const seeds = smokeSeeds(options.seed, chosen === undefined ? undefined : (JSON.parse(chosen) as SmokeDeal[]));
    const seats = smokeWorldSeats(options.seats);
    const walk = newWalk(options);
    test.setTimeout(smokeWalkLimit(seeds.map((deal) => smokeDealSteps(deal, walk.steps)), seats));
    const memories: WalkMemory[] = [];
    const browsers: BrowserContext[] = [];
    await watchAPlayersPage(page, walk);
    try {
      await page.goto('/', { waitUntil: 'commit' });
      await takeASeat(page);
      await followTheActiveSeat(page);
      if (await canDeal(page)) {
        if (seats !== undefined) note(walk, TABLE_TAKES_NO_SEATS);
        await walkEveryDeal(page, seeds, walk, memories);
      } else {
        if (options.seed !== undefined || chosen !== undefined) note(walk, WORLD_TAKES_NO_SEED);
        const plays = await seatTheWorld(page, browser, seats, walk, browsers);
        memories.push(newMemory(null, null));
        await walkTheGame(plays, walk, memories[0], walk.steps);
      }
    } catch (error) {
      note(walk, walkStopped(error, PRESS_MS / 1000));
    } finally {
      await closeTheWalk(page, browsers);
    }
    const played = memories.reduce((sum, m) => ({ controls: sum.controls + m.controls, games: sum.games + m.games }), { controls: 0, games: 0 });
    const record = smokeRecord(walk, played);
    test.info().annotations.push({ type: SMOKE_ANNOTATION, description: JSON.stringify(record) });
    const problems = smokeProblems(walk);
    if (problems.length > 0) throw new Error(smokeFailure(walk, problems));
  });
}

async function closeTheWalk(page: Page, browsers: readonly BrowserContext[]): Promise<void> {
  clocks.get(page)?.stop();
  for (const opened of browsers) {
    for (const shown of opened.pages()) clocks.get(shown)?.stop();
    await opened.close();
  }
}

async function walkEveryDeal(page: Page, seeds: readonly SmokeDeal[], walk: SmokeWalk, memories: WalkMemory[]): Promise<void> {
  const form = await dealForm(page);
  for (const deal of seeds) {
    walk.seeds.push(deal);
    const table: TableDeal = {
      players: smokeDealPlayers(deal, form),
      options: dealOptionStates(form.options, deal),
      named: typeof deal === 'string' ? undefined : deal.gameOptions,
    };
    await dealFrom(page, dealSeed(deal), table);
    memories.push(newMemory(dealSeed(deal), table));
    await walkTheGame([newPlay(page, null)], walk, memories[memories.length - 1], smokeDealSteps(deal, walk.steps));
  }
}

const TABLE_TAKES_NO_SEATS =
  `This game is played at a table, where the walk acts for every seat in turn, so \`seats\` in ${SMOKE_SPEC_PATH} has ` +
  'nothing to choose. Remove `seats` there.';

const WORLD_TAKES_NO_SEED =
  `This game is a persistent world, which \`boardsmith dev\` deals from the one seed it gives that world, so \`seed\` in ` +
  `${SMOKE_SPEC_PATH} cannot choose its deal. Remove \`seed\` there (and run \`boardsmith smoke\` without \`--seed\`).`;

function newWalk(options: SmokeTestOptions): SmokeWalk {
  return {
    listed: smokeActions(options.actions),
    unreachable: { ...options.unreachable },
    offered: new Set(),
    enabled: new Set(),
    taken: new Set(),
    steps: smokeSteps(options.steps ?? DEFAULT_SMOKE_STEPS),
    errors: [],
    seeds: [],
    stalls: [],
    inputs: { ...options.inputs },
    wanting: new Map(),
    fieldsMet: new Map(),
    greyed: new Map(),
    seats: [],
    sideways: new Set(),
    closedBar: noClosedBarStarts(),
  };
}

const browserNames = new WeakMap<Page, string>();

function noteIn(page: Page, walk: SmokeWalk, problem: string): void {
  note(walk, `${browserNames.get(page) ?? ''}${problem}`);
}

async function watchAPlayersPage(page: Page, walk: SmokeWalk): Promise<void> {
  watchForErrors(page, walk);
  await recordWhatThePageShows(page);
  await page.addInitScript(tracePointerWork);
  startClock(page);
}

function watchForErrors(page: Page, walk: SmokeWalk): void {
  const devHost = (url: string) => {
    const base = page.url();
    return base.startsWith('http') && new URL(url).origin === new URL(base).origin;
  };
  const noted = (problem: string) => noteIn(page, walk, problem);
  page.on('pageerror', (error) => noted(`An uncaught error in the page: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const { url } = message.location();
    noted(`A console error: ${message.text()}${url ? ` (from ${new URL(url).pathname})` : ''}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && devHost(response.url())) {
      noted(`${response.request().method()} ${new URL(response.url()).pathname} was answered ${response.status()}.`);
    }
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? 'no reason given';
    // An aborted request is one the page stopped by navigating on, so nothing failed.
    if (reason !== 'net::ERR_ABORTED' && devHost(request.url())) {
      noted(`${request.method()} ${new URL(request.url()).pathname} failed: ${reason}.`);
    }
  });
}

// Recorded as they fire, since a toast can go before the walk next looks on a busy machine (#1626).
async function recordWhatThePageShows(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const resolved: unknown[] = [];
    Object.defineProperty(window, '__boardsmithSmokeResolved', { value: resolved });
    window.addEventListener('boardsmith:action-resolved', (event) => resolved.push((event as CustomEvent).detail));
    const errors = new Set<string>();
    Object.defineProperty(window, '__boardsmithSmokeErrorToasts', { value: errors });
    const read = () => {
      for (const toast of document.querySelectorAll<HTMLElement>('.toast.error')) errors.add(toast.innerText);
    };
    const changes = new MutationObserver(read);
    const watch = () => {
      changes.observe(document, { childList: true, subtree: true, characterData: true, attributeFilter: ['class'] });
      read();
    };
    watch();
    // A frame starts on about:blank, and the game's page then takes its window without rerunning this script.
    window.addEventListener('readystatechange', watch, true);
  });
}

interface PageDid {
  readonly resolved: ResolvedAction[];
  readonly marked: string[];
  readonly selection: string | null | undefined;
}

async function drainThePage(frame: Frame, walk: SmokeWalk, memory: WalkMemory): Promise<ResolvedAction[]> {
  const page = frame.page();
  const did = await inPageTime(page, 'reading what the page did', () =>
    frame.evaluate((): PageDid => {
      const kept = (window as unknown as { __boardsmithSmokeResolved?: unknown[] }).__boardsmithSmokeResolved ?? [];
      const panel = document.querySelector('.action-panel-root');
      return {
        resolved: kept.splice(0, kept.length) as ResolvedAction[],
        marked: [...document.querySelectorAll('[data-testid="bs-board"] [data-bs-selected]')].map((thing) => thing.getAttribute('data-bs-selected') ?? ''),
        selection: panel === null ? undefined : panel.getAttribute('data-bs-selection'),
      };
    }),
  );
  const after = memory.lastPress.get(page) ?? `before the walk pressed anything, ${stepWhere(memory)}`;
  if (did.selection !== undefined) noteASelectionApart(page, walk, memory, did.marked, did.selection, after);
  recordResolved(did.resolved, walk, memory, attemptsIn(memory, page), browserNames.get(page));
  return did.resolved;
}

function noteASelectionApart(page: Page, walk: SmokeWalk, memory: WalkMemory, marked: readonly string[], selection: string | null, after: string): void {
  const seen = JSON.stringify([marked, selection]);
  if (memory.selections.get(page) === seen) return;
  memory.selections.set(page, seen);
  const problem = selectionsDiffer(marked, selection, after);
  if (problem !== undefined) noteIn(page, walk, problem);
}

function stepWhere(memory: WalkMemory): string {
  return stepAt(memory.step, memory.dealt);
}

async function noteErrorToasts(frame: Frame, walk: SmokeWalk, memory: WalkMemory): Promise<void> {
  const shown = () =>
    frame.evaluate(() => {
      const errors = (window as unknown as { __boardsmithSmokeErrorToasts: Set<string> }).__boardsmithSmokeErrorToasts;
      const texts = [...errors];
      errors.clear();
      return texts;
    });
  for (const text of await inPageTime(frame.page(), 'reading the error toasts', shown)) {
    if (![...memory.refusals].some((refusal) => text.includes(refusal))) noteIn(frame.page(), walk, `The game showed an error: ${text.trim()}`);
  }
}

function startClock(page: Page): void {
  const alive = new URL(DEV_HOST_ALIVE_PATH, test.info().project.use.baseURL).href;
  const clock = new PageClock(() =>
    Promise.allSettled([...page.frames().map((frame) => frame.evaluate(() => 0)), fetch(alive).then((answer) => answer.arrayBuffer())]),
  );
  clocks.set(page, clock);
  clock.start();
}

function inPageTime<T>(page: Page, what: string, call: () => Promise<T>): Promise<T> {
  return actWithinPageTime(page, PRESS_MS, what, call);
}

function pressWithin(page: Page): PressWithin {
  return (what, act, meanwhile) => actWithinPageTime(page, PRESS_MS, what, () => act(), meanwhile);
}

// The item gets a dispatched click, not the pointer: a frame taking focus mid-press closes the menu while Playwright reports success (#646).
function devHostMenu(page: Page, menu: { toggle: Locator; items: Locator; item: Locator; taken: Locator; late: string }): DevHostMenu {
  return {
    pressItem: () => menu.item.dispatchEvent('click', undefined, { timeout: 0 }),
    pressToggle: () => menu.toggle.click({ timeout: 0 }),
    isOpen: async () => (await inPageTime(page, 'looking for the menu', () => menu.items.count())) > 0,
    isTaken: async () => (await inPageTime(page, 'looking for the choice taken', () => menu.taken.count())) > 0,
    waitTaken: () => withinPageTime(page, TURN_WAIT_MS, 'waiting for the choice to be taken', (timeout) => menu.taken.waitFor({ timeout })).catch(saying(menu.late)),
  };
}

const saying =
  (message: string) =>
  (error: unknown): never => {
    throw error instanceof PageFrozen ? error : new Error(message);
  };

async function gameFrame(page: Page): Promise<Frame> {
  const found = () => page.frames().find((f) => GAME_FRAME_PATHS.some((path) => new URL(f.url(), 'http://x').pathname === path));
  const frame = await lookWithinPageTime(page, SHELL_WAIT_MS, found);
  if (frame) return frame;
  throw new Error(
    `The dev host never showed the game: no frame at ${GAME_FRAME_PATHS.join(' or ')} after ${SHELL_WAIT_MS / 1000}s. ` +
      'Run `boardsmith dev` and open it to see what it shows instead.',
  );
}

async function takeASeat(page: Page): Promise<void> {
  const lobbySeat = page.locator('button[aria-label^="Take seat"]').first();
  const frameShown = page.locator('iframe.dev-host__frame, iframe.world-dev__frame').first();
  await withinPageTime(page, SHELL_WAIT_MS, 'waiting for a seat or the game', (timeout) => Promise.race([lobbySeat.waitFor({ timeout }), frameShown.waitFor({ timeout })])).catch(
    saying(`The dev host showed neither a seat nor the game after ${SHELL_WAIT_MS / 1000}s. Run \`boardsmith dev\` and open it to see what it shows instead.`),
  );
  if (await inPageTime(page, 'looking for "Take seat"', () => lobbySeat.isVisible())) await actWithinPageTime(page, PRESS_MS, 'pressing "Take seat"', (timeout) => lobbySeat.click({ timeout }));
  const frame = await gameFrame(page);
  await withinPageTime(page, SHELL_WAIT_MS, "waiting for the game's board", (timeout) => frame.locator('[data-testid="bs-board"]').waitFor({ state: 'attached', timeout })).catch(
    saying(
      `The game frame never showed its board after ${SHELL_WAIT_MS / 1000}s, so the game did not render. ` +
        'The errors above say why; run `boardsmith dev` to see it.',
    ),
  );
}

async function followTheActiveSeat(page: Page): Promise<void> {
  const switcher = page.getByTestId('seat-switcher');
  if ((await inPageTime(page, 'looking for the seat switcher', () => switcher.count())) === 0) return;
  const follow = page.getByTestId('follow-active-seat');
  const menu = devHostMenu(page, {
    toggle: switcher,
    items: follow,
    item: follow,
    taken: page.locator('[data-testid="seat-switcher"][data-following="true"]'),
    late:
      `The dev host did not follow the active seat ${TURN_WAIT_MS / 1000}s after "Follow active seat" was pressed. ` +
      'Run `boardsmith dev` and press it to see why.',
  });
  await chooseFromMenu(menu, pressWithin(page), 'pressing "Follow active seat"');
}

const tableSetup = (page: Page) => page.getByTestId('table-setup-toggle').filter({ visible: true }).first();

async function canDeal(page: Page): Promise<boolean> {
  return (await inPageTime(page, 'looking for "Table setup"', () => tableSetup(page).count())) > 0;
}

interface TableDeal {
  readonly players: number;
  readonly options: readonly DealOptionState[];
  readonly named: Readonly<Record<string, unknown>> | undefined;
}

async function dealForm(page: Page): Promise<{ min: number; max: number; options: DealOptionField[] }> {
  await actWithinPageTime(page, PRESS_MS, 'opening "Table setup"', (timeout) => tableSetup(page).click({ timeout }));
  const range = await inPageTime(page, 'reading how many players the game seats', () =>
    page.getByTestId('deal-players').evaluate((input: HTMLInputElement) => ({ min: Number(input.min), max: Number(input.max) })),
  );
  const options = await inPageTime(page, 'reading the game options to deal with', () =>
    page.locator('[data-testid^="deal-option-"]').evaluateAll(readOptionFields),
  );
  await actWithinPageTime(page, PRESS_MS, 'closing "Table setup"', (timeout) => tableSetup(page).click({ timeout }));
  return { ...range, options };
}

function readOptionFields(fields: Element[]): DealOptionField[] {
  return fields.map((field) => {
    const id = (field as HTMLElement).dataset.testid!.slice('deal-option-'.length);
    if (field instanceof HTMLSelectElement) {
      return { id, kind: 'select', state: field.selectedIndex, choices: [...field.options].map((option) => option.dataset.value ?? '') };
    }
    const input = field as HTMLInputElement;
    return input.type === 'checkbox' ? { id, kind: 'checkbox', state: input.checked, choices: [] } : { id, kind: 'text', state: input.value, choices: [] };
  });
}

async function setOption(page: Page, option: DealOptionState): Promise<void> {
  const field = page.getByTestId(`deal-option-${option.id}`);
  await actWithinPageTime(page, PRESS_MS, `setting game option "${option.id}"`, async (timeout) => {
    if (option.kind === 'select') await field.selectOption({ index: option.state as number }, { timeout });
    else if (option.kind === 'checkbox') await field.setChecked(option.state as boolean, { timeout });
    else await field.fill(option.state as string, { timeout });
  });
}

async function dealFrom(page: Page, seed: string, table: TableDeal): Promise<void> {
  const options = table.named === undefined ? '' : ` with game options ${JSON.stringify(table.named)}`;
  console.log(`smoke: dealing a game from seed "${seed}" at ${table.players} players${options}`);
  await actWithinPageTime(page, PRESS_MS, 'opening "Table setup"', (timeout) => tableSetup(page).click({ timeout }));
  await actWithinPageTime(page, PRESS_MS, 'entering the seed to deal from', (timeout) => page.getByTestId('deal-seed').fill(seed, { timeout }));
  await actWithinPageTime(page, PRESS_MS, 'entering how many players to deal for', (timeout) =>
    page.getByTestId('deal-players').fill(String(table.players), { timeout }),
  );
  for (const option of table.options) await setOption(page, option);
  const invalid = await inPageTime(page, 'checking the deal can be pressed', () =>
    page.getByTestId('deal-form').evaluate((form: HTMLFormElement) => {
      const field = [...form.elements].find((element) => !(element as HTMLInputElement).checkValidity()) as HTMLInputElement | undefined;
      return field === undefined ? null : `its "${field.closest('label')?.textContent?.trim()}" field says "${field.validationMessage}"`;
    }),
  );
  // The page never sends a deal its form refuses, so pressing Deal would wait for a game that never comes.
  if (invalid !== null) throw new Error(`Table setup cannot deal a game from seed "${seed}"${options}: ${invalid}.`);
  await actWithinPageTime(page, PRESS_MS, 'pressing "Deal"', (timeout) => page.getByTestId('deal').click({ timeout }));
  await withinPageTime(page, TURN_WAIT_MS, 'waiting for the game to be dealt', (timeout) =>
    page.waitForFunction((dealt) => document.querySelector('[data-testid="game-seed"]')?.textContent === dealt, seed, { timeout }),
  ).catch(saying(`The dev host had not dealt a game from seed "${seed}" ${TURN_WAIT_MS / 1000}s after Deal was pressed.`));
  await actWithinPageTime(page, PRESS_MS, 'closing "Table setup"', (timeout) => tableSetup(page).click({ timeout }));
}

interface SeatPlay {
  readonly page: Page;
  readonly seat: number | null;
  offered: readonly string[];
  took: { readonly name: string; readonly step: number } | undefined;
  followed: number;
  readonly opened: Map<string, number>;
  wentBackAt: number | undefined;
  lastResort: boolean;
  inDialog: boolean;
  boardPress: string | undefined;
  dialogPress: string | undefined;
  closing: { readonly dialog: string; readonly closer: string } | undefined;
  resolvedOpen: string | undefined;
  layout: SmokeLayout | undefined;
}

function newPlay(page: Page, seat: number | null): SeatPlay {
  return { page, seat, offered: [], took: undefined, followed: 0, opened: new Map(), wentBackAt: undefined, lastResort: false, inDialog: false, boardPress: undefined, dialogPress: undefined, closing: undefined, resolvedOpen: undefined, layout: undefined };
}

async function seatTheWorld(
  page: Page,
  browser: Browser,
  seats: readonly number[] | undefined,
  walk: SmokeWalk,
  browsers: BrowserContext[],
): Promise<SeatPlay[]> {
  if (seats === undefined) return [newPlay(page, null)];
  const plays: SeatPlay[] = [];
  for (const [i, seat] of seats.entries()) {
    console.log(`smoke: seat ${seat} joins the world in a browser of its own`);
    let seated = page;
    if (i === 0 && seats.length > 1) browserNames.set(page, `In seat ${seat}'s browser: `);
    if (i > 0) {
      const opened = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: page.viewportSize() });
      browsers.push(opened);
      seated = await opened.newPage();
      browserNames.set(seated, `In seat ${seat}'s browser: `);
      await watchAPlayersPage(seated, walk);
      await seated.goto('/', { waitUntil: 'commit' });
      await takeASeat(seated);
    }
    await takeWorldSeat(seated, seat);
    plays.push(newPlay(seated, seat));
    walk.seats.push(seat);
  }
  return plays;
}

async function takeWorldSeat(page: Page, seat: number): Promise<void> {
  const switcher = page.getByTestId('world-seat-switcher');
  const holding = (held: number) => page.locator(`[data-testid="world-seat-switcher"][data-seat="${held}"]`);
  await withinPageTime(page, TURN_WAIT_MS, 'waiting for the seat switcher', (timeout) => page.locator('[data-testid="world-seat-switcher"][data-seat]').waitFor({ timeout })).catch(
    saying(`The dev host had not seated the page ${TURN_WAIT_MS / 1000}s after it opened. Run \`boardsmith dev\` and open it to see why.`),
  );
  if ((await inPageTime(page, 'looking for the seat held', () => holding(seat).count())) > 0) return;
  const offered = page.getByTestId('world-take-seat');
  const choice = page.locator(`[data-testid="world-take-seat"][data-seat="${seat}"]`);
  const menu = devHostMenu(page, {
    toggle: switcher,
    items: offered,
    item: choice,
    taken: holding(seat),
    late:
      `The dev host had not seated the page at seat ${seat} ${TURN_WAIT_MS / 1000}s after the walk chose it. ` +
      'Run `boardsmith dev` and choose it in the seat switcher to see why.',
  });
  await actWithinPageTime(page, PRESS_MS, 'opening the seat switcher', () => offered.first().waitFor({ timeout: 0 }), reopening(menu, pressWithin(page), 'choosing a seat'));
  if ((await inPageTime(page, 'looking for the seat chosen', () => choice.count())) === 0) {
    const seats = await inPageTime(page, 'counting the seats', () => offered.count());
    throw new Error(`\`seats\` in ${SMOKE_SPEC_PATH} names seat ${seat}, but this world has seats 1 to ${seats}. Name seats it has.`);
  }
  await chooseFromMenu(menu, pressWithin(page), `choosing seat ${seat}`);
}

// Read before this, the panel seems to offer nothing: a send greys every button, a world's offers arrive a frame later (#474), and the panel hides them while animations play.
async function settle(frame: Frame): Promise<void> {
  await withinPageTime(frame.page(), TURN_WAIT_MS, 'waiting for the panel to send the last action', (timeout) => frame.locator('[data-bs-submitting]').waitFor({ state: 'detached', timeout })).catch(
    saying(`The panel was still sending the last action after ${TURN_WAIT_MS / 1000}s.`),
  );
  await withinPageTime(frame.page(), TURN_WAIT_MS, 'waiting for the panel to load its actions', (timeout) =>
    frame.locator('[data-testid="bs-actions-pending"]').waitFor({ state: 'detached', timeout }),
  ).catch(saying(`The panel was still loading its actions after ${TURN_WAIT_MS / 1000}s.`));
  await withinPageTime(frame.page(), TURN_WAIT_MS, 'waiting for the animations to play', (timeout) =>
    frame.locator('[data-bs-animating]').waitFor({ state: 'detached', timeout }),
  ).catch(saying(`The board was still playing animations after ${TURN_WAIT_MS / 1000}s. An animation handler must end on its own, never wait for a press. Run \`boardsmith dev\` and take the last action to see which animation does not end.`));
  await framesPass(frame);
}

// Groups are keyed by path and menu, since two may share a label (#1639) and a thing's menu may repeat a top-level path (#1794).
interface Way {
  readonly press: string;
  readonly what: string;
}

interface Offers {
  readonly enabled: string[];
  readonly greyed: string[];
  readonly ways: Way[];
  readonly inGroup: boolean;
  readonly open: string | null;
  readonly settled: boolean;
}

async function readOffers(frame: Frame, walk: SmokeWalk): Promise<Offers> {
  const offers = await inPageTime(frame.page(), "reading the panel's offers", () => frame.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLElement>('[data-bs-action]')];
    const greyed = buttons.filter((b) => b.getAttribute('aria-disabled') === 'true');
    return {
      all: buttons.map((b) => b.dataset.bsAction ?? ''),
      enabled: buttons.filter((b) => !greyed.includes(b)).map((b) => b.dataset.bsAction ?? ''),
      greyed: greyed.map((b) => [b.dataset.bsAction ?? '', b.dataset.bsDisabledReason] as const),
      submitting: document.querySelector('[data-bs-submitting]') !== null,
      pending: document.querySelector('[data-testid="bs-actions-pending"]') !== null,
      animating: document.querySelector('[data-bs-animating]') !== null,
      groups: [...document.querySelectorAll<HTMLElement>('[data-bs-group-path]')].map((g) => g.dataset.bsGroupPath ?? ''),
      things: [...document.querySelectorAll<HTMLElement>('[data-bs-thing]')].map((t) => t.dataset.bsThing ?? ''),
      thingLevel: document.querySelector<HTMLElement>('[data-bs-thing-level]')?.dataset.bsThingLevel,
      inGroup: document.querySelector('[data-bs-menu-back]') !== null,
      open: document.querySelector<HTMLElement>('[data-bs-open-action]')?.dataset.bsOpenAction ?? null,
    };
  }));
  const open = offers.open === null ? [] : [offers.open];
  for (const name of [...offers.all, ...open]) walk.offered.add(name);
  for (const name of [...offers.enabled, ...open]) walk.enabled.add(name);
  if (!offers.submitting) recordGreyed(walk, offers.greyed);
  const ways = [
    ...offers.groups.map((path) => groupWay(path, offers.thingLevel)),
    ...offers.things.map((mark) => ({ press: attributeIs('data-bs-thing', mark), what: `thing "${mark}"` })),
  ];
  return { enabled: offers.enabled, greyed: offers.submitting ? [] : offers.greyed.map(([name]) => name), ways, inGroup: offers.inGroup, open: offers.open, settled: !offers.submitting && !offers.pending && !offers.animating };
}

// Quoted as a CSS string, since JSON's quoting reads a newline in a game's key as another string.
function attributeIs(name: string, value: string): string {
  const quoted = value.replace(/["\\]/g, '\\$&').replace(/[\n\r\f]/g, (end) => `\\${end.charCodeAt(0).toString(16)} `);
  return `[${name}="${quoted}"]`;
}

function groupWay(path: string, thing: string | undefined): Way {
  const group = attributeIs('data-bs-group-path', path);
  if (thing === undefined) return { press: `[data-bs-menu-level]:not(:has([data-bs-thing-level])) ${group}`, what: `group "${path}"` };
  return { press: `[data-bs-menu-level]:has(${attributeIs('data-bs-thing-level', thing)}) ${group}`, what: `group "${path}" of thing "${thing}"` };
}

const SETTLE_TRIES = 5;

// In a world any seat's command can push a new state at any moment, so unsettled offers are read again (#474).
async function settledOffers(frame: Frame, walk: SmokeWalk): Promise<Offers> {
  for (let tries = 1; ; tries++) {
    await settle(frame);
    const offers = await readOffers(frame, walk);
    if (offers.settled || tries >= SETTLE_TRIES) return offers;
  }
}

interface Control extends PageControl {
  readonly target: Locator;
  readonly frame: Frame;
  readonly selector: string;
  readonly within: Locator | undefined;
}

async function controlsOf(frame: Frame, selector: string, within?: Locator): Promise<Control[]> {
  const visible = visibleMatches(frame, selector, within);
  return (await inPageTime(frame.page(), 'looking for controls', () => visible.evaluateAll(pageControls))).map((control) => ({
    ...control,
    target: visible.nth(control.index),
    frame,
    selector,
    within,
  }));
}

// Found again and marked before the press, since the page may have moved another element into its place among the matches.
async function stillThere(control: Control): Promise<Control> {
  const { frame, selector, within } = control;
  const mark = String(++pressMarks);
  const last: { same?: PageControl } = {};
  const found = await lookWithinPageTime(frame.page(), PRESS_MS, async () => {
    const now = await inPageTime(frame.page(), 'looking for the control again', () =>
      visibleMatches(frame, selector, within).evaluateAll(pageControls, { key: control.key, index: control.index, mark }),
    );
    const same = now.find((c) => c.marked);
    last.same = same;
    return same !== undefined && (same.enabled || control.candidate) ? same : undefined;
  });
  if (found === undefined) throw new Error(last.same === undefined ? GONE : DISABLED);
  return { ...found, target: frame.locator(`[${PRESS_MARK}="${mark}"]`), frame, selector, within };
}

function visibleMatches(frame: Frame, selector: string, within?: Locator): Locator {
  return (within ?? frame).locator(selector).filter({ visible: true });
}

let pressMarks = 0;

async function unmark(frame: Frame): Promise<void> {
  await inPageTime(frame.page(), "taking the walk's marks off the page", () =>
    frame.locator(`[${PRESS_MARK}]`).evaluateAll((marked, name) => marked.forEach((element) => element.removeAttribute(name)), PRESS_MARK),
  );
  await inPageTime(frame.page(), "taking the walk's pointer watch off the page", () => frame.evaluate(pointerTookIt));
}

async function firstPressable(frame: Frame, selectors: readonly string[]): Promise<Control | undefined> {
  for (const selector of selectors) {
    const enabled = (await controlsOf(frame, selector)).find((control) => control.enabled);
    if (enabled) return enabled;
  }
  return undefined;
}

const COVERED = 'another element covers it, so a pointer cannot reach it';

const GONE = 'it went away before the press landed';

const DISABLED = `it was disabled when the walk went to press it, and still was ${PRESS_MS / 1000}s later`;

class UnderAToast extends Error {}

async function whyNotPressed(target: Locator, error: unknown): Promise<string> {
  if ((await inPageTime(target.page(), 'looking for the control', () => target.count())) === 0) return GONE;
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof UnderAToast || /intercepts pointer events/.test(message)) return COVERED;
  if (ranOut(error)) return `it did not become pressable within ${PRESS_MS / 1000}s`;
  return message.split('\n')[0].replace(/\.$/, '');
}

function toastOnTop(error: unknown): unknown {
  const toast = error instanceof Error && /class="[^"]*\btoast\b[^"]*"[^\n]*intercepts pointer events/.test(error.message);
  return toast ? new UnderAToast(COVERED) : error;
}

async function press(control: Control, what: string, walk: SmokeWalk, memory: WalkMemory, wentByItself?: () => void): Promise<boolean> {
  memory.lastPress.set(control.frame.page(), `after the walk pressed ${what} ${stepWhere(memory)}`);
  const replaced = `Pressing ${what} replaced the game's page, so the walk could not see what the press did.`;
  // A redraw mid-press takes the marked element away, so the walk finds the control again, for PRESS_MS in all.
  let current = control;
  const pressIt = async () => {
    const over = stopwatch(control.frame.page());
    for (;;) {
      const now = await stillThere(current);
      try {
        return await pressOnce(now);
      } catch (error) {
        current = await standingNow(current, now);
        if (error instanceof UnderAToast || control.frame.isDetached()) throw error;
        if (over(PRESS_MS)) throw toastOnTop(error);
        if (!ranOut(error) && (await inPageTime(now.target.page(), 'looking for the control', () => now.target.count())) > 0) throw error;
      }
    }
  };
  try {
    // A toast is waited out on its own time, since a game may show a second toast as the first leaves.
    for (let toasts = 0; ; toasts++) {
      try {
        await pressIt();
        return true;
      } catch (error) {
        if (!(error instanceof UnderAToast) || toasts >= TOASTS_WAITED) throw error;
        await waitOutTheToast(control.frame, walk, memory);
      }
    }
  } catch (error) {
    if (error instanceof PageFrozen) throw error;
    if (await handedBack(error, control.frame, wentByItself)) return false;
    noteIn(control.frame.page(), walk, control.frame.isDetached() ? replaced : `Pressing ${what} did not work: ${await whyNotPressed(control.target, error)}.`);
    return false;
  } finally {
    // Only a replaced page is survived here; any other failure, such as a page that stopped answering, ends the walk (#618, #666).
    await unmark(control.frame).catch((error: unknown) => {
      if (!control.frame.isDetached()) throw error;
      noteIn(control.frame.page(), walk, replaced);
    });
  }
}

async function standingNow(control: Control, pinned: Control): Promise<Control> {
  if (!pinned.candidate || pinned.frame.isDetached()) return control;
  const [stands] = await inPageTime(pinned.target.page(), 'reading what the candidate stands for now', () => pinned.target.evaluateAll(pageControls));
  return stands === undefined ? control : { ...control, key: stands.key };
}

async function handedBack(error: unknown, frame: Frame, wentByItself: (() => void) | undefined): Promise<boolean> {
  if (wentByItself === undefined || frame.isDetached() || !(error instanceof Error) || error.message !== GONE) return false;
  if (await inPageTime(frame.page(), 'reading whether the pointer took the control away', () => frame.evaluate(pointerTookIt))) return false;
  wentByItself();
  return true;
}

async function pressOnce(control: Control): Promise<void> {
  if (control.keyboardOnly) return actWithinPageTime(control.frame.page(), PRESS_MS, 'pressing Enter on it', (timeout) => control.target.press('Enter', { timeout }));
  const page = control.frame.page();
  // Playwright waits for an uncovered target before moving there, so leave the previous hover first.
  await inPageTime(page, 'leaving the previous hovered control', () => page.mouse.move(-1, -1));
  if (control.candidate) return aimAndClick(control);
  return control.onBoard ? clickWhereReachable(control) : clickInThePanel(control);
}

// A click that reached the control landed even if the busy page timed out, so pressing again would repeat the action (#562).
async function clickInThePanel(control: Control): Promise<void> {
  if (!(await landsOnlyOn(control, () => control.target.click({ timeout: LOOK_MS })))) throw new Error(COVERED);
}

const TOAST_WAIT_MS = 8_000;

const TOASTS_WAITED = 3;

async function waitOutTheToast(frame: Frame, walk: SmokeWalk, memory: WalkMemory): Promise<void> {
  await noteErrorToasts(frame, walk, memory);
  const over = stopwatch(frame.page());
  for (const shown of [frame, ...pagesAround(frame)]) {
    for (;;) {
      const gone = await shown.waitForFunction(() => document.querySelector('.toast') === null, undefined, { timeout: TRY_MS }).then(
        () => true,
        () => false,
      );
      if (gone) break;
      if (over(TOAST_WAIT_MS)) throw new UnderAToast(COVERED);
    }
  }
}

function pagesAround(frame: Frame): Frame[] {
  const around: Frame[] = [];
  for (let outer = frame.parentFrame(); outer !== null; outer = outer.parentFrame()) around.push(outer);
  return around;
}

function aimGrid(every: number): Array<readonly [number, number]> {
  const lines = Array.from({ length: 16 / every + 1 }, (_, i) => (2 + i * every) / 20);
  return lines.flatMap((y) => lines.map((x) => [x, y] as const));
}

const AIM_POINTS: ReadonlyArray<readonly [number, number]> = [[0.5, 0.5], ...aimGrid(4).filter(([x, y]) => x !== 0.5 || y !== 0.5)];

const FINE_AIM_POINTS = [...new Map([...AIM_POINTS, ...aimGrid(2), ...aimGrid(1)].map((point) => [point.join(), point])).values()];

type OnTop = 'it' | 'toast' | 'other';

const LOOK_MS = 1_000;

function onTopAt(control: Control, x: number, y: number): Promise<OnTop> {
  return inPageTime(control.frame.page(), 'looking at what is on top of the control', () => control.target.evaluate(
    (element, [fx, fy]): OnTop => {
      let hit: Element | null = null;
      for (const block of ['nearest', 'center', 'start', 'end'] as const) {
        element.scrollIntoView({ block, inline: 'nearest' });
        const box = element.getBoundingClientRect();
        hit = element.ownerDocument.elementFromPoint(box.left + box.width * fx, box.top + box.height * fy);
        if (hit !== null && (hit === element || element.contains(hit))) return 'it';
      }
      return hit?.closest('.toast') ? 'toast' : 'other';
    },
    [x, y] as const,
    { timeout: LOOK_MS },
  ));
}

async function placeOf(control: Control, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = await inPageTime(control.frame.page(), 'measuring the control', () => control.target.boundingBox({ timeout: LOOK_MS }));
  if (box === null) throw new Error(GONE);
  return { x: box.x + box.width * x, y: box.y + box.height * y };
}

async function pointAt(control: Control, x: number, y: number): Promise<{ x: number; y: number } | Exclude<OnTop, 'it'>> {
  const top = await onTopAt(control, x, y);
  if (top !== 'it') return top;
  const at = await placeOf(control, x, y);
  const page = control.frame.page();
  await inPageTime(page, 'watching the pointer', () => control.target.evaluate(watchThePointer, undefined, { timeout: LOOK_MS }));
  await inPageTime(page, 'pointing at the control', () => page.mouse.move(at.x, at.y));
  return at;
}

const STILL_PX = 2;

const SETTLE_LOOKS = 10;

async function framesPass(frame: Frame): Promise<void> {
  await inPageTime(frame.page(), 'waiting for the page to paint', () =>
    frame.evaluate(
      () =>
        new Promise((done) => {
          requestAnimationFrame(() => requestAnimationFrame(done));
          setTimeout(done, 1000);
        }),
    ),
  );
}

async function clickAt(control: Control, at: { x: number; y: number }, x: number, y: number): Promise<void | Exclude<OnTop, 'it'>> {
  const page = control.frame.page();
  let pointer = at;
  for (let looks = 1; looks <= 2 * SETTLE_LOOKS; looks++) {
    await framesPass(control.frame);
    if ((await inPageTime(page, 'looking for the control', () => control.target.count())) === 0) throw new Error(GONE);
    const top = await onTopAt(control, x, y);
    if (top !== 'it') return top;
    const now = await placeOf(control, x, y);
    const still = Math.abs(now.x - pointer.x) <= STILL_PX && Math.abs(now.y - pointer.y) <= STILL_PX;
    if ((still || looks >= SETTLE_LOOKS) && (await landsOnlyOn(control, () => page.mouse.click(now.x, now.y)))) return;
    await inPageTime(page, 'pointing at the control', () => page.mouse.move(now.x, now.y));
    pointer = now;
  }
  throw new Error('it kept moving out from under the pointer, so no click landed on it');
}

const OVER_THE_FRAME = "the click reached nothing in the game, so something over the game's frame (the page around it) took it";

async function landsOnlyOn(control: Control, click: () => Promise<void>): Promise<boolean> {
  const page = control.frame.page();
  const around = pagesAround(control.frame);
  await inPageTime(page, 'guarding the click', () => control.target.evaluate(guardClicks, undefined, { timeout: LOOK_MS }));
  for (const outer of around) await inPageTime(page, 'guarding the click', () => outer.evaluate(guardClicks, null));
  const reached: Reached[] = [];
  let failed: { error: unknown } | undefined;
  await inPageTime(page, 'clicking the control', click).catch((error: unknown) => {
    failed = { error };
  });
  // The outer page is read first: it survives a click that replaced the game's frame and must be unguarded whatever the frame shows.
  for (const outer of around) reached.push(await inPageTime(page, 'reading what the click reached', () => outer.evaluate(clickReached)));
  const arrived = failed !== undefined && (await inPageTime(page, 'reading whether the click arrived', () => control.frame.evaluate(clickArrived)));
  reached.push(await inPageTime(page, 'reading what the click reached', () => control.frame.evaluate(clickReached)));
  if (reached.includes('toast')) throw new UnderAToast(COVERED);
  const inTheGame = reached[reached.length - 1];
  if (failed !== undefined) {
    if (inTheGame === 'it' && arrived) return true;
    throw failed.error;
  }
  if (inTheGame === 'nothing') throw new Error(OVER_THE_FRAME);
  return inTheGame === 'it';
}

async function clickWhereReachable(control: Control): Promise<void> {
  const covers = new Set<Exclude<OnTop, 'it'>>();
  for (const [x, y] of AIM_POINTS) {
    const at = await pointAt(control, x, y);
    const cover = typeof at === 'string' ? at : await clickAt(control, at, x, y);
    if (cover === undefined) return;
    covers.add(cover);
  }
  unreachable(covers);
}

function unreachable(covers: ReadonlySet<Exclude<OnTop, 'it'>>): never {
  if (covers.has('toast')) throw new UnderAToast(COVERED);
  throw new Error(COVERED);
}

async function aimAndClick(control: Control): Promise<void> {
  const covers = new Set<Exclude<OnTop, 'it'>>();
  let reached = 0;
  let unreached = 0;
  let acceptedButCovered = false;
  for (const [x, y] of FINE_AIM_POINTS) {
    const at = await pointAt(control, x, y);
    if (typeof at === 'string') {
      covers.add(at);
      unreached++;
      continue;
    }
    const accepted = await withinPageTime(control.frame.page(), PRESS_MS, 'reading whether the control accepts the point aimed at', (timeout) =>
      control.target.evaluate((element) => element.getAttribute('aria-disabled') !== 'true' && element.hasAttribute('data-bs-candidate'), undefined, {
        timeout,
      }),
    );
    if (accepted) {
      const cover = await clickAt(control, at, x, y);
      if (cover === undefined) return;
      covers.add(cover);
      acceptedButCovered = true;
    } else reached++;
  }
  // Unreached points are named too, since the game may accept the choice there (#1671).
  const rest = unreached > 0 ? `, and something on top of it, or out of sight, kept the walk from the other ${unreached}` : '';
  if (reached > 0 && !acceptedButCovered && !covers.has('toast')) throw new Error(`at each of the ${reached} points the walk aimed at on it, it stands for a choice the game refuses${rest}`);
  unreachable(covers);
}

async function pressThePanels(frame: Frame, selector: string, what: string, walk: SmokeWalk, memory: WalkMemory, wentByItself?: () => void): Promise<Control | undefined> {
  const control = await lookWithinPageTime(frame.page(), PRESS_MS, async () => (await controlsOf(frame, selector))[0]);
  if (control !== undefined) return (await press(control, `the panel's ${what}`, walk, memory, wentByItself)) ? control : undefined;
  noteIn(frame.page(), walk, `The panel showed its ${what}, and it was still gone ${PRESS_MS / 1000}s later, when the walk went to press it.`);
  return undefined;
}

interface Answering {
  readonly frame: Frame;
  readonly walk: SmokeWalk;
  readonly memory: WalkMemory;
  readonly name: string;
  readonly step: number;
  readonly otherSeats: readonly number[];
  readonly picked: Set<string>;
  readonly refused: Set<string>;
  readonly reopened: boolean;
  stop?: { readonly wanting: string } | { readonly problem: string };
}

async function unpickedCandidate({ frame, picked }: Answering): Promise<Control | undefined> {
  for (const candidate of await controlsOf(frame, BOARD_CANDIDATES)) {
    if (picked.has(candidate.key) || !candidate.enabled) continue;
    picked.add(candidate.key);
    return candidate;
  }
  return undefined;
}

const nameOf = (control: Control) => (control.label === '' ? control.key : control.label);

async function pressAnswer(answer: Control, answering: Answering): Promise<string> {
  const { frame, walk, memory, name, step } = answering;
  narrate(step, `pressing "${nameOf(answer)}" for "${name}"`);
  await markOpenDialogs(frame);
  if (!(await press(answer, `"${nameOf(answer)}" while answering "${name}"`, walk, memory))) return nameOf(answer);
  await settle(frame);
  return (await followIntoAPopUp(answer, answering)) ?? nameOf(answer);
}

const BOARD_DIALOGS = '[data-testid="bs-board"] :is([role="dialog"], [role="alertdialog"], dialog[open])';

const OPEN_BEFORE = 'data-bs-smoke-open-before';

// Marked on the element, since two dialogs may share a name or have none.
async function markOpenDialogs(frame: Frame): Promise<void> {
  await inPageTime(frame.page(), 'marking the dialogs open before the press', () =>
    frame.locator(BOARD_DIALOGS).evaluateAll((dialogs, mark) => dialogs.forEach((dialog) => dialog.toggleAttribute(mark, dialog.checkVisibility())), OPEN_BEFORE),
  );
}

// A board may confirm a pick in a pop-up the press opened over the choice, so the walk finishes it there, as a player would (#2043).
async function followIntoAPopUp(opener: Control, answering: Answering): Promise<string | undefined> {
  const { frame, walk, memory, name, step } = answering;
  const popUp = frame.locator(`${BOARD_DIALOGS}:not([${OPEN_BEFORE}])`).filter({ visible: true }).first();
  const tried = new Set<string>();
  let last: string | undefined;
  for (;;) {
    const [shown] = await inPageTime(frame.page(), 'looking for a pop-up the press opened', () => popUp.evaluateAll(pageDialogs));
    if (shown === undefined) return last;
    const control = await untriedIn(popUp, tried, answering);
    if (control === undefined) return last;
    tried.add(control.key);
    last = nameOf(control);
    narrate(step, `pressing "${last}" in the pop-up "${shown.name}" for "${name}"`);
    if (!(await press(control, `"${last}" in the pop-up "${shown.name}" while answering "${name}"`, walk, memory))) return last;
    await settle(frame);
    if ((await readOffers(frame, walk)).open !== name) return last;
    if (await inPageTime(frame.page(), 'looking for the pop-up again', () => popUp.isVisible())) continue;
    // It closed with the action still open, so the walk opens it again to reach the rest of it.
    narrate(step, `pressing "${nameOf(opener)}" again for "${name}", to reach what is left in the pop-up it opens`);
    if (!(await press(opener, `"${nameOf(opener)}" again while answering "${name}"`, walk, memory))) return last;
    await settle(frame);
  }
}

// Its choices go before controls that may only close it, unless `inputs` choose the action's choices.
async function untriedIn(popUp: Locator, tried: ReadonlySet<string>, { frame, walk, name }: Answering): Promise<Control | undefined> {
  const untried = async (selector: string) => (await controlsOf(frame, selector, popUp)).find((found) => found.enabled && !tried.has(found.key));
  return (Object.hasOwn(walk.inputs, name) ? undefined : await untried('[data-bs-candidate]')) ?? untried(BOARD_CONTROLS);
}

interface ListPick {
  readonly choices: string;
  readonly addable: string;
  readonly chosen: string;
  readonly repeatable?: true;
}

const MULTI_SELECT: ListPick = {
  choices: '.action-config .multi-select-choice input[type="checkbox"]',
  addable: '.action-config .multi-select-choice input[type="checkbox"]:not(:checked)',
  chosen: '.action-config .multi-select-choice input:checked',
};

// Its Add buttons stay pressable for repeats until max, so only Done ends it (#1582).
const ORDERED_LIST: ListPick = {
  choices: '.action-config .ordered-list-add',
  addable: '.action-config .ordered-list-add',
  chosen: '.action-config .ordered-list-entry',
  repeatable: true,
};

async function answerListPick(answering: Answering, pick: ListPick): Promise<string | undefined> {
  const { frame, picked } = answering;
  const count = (selector: string) => inPageTime(frame.page(), 'counting the choices', () => frame.locator(selector).count());
  const inPanel = (await count(pick.choices)) > 0;
  const chosen = pick.repeatable || inPanel ? await count(pick.chosen) : picked.size;
  const done = await firstPressable(frame, ['.action-config .done-button']);
  const candidate = () => inPanel
    ? firstPressable(frame, [pick.addable])
    : pick.repeatable ? firstPressable(frame, [BOARD_CANDIDATES]) : unpickedCandidate(answering);
  const next =
    done !== undefined && chosen > 0
      ? done
      : (await candidate() ?? done);
  return next === undefined ? undefined : pressAnswer(next, answering);
}

async function answerOneChoice(answering: Answering): Promise<string | undefined> {
  const { frame } = answering;
  const skip = answering.reopened ? await firstPressable(frame, ['.action-config .skip-btn']) : undefined;
  if (skip !== undefined) return pressAnswer(skip, answering);
  await fillAField(answering);
  const given = await pressGivenChoice(answering);
  if (given !== NOT_GIVEN) return given;
  const shown = (selector: string) => inPageTime(frame.page(), 'looking for a list pick', () => frame.locator(selector).count());
  if ((await shown('.action-config .ordered-list-count')) > 0) return answerListPick(answering, ORDERED_LIST);
  if ((await shown('.action-config .multi-select-count')) > 0) return answerListPick(answering, MULTI_SELECT);

  const target =
    (await firstPressable(frame, ['.action-config [data-bs-confirm]', BOARD_CANDIDATES])) ??
    (await aimedElsewhere(answering)) ??
    (await firstPressable(frame, [
      '.action-config .board-handoff-btn',
      '.action-config .choice-btn',
      '.action-config .done-button',
      '.action-config .skip-btn',
    ]));
  return target === undefined ? undefined : pressAnswer(target, answering);
}

const NOT_GIVEN = Symbol('not given');

const CHOICE_LIST = '.action-config .choice-buttons[data-bs-pick]';

const GIVEN_CHOICES = `${CHOICE_LIST} .choice-btn:not(.skip-btn), .action-config .anchored-choice-btn`;

const PATH_SEPARATOR = ' / ';

async function pressGivenChoice(answering: Answering): Promise<string | undefined | typeof NOT_GIVEN> {
  const given = answering.stop === undefined ? await choiceGiven(answering) : undefined;
  if (given === undefined || given === NOT_GIVEN) return given;
  const offered = await choicesShown(answering.frame);
  if (offered.length === 0) return undefined;
  const path = given.value.split(PATH_SEPARATOR).map((level) => level.replace(/\s+/g, ' ').trim());
  const next = path.reverse().flatMap((level) => offered.filter((choice) => choice.shown === level))[0];
  if (next !== undefined) return pressAnswer(next.choice, answering);
  answering.stop = { problem: choiceNotOffered(answering.name, given.pick, given.value, offered.map((choice) => choice.shown)) };
  return undefined;
}

async function choiceGiven(answering: Answering): Promise<{ readonly pick: string; readonly value: string } | undefined | typeof NOT_GIVEN> {
  const { frame, walk, memory, name, otherSeats } = answering;
  if (!Object.hasOwn(walk.inputs, name)) return NOT_GIVEN;
  const page = frame.page();
  // Not held to being visible: with every choice anchored to the board, the list is empty and has no size.
  const list = frame.locator(CHOICE_LIST);
  if ((await inPageTime(page, 'looking for a pick of choices', () => list.count())) === 0) return NOT_GIVEN;
  const pick = (await withinPageTime(page, PRESS_MS, 'reading which pick the choices answer', (timeout) => list.first().getAttribute('data-bs-pick', { timeout }))) ?? '';
  walk.fieldsMet.get(name)?.set(pick, 'choice');
  const given = await inputFor(walk.inputs, name, pick, 'choice', inputView(frame, otherSeats, memory.seed), 0);
  if (given === undefined) return NOT_GIVEN;
  if ('value' in given) return { pick, value: given.value };
  answering.stop = 'wanting' in given ? { wanting: pick } : given;
  return undefined;
}

async function choicesShown(frame: Frame): Promise<Array<{ readonly choice: Control; readonly shown: string }>> {
  const shown = await inPageTime(frame.page(), 'reading the choices', () =>
    visibleMatches(frame, GIVEN_CHOICES).evaluateAll((buttons) =>
      buttons.map((button) => ((button as HTMLElement).dataset.bsChoiceGroup ?? (button as HTMLElement).innerText).replace(/\s+/g, ' ').trim()),
    ),
  );
  return (await controlsOf(frame, GIVEN_CHOICES)).filter((choice) => choice.enabled).map((choice) => ({ choice, shown: shown[choice.index] }));
}

const BOARD_CANDIDATES = '[data-testid="bs-board"] [data-bs-candidate]';

// Pointing at a candidate changes what it stands for, so each is pinned to its element before the pointer moves (#468).
async function aimedElsewhere(answering: Answering): Promise<Control | undefined> {
  const { frame, refused } = answering;
  try {
    for (const candidate of await controlsOf(frame, BOARD_CANDIDATES)) {
      if (candidate.enabled || candidate.keyboardOnly || refused.has(candidate.key)) continue;
      const pinned = await stillThere(candidate);
      const named = async (x: number, y: number) =>
        typeof (await pointAt(pinned, x, y)) === 'string'
          ? undefined
          : inPageTime(frame.page(), 'reading what the candidate stands for', () => pinned.target.getAttribute('data-bs-candidate', { timeout: LOOK_MS }));
      const names = new Set<string>();
      for (const [x, y] of AIM_POINTS) {
        const name = await named(x, y);
        if (typeof name === 'string') names.add(name);
        if (names.size > 1) return await asItStandsNow(pinned);
      }
      refused.add(candidate.key);
    }
    return undefined;
  } finally {
    await unmark(frame);
  }
}

async function asItStandsNow(control: Control): Promise<Control> {
  const [now] = await inPageTime(control.frame.page(), 'reading the control again', () => control.target.evaluateAll(pageControls));
  if (now === undefined) throw new Error(GONE);
  const { frame, selector, within } = control;
  return { ...control, label: now.label, key: now.key, enabled: now.enabled, target: visibleMatches(frame, selector, within).nth(control.index) };
}

function inputView(frame: Frame, otherSeats: readonly number[], seed: string | null): SmokeInputView {
  return {
    texts: async (selector) =>
      (await inPageTime(frame.page(), `reading the texts of ${selector}`, () => frame.locator(selector).filter({ visible: true }).allInnerTexts()))
        .map((text) => text.replace(/\s+/g, ' ').trim())
        .filter((text) => text !== ''),
    otherSeats,
    seed,
  };
}

async function fillAField(answering: Answering): Promise<void> {
  const { frame, walk, memory, name, step } = answering;
  const field = await firstPressable(frame, [
    '.action-config .text-input input',
    '.action-config .text-input textarea',
    '.action-config .number-input input[type="number"]',
  ]);
  if (field === undefined) return;
  const page = frame.page();
  const shown = await withinPageTime(page, PRESS_MS, 'reading the field', (timeout) => field.target.inputValue({ timeout }));
  const { pick, kind } = await fieldPick(field);
  walk.fieldsMet.get(name)?.set(pick, kind);
  const attempts = attemptsIn(memory, page);
  const typedHere = attempts.typed.get(name)?.some((t) => t.field === pick) === true;
  if (shown !== '' && (typedHere || !Object.hasOwn(walk.inputs[name] ?? {}, pick))) return;
  const typed = await valueToType(answering, field, pick, kind);
  if (typed === undefined) return;
  attempts.typed.set(name, [...(attempts.typed.get(name) ?? []).filter((t) => t.field !== typed.field), typed]);
  narrate(step, `entering "${typed.value}" for "${name}"${typed.from === 'inputs' ? ', from `inputs`' : ''}`);
  await withinPageTime(frame.page(), PRESS_MS, 'typing into the field', (timeout) => field.target.fill(typed.value, { timeout }));
}

async function fieldPick(field: Control): Promise<{ readonly pick: string; readonly kind: 'text' | 'number' }> {
  const page = field.frame.page();
  const pick = await withinPageTime(page, PRESS_MS, 'reading which pick the field answers', (timeout) =>
    field.target.evaluate((input) => input.closest('[data-bs-pick]')?.getAttribute('data-bs-pick') ?? '', undefined, { timeout }),
  );
  const type = await withinPageTime(page, PRESS_MS, "reading the field's type", (timeout) => field.target.getAttribute('type', { timeout }));
  return { pick, kind: type === 'number' ? 'number' : 'text' };
}

async function valueToType(answering: Answering, field: Control, pick: string, kind: 'text' | 'number'): Promise<TypedValue | undefined> {
  const { frame, walk, memory, name, otherSeats } = answering;
  const page = frame.page();
  const attempts = attemptsIn(memory, page);
  const given = await inputFor(walk.inputs, name, pick, kind, inputView(frame, otherSeats, memory.seed), attempts.refused.get(name) ?? 0);
  if (given !== undefined) {
    if ('value' in given) return typedFrom(given, attempts, name, pick, kind);
    answering.stop = 'wanting' in given ? { wanting: pick } : given;
    return undefined;
  }
  if (kind === 'text') return { field: pick, value: 'smoke test', from: 'walk', kind };
  const value = await withinPageTime(page, PRESS_MS, 'choosing a number the field accepts', (timeout) => field.target.evaluate(numberToEnter, attempts.refused.get(name) ?? 0, { timeout }));
  return { field: pick, value, from: 'walk', kind };
}

async function answerWhenOffered(answering: Answering): Promise<string | undefined> {
  const done = await lookWithinPageTime(answering.frame.page(), PRESS_MS, async () => {
    const pressed = await answerOneChoice(answering);
    return pressed !== undefined || answering.stop !== undefined ? { pressed } : undefined;
  });
  return done?.pressed;
}

async function openActionState(frame: Frame): Promise<string> {
  const texts = await inPageTime(frame.page(), 'reading the open action', () =>
    frame.locator('.action-config').evaluateAll((panels) => panels.map((panel) => (panel as HTMLElement).innerText)),
  );
  return texts.join('\n').replace(/\s+/g, ' ').trim();
}

// A failed action is not retried while anything else is offered, so the rest of the game keeps its steps (#467).
async function abandon(frame: Frame, walk: SmokeWalk, memory: WalkMemory, name: string, problem: string): Promise<void> {
  noteIn(frame.page(), walk, problem);
  memory.failed.add(name);
  const cancel = '.action-config .cancel-btn';
  if ((await inPageTime(frame.page(), 'looking for Cancel', () => frame.locator(cancel).count())) > 0) await pressThePanels(frame, cancel, 'Cancel', walk, memory);
}

// Put off, not failed: a later action may make the page show the value, and the action stays required (#470).
async function putOff(frame: Frame, walk: SmokeWalk, memory: WalkMemory, name: string, field: string, step: number): Promise<void> {
  narrate(step, `\`inputs\` gives no value for "${field}" of "${name}" yet; cancelling it until the game moves on`);
  recordPutOff(walk, memory.attempts.values(), name, field);
  memory.putOff.set(name, memory.moves);
  await pressThePanels(frame, '.action-config .cancel-btn', 'Cancel', walk, memory);
}

async function finishOpenAction(
  play: SeatPlay,
  frame: Frame,
  walk: SmokeWalk,
  memory: WalkMemory,
  name: string,
  step: number,
  otherSeats: readonly number[],
): Promise<void> {
  const reopened = play.resolvedOpen === name;
  const answering: Answering = { frame, walk, memory, name, step, otherSeats, picked: new Set(), refused: new Set(), reopened };
  const where = stepWhere(memory);
  const trail = startAnswering(name, where, await openActionState(frame));
  attemptsIn(memory, frame.page()).typed.delete(name);
  if (!walk.fieldsMet.has(name)) walk.fieldsMet.set(name, new Map());
  while ((await readOffers(frame, walk)).open === name) {
    const answer = await answerWhenOffered(answering);
    if (answering.stop !== undefined) {
      return 'wanting' in answering.stop
        ? putOff(frame, walk, memory, name, answering.stop.wanting, step)
        : abandon(frame, walk, memory, name, answering.stop.problem);
    }
    await settle(frame);
    if ((await drainThePage(frame, walk, memory)).length > 0) {
      play.resolvedOpen = name;
      return;
    }
    const problem = answered(trail, answer, await openActionState(frame), [...answering.picked]);
    if (problem !== undefined) return abandon(frame, walk, memory, name, problem);
  }
}

const BOARD_CONTROLS = ':is(button, [role="button"]):not([data-bs-candidate]):not([tabindex="-1"])';

// Keyed by the game element when there is one, since a label can change with the game ("deck, 30 cards").
async function boardControls(frame: Frame): Promise<Control[]> {
  return (await controlsOf(frame, `[data-testid="bs-board"] ${BOARD_CONTROLS}`)).filter((control) => control.enabled);
}

async function pressABoardControl(
  control: Control,
  what: string,
  walk: SmokeWalk,
  memory: WalkMemory,
  step: number,
  { said = `pressing ${what}`, wentByItself }: { said?: string; wentByItself?: () => void } = {},
): Promise<boolean> {
  narrate(step, `${said}${control.keyboardOnly ? ' from the keyboard' : ''}`);
  const landed = await press(control, what, walk, memory, wentByItself);
  if (landed) memory.controls++;
  return landed;
}

const WENT_AWAY_TIMES = 3;

function goneByItself(frame: Frame, walk: SmokeWalk, memory: WalkMemory, step: number, key: string, name: string, pressAgain: () => void): () => void {
  return () => {
    const times = (memory.wentAway.get(key) ?? 0) + 1;
    memory.wentAway.set(key, times);
    if (times >= WENT_AWAY_TIMES) {
      noteIn(frame.page(), walk, `Pressing ${name} did not work: it went away by itself each of the ${WENT_AWAY_TIMES} times the walk went to press it.`);
      return;
    }
    pressAgain();
    narrate(step, `${name} went away by itself before the press landed, so the walk presses it when it shows again`);
  };
}

async function pressAnUntriedControl(
  play: SeatPlay,
  frame: Frame,
  offers: Offers,
  walk: SmokeWalk,
  memory: WalkMemory,
  step: number,
  leadsControls: ReadonlySet<string>,
): Promise<{ readonly started: string | undefined } | undefined> {
  const tried = (key: string) => `${play.layout === 'phone' ? 'phone:' : ''}${play.layout !== undefined && offers.open !== null ? 'open:' : ''}${key}`;
  const control = (await boardControls(frame)).find((found) => !memory.pressed.has(tried(found.key)) && !leadsControls.has(found.key));
  if (control === undefined) return undefined;
  memory.pressed.add(tried(control.key));
  play.boardPress = control.key;
  const name = `the board's "${nameOf(control)}"`;
  const wentByItself = goneByItself(frame, walk, memory, step, control.key, name, () => memory.pressed.delete(tried(control.key)));
  const pressIt = () => pressABoardControl(control, name, walk, memory, step, { wentByItself });
  if (play.layout === undefined || offers.open !== null) {
    if (await pressIt()) memory.wentAway.delete(control.key);
    return { started: undefined };
  }
  const pressed = await pressUnderAClosedBar(frame, walk, memory, play.layout, pressIt);
  if (pressed !== false) memory.wentAway.delete(control.key);
  return { started: pressed === false ? undefined : pressed };
}

async function pressUnderAClosedBar(frame: Frame, walk: SmokeWalk, memory: WalkMemory, layout: SmokeLayout, pressIt: () => Promise<boolean>): Promise<string | undefined | false> {
  await drainThePage(frame, walk, memory);
  await setTheBar(frame, 'collapse');
  const landed = await pressIt();
  await setTheBar(frame, 'open');
  if (!landed) return false;
  await settle(frame);
  const [first] = await drainThePage(frame, walk, memory);
  const started =
    first?.action ?? (await inPageTime(frame.page(), 'reading the open action', () => frame.evaluate(() => document.querySelector<HTMLElement>('[data-bs-open-action]')?.dataset.bsOpenAction)));
  if (started !== undefined) walk.closedBar[layout].board.add(started);
  return started;
}

// An action not taken yet is left to the panel, which may offer it only for a moment (#1659).
async function giveTheBoardAFirstPress(
  play: SeatPlay,
  plays: readonly SeatPlay[],
  frame: Frame,
  offers: Offers,
  walk: SmokeWalk,
  memory: WalkMemory,
  step: number,
): Promise<boolean> {
  if (play.layout === undefined || offers.open !== null) return false;
  const starts = walk.closedBar[play.layout];
  const due = offers.enabled.find((name) => walk.taken.has(name) && !starts.board.has(name) && !starts.tried.has(name));
  if (due === undefined) return false;
  const leads = await leftToTheLead(play, plays);
  let pressed = false;
  for (;;) {
    const tried = await pressAnUntriedControl(play, frame, offers, walk, memory, step, leads);
    if (tried === undefined) {
      starts.tried.add(due);
      return pressed;
    }
    pressed = true;
    if (tried.started !== undefined) return true;
  }
}

const REOPENS = 2;

// A dialog whose first control closes it shows the rest only to a player who opens it again (#461).
async function reopenADialog(play: SeatPlay, frame: Frame, walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean> {
  for (const [key, opener] of memory.dialogControls) {
    const tries = memory.reopened.get(key) ?? 0;
    if (memory.pressed.has(`dialog:${key}`) || opener === undefined || tries >= REOPENS) continue;
    const control = (await boardControls(frame)).find((c) => c.key === opener);
    if (control === undefined) continue;
    memory.reopened.set(key, tries + 1);
    play.boardPress = control.key;
    await pressABoardControl(control, `the board's "${nameOf(control)}" again, to reach what is left in the dialog it opens`, walk, memory, step);
    return true;
  }
  return false;
}

async function openDialog(frame: Frame): Promise<{ name: string; target: Locator } | undefined> {
  const dialogs = frame.locator(MODAL_DIALOGS).filter({ visible: true });
  const top = (await inPageTime(frame.page(), 'looking for an open dialog', () => dialogs.evaluateAll(pageDialogs))).at(-1);
  return top === undefined ? undefined : { name: top.name, target: dialogs.nth(top.index) };
}

interface LastStep {
  readonly opener: string | undefined;
  readonly didNotClose: string | undefined;
}

async function answerTheDialog(
  play: SeatPlay,
  frame: Frame,
  dialog: { name: string; target: Locator },
  last: LastStep,
  walk: SmokeWalk,
  memory: WalkMemory,
  step: number,
): Promise<boolean> {
  const opening = !play.inDialog;
  play.inDialog = true;
  const controls = (await controlsOf(frame, BOARD_CONTROLS, dialog.target)).filter((c) => c.enabled);
  for (const control of controls) {
    if (!memory.dialogControls.has(control.key)) memory.dialogControls.set(control.key, opening ? last.opener : undefined);
  }
  const untried = controls.find((control) => !memory.pressed.has(`dialog:${control.key}`));
  if (untried !== undefined) {
    memory.pressed.add(`dialog:${untried.key}`);
    play.dialogPress = untried.key;
    await pressABoardControl(untried, `"${nameOf(untried)}" in the dialog "${dialog.name}"`, walk, memory, step);
    return true;
  }
  return closeTheDialog(play, dialog, controls, last, walk, memory, step);
}

async function closeTheDialog(
  play: SeatPlay,
  dialog: { name: string; target: Locator },
  controls: readonly Control[],
  last: LastStep,
  walk: SmokeWalk,
  memory: WalkMemory,
  step: number,
): Promise<boolean> {
  const closer = last.didNotClose === undefined ? controls.find((control) => memory.closers.has(control.key)) : undefined;
  if (closer !== undefined) {
    play.dialogPress = closer.key;
    const said = `closing the dialog "${dialog.name}" with "${nameOf(closer)}"`;
    if (await pressABoardControl(closer, `"${nameOf(closer)}" to close the dialog "${dialog.name}"`, walk, memory, step, { said })) {
      play.closing = { dialog: dialog.name, closer: nameOf(closer) };
    }
    return true;
  }
  if (last.didNotClose !== undefined) {
    noteIn(
      dialog.target.page(),
      walk,
      `The dialog "${dialog.name}" stayed open after the walk pressed "${last.didNotClose}" in it to close it, as that had closed ` +
        'a dialog before, so a player who presses it stays in the dialog.',
    );
  }
  play.dialogPress = undefined;
  narrate(step, `closing the dialog "${dialog.name}" with Escape`);
  await actWithinPageTime(dialog.target.page(), PRESS_MS, 'pressing Escape', (timeout) => dialog.target.press('Escape', { timeout })).catch((error: unknown) => {
    if (error instanceof PageFrozen) throw error;
  });
  const closed = await withinPageTime(dialog.target.page(), PRESS_MS, 'waiting for the dialog to close', (timeout) => dialog.target.waitFor({ state: 'hidden', timeout })).then(
    () => true,
    (error: unknown) => {
      if (error instanceof PageFrozen) throw error;
      return false;
    },
  );
  if (closed) return true;
  noteIn(
    dialog.target.page(),
    walk,
    `The dialog "${dialog.name}" stayed open after the walk pressed everything in it and then Escape, so a player in it ` +
      'has no way back to the game.',
  );
  return false;
}

type NextPress = { press: string; what: string } | { take: string } | undefined;

function endsTheGame(name: string, memory: WalkMemory): boolean {
  const ended = memory.endings.get(name) ?? 0;
  return ended > 0 && ended >= (memory.resolved.get(name) ?? 0);
}

// Declared unreachable actions count too, so a declaration never changes the walk (#1593).
function stillToTake(walk: SmokeWalk, memory: WalkMemory): string[] {
  return walk.listed.filter((name) => !walk.taken.has(name) && !memory.failed.has(name));
}

function untaken(name: string, walk: SmokeWalk, memory: WalkMemory): boolean {
  return !walk.taken.has(name) && !memory.failed.has(name) && !memory.putOff.has(name);
}

async function actionLeftFor(play: SeatPlay, plays: readonly SeatPlay[], offers: Offers, walk: SmokeWalk, memory: WalkMemory): Promise<boolean> {
  if (offers.open !== null) return untaken(offers.open, walk, memory);
  const [lead] = plays;
  if (play === lead) return freshAction(offers.enabled, walk, memory) !== undefined;
  await readTheLead(lead, walk);
  return freshAction(offers.enabled.filter((name) => !lead.offered.includes(name)), walk, memory) !== undefined;
}

function freshAction(names: readonly string[], walk: SmokeWalk, memory: WalkMemory): string | undefined {
  return names.find((name) => untaken(name, walk, memory) && !memory.wentAway.has(actionButton(name)));
}

const actionButton = (name: string): string => attributeIs('data-bs-action', name);

function puttingOff(name: string, memory: WalkMemory): boolean {
  return memory.putOff.get(name) === memory.moves;
}

async function readyNow(offered: readonly string[], view: SmokeInputView, walk: SmokeWalk, memory: WalkMemory): Promise<Set<string>> {
  const ready = new Set<string>();
  for (const name of offered) {
    if (memory.failed.has(name) || walk.taken.has(name)) continue;
    if (await readyToTake(walk, name, view)) ready.add(name);
  }
  return ready;
}

function openWay(play: SeatPlay, way: Way, moves: number): NextPress {
  play.opened.delete(way.press);
  play.opened.set(way.press, moves);
  return way;
}

const oldestFirst = (offers: Offers, play: SeatPlay): Way[] => [...play.opened.keys()].flatMap((key) => offers.ways.filter((way) => way.press === key));

function wayIn(offers: Offers, play: SeatPlay, moves: number): Way | undefined {
  const fresh = offers.ways.find((way) => !play.opened.has(way.press));
  if (fresh !== undefined || play.wentBackAt === moves) return fresh;
  return oldestFirst(offers, play).find((way) => play.opened.get(way.press)! < moves);
}

function lastResort(offers: Offers, play: SeatPlay, moves: number): NextPress {
  const [oldest] = oldestFirst(offers, play);
  if (oldest === undefined) return offers.inGroup ? { press: '[data-bs-menu-back]', what: 'way back' } : undefined;
  play.lastResort = true;
  return openWay(play, oldest, moves);
}

function nextPress(offers: Offers, walk: SmokeWalk, memory: WalkMemory, ready: ReadonlySet<string>, play: SeatPlay): NextPress {
  const now = offers.enabled.find((name) => ready.has(name));
  if (now !== undefined) return { take: now };
  const fresh = freshAction(offers.enabled, walk, memory);
  if (fresh !== undefined) return { take: fresh };
  const way = wayIn(offers, play, memory.moves);
  if (way !== undefined) return openWay(play, way, memory.moves);
  if (offers.inGroup && !play.lastResort) {
    play.wentBackAt = memory.moves;
    return { press: '[data-bs-menu-back]', what: 'way back' };
  }
  const byTimes = (a: string, b: string) => (memory.times.get(a) ?? 0) - (memory.times.get(b) ?? 0);
  const goesOn = offers.enabled.filter((name) => !endsTheGame(name, memory) && !memory.failed.has(name) && !puttingOff(name, memory));
  const least = [...(goesOn.length > 0 ? goesOn : offers.enabled)].sort(byTimes)[0];
  return least === undefined ? lastResort(offers, play, memory.moves) : { take: least };
}

const GAME_OVER = '[data-bs-game-over]';

async function waitForATurn(frames: readonly Frame[]): Promise<boolean> {
  const offered = (frame: Frame, timeout: number) =>
    frame.locator(`[data-bs-action]:not([aria-disabled="true"]), [data-bs-thing], [data-bs-open-action], ${GAME_OVER}`).first().waitFor({ timeout });
  // Counted on the first browser's clock: a world's browsers share the machine that starves them.
  return anyWithinPageTime(frames[0].page(), TURN_WAIT_MS, 'waiting for a turn', frames.map((frame) => (timeout: number) => offered(frame, timeout)));
}

interface WalkMemory extends ResolvedMemory {
  readonly pressed: Set<string>;
  controls: number;
  readonly times: Map<string, number>;
  readonly endings: Map<string, number>;
  games: number;
  readonly seed: string | null;
  readonly table: TableDeal | null;
  dealt: string | null;
  turn: number;
  readonly dialogControls: Map<string, string | undefined>;
  readonly closers: Set<string>;
  readonly reopened: Map<string, number>;
  readonly wentAway: Map<string, number>;
  readonly putOff: Map<string, number>;
  readonly attempts: Map<Page, SeatAttempts>;
  step: number;
  readonly lastPress: Map<Page, string>;
  readonly selections: Map<Page, string>;
}

function attemptsIn(memory: WalkMemory, page: Page): SeatAttempts {
  const kept = memory.attempts.get(page);
  if (kept !== undefined) return kept;
  const attempts: SeatAttempts = { refused: new Map(), refusedLists: new Map(), typed: new Map() };
  memory.attempts.set(page, attempts);
  return attempts;
}

function newMemory(seed: string | null, table: TableDeal | null): WalkMemory {
  return {
    seed,
    table,
    dealt: seed,
    pressed: new Set(),
    controls: 0,
    times: new Map(),
    resolved: new Map(),
    endings: new Map(),
    failed: new Set(),
    lastResolved: undefined,
    games: 1,
    turn: 0,
    dialogControls: new Map(),
    closers: new Set(),
    reopened: new Map(),
    wentAway: new Map(),
    refusals: new Set(),
    moves: 0,
    putOff: new Map(),
    attempts: new Map(),
    step: 0,
    lastPress: new Map(),
    selections: new Map(),
  };
}

const IDLE = 'idle';

async function pressWhatThePanelOffers(
  play: SeatPlay,
  frame: Frame,
  walk: SmokeWalk,
  memory: WalkMemory,
  offers: Offers,
  step: number,
  view: SmokeInputView,
): Promise<true | typeof IDLE> {
  const next = nextPress(offers, walk, memory, await readyNow(offers.enabled, view, walk, memory), play);
  if (next === undefined) return IDLE;
  if ('take' in next) {
    await takeAction(play, frame, next.take, walk, memory, step);
    return true;
  }
  narrate(step, `opening the panel's ${next.what}`);
  await pressThePanels(frame, next.press, next.what, walk, memory);
  return true;
}

async function takeAction(
  play: SeatPlay,
  frame: Frame,
  name: string,
  walk: SmokeWalk,
  memory: WalkMemory,
  step: number,
  said = `taking "${name}"`,
): Promise<void> {
  memory.times.set(name, (memory.times.get(name) ?? 0) + 1);
  play.took = { name, step };
  play.lastResort = false;
  play.resolvedOpen = undefined;
  narrate(step, said);
  const selector = actionButton(name);
  const wentByItself = goneByItself(frame, walk, memory, step, selector, `the panel's "${name}"`, () => {});
  const pressed = await pressThePanels(frame, selector, `"${name}"`, walk, memory, wentByItself);
  if (pressed === undefined) return;
  memory.wentAway.delete(selector);
  if (play.layout !== undefined) walk.closedBar[play.layout].panel.add(name);
  if (pressed.answers === undefined) return;
  if (!walk.fieldsMet.has(name)) walk.fieldsMet.set(name, new Map());
  walk.fieldsMet.get(name)?.set(pressed.answers.pick, pressed.answers.kind);
}

async function companionStep(
  play: SeatPlay,
  lead: SeatPlay,
  frame: Frame,
  offers: Offers,
  walk: SmokeWalk,
  memory: WalkMemory,
  step: number,
): Promise<true | Offers> {
  const mine = offers.enabled.filter((name) => !lead.offered.includes(name));
  const ownBusiness = freshAction(mine, walk, memory) !== undefined || offers.inGroup || offers.ways.some((way) => !play.opened.has(way.press));
  const { took } = lead;
  if (!ownBusiness && took !== undefined && took.step !== play.followed && offers.enabled.includes(took.name)) {
    play.followed = took.step;
    await takeAction(play, frame, took.name, walk, memory, step, `taking "${took.name}", as seat ${lead.seat} did`);
    return true;
  }
  return { ...offers, enabled: mine };
}

async function waitOutAQuietWorld(plays: readonly SeatPlay[], walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean> {
  acting.now = acting.said;
  narrate(step, 'nothing is offered; waiting for a turn');
  if (await waitForATurn(await Promise.all(plays.map((play) => gameFrame(play.page))))) return true;
  narrate(step, `nothing was offered for ${TURN_WAIT_MS / 1000}s; the walk stops`);
  walk.stalls.push({ step, seed: memory.dealt, seconds: TURN_WAIT_MS / 1000 });
  return false;
}

async function afterTheGame(page: Page, walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean> {
  if (memory.lastResolved !== undefined) memory.endings.set(memory.lastResolved, (memory.endings.get(memory.lastResolved) ?? 0) + 1);
  memory.lastResolved = undefined;
  const left = stillToTake(walk, memory);
  if (left.length === 0) {
    narrate(step, 'the game is over');
    return false;
  }
  if (memory.seed === null || memory.table === null) {
    narrate(step, 'the game is over, and a world has no new game');
    return false;
  }
  narrate(step, `the game is over with ${left.map((name) => `"${name}"`).join(', ')} still to take; dealing a new game`);
  memory.games++;
  memory.dealt = `${memory.seed}/${memory.games}`;
  await dealFrom(page, memory.dealt, memory.table);
  return true;
}

async function answerAnOpenDialog(play: SeatPlay, frame: Frame, walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean | undefined> {
  const { boardPress, dialogPress, closing } = play;
  play.boardPress = undefined;
  play.dialogPress = undefined;
  play.closing = undefined;
  const dialog = await openDialog(frame);
  if (dialog !== undefined) {
    const didNotClose = closing?.dialog === dialog.name ? closing.closer : undefined;
    return answerTheDialog(play, frame, dialog, { opener: boardPress, didNotClose }, walk, memory, step);
  }
  if (play.inDialog && dialogPress !== undefined) memory.closers.add(dialogPress);
  play.inDialog = false;
  return undefined;
}

// Game over is checked first (#462), and an action still to take comes before skip and board, since a game may offer it only briefly (#1659).
async function stepIn(play: SeatPlay, plays: readonly SeatPlay[], walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean | typeof IDLE> {
  const frame = await gameFrame(play.page);
  const read = plays.flatMap((other) => other.page.frames());
  try {
    return await stepInFrame(play, plays, frame, walk, memory, step);
  } catch (error) {
    const replaced = read.some((f) => f.isDetached()) && plays.every((other) => !other.page.isClosed());
    if (error instanceof PageFrozen || !replaced) throw error;
    narrate(step, "the game's frame was put up again while the walk read it, so the walk goes on in the new one");
    return true;
  }
}

// The dev host may replace a seat's frame at any moment, as when its socket drops on a loaded machine (#1656).
async function stepInFrame(play: SeatPlay, plays: readonly SeatPlay[], frame: Frame, walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean | typeof IDLE> {
  await settle(frame);
  await checkOnPhones(frame, walk, memory);
  acting.now = play.seat;
  await drainThePage(frame, walk, memory);
  await noteErrorToasts(frame, walk, memory);
  if (await inPageTime(play.page, 'looking for the end of the game', () => frame.locator(GAME_OVER).isVisible())) return afterTheGame(play.page, walk, memory, step);
  const inDialog = await answerAnOpenDialog(play, frame, walk, memory, step);
  if (inDialog !== undefined) return inDialog;
  play.layout = (await onACustomBoard(frame)) ? closedBarLayout(walk, await openOffers(frame, walk), play.layout) : undefined;
  if (play.layout !== 'phone') return playTheStep(play, plays, frame, walk, memory, step);
  return asAPhone(frame, async () => {
    await resize(frame, PHONE_VIEWPORTS[0]);
    return playTheStep(play, plays, frame, walk, memory, step);
  });
}

async function openOffers(frame: Frame, walk: SmokeWalk): Promise<string[]> {
  await setTheBar(frame, 'open');
  return (await settledOffers(frame, walk)).enabled;
}

async function playTheStep(play: SeatPlay, plays: readonly SeatPlay[], frame: Frame, walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean | typeof IDLE> {
  await setTheBar(frame, 'open');
  const offers = await settledOffers(frame, walk);
  if (offers.open === null) play.offered = offers.enabled;
  if (await giveTheBoardAFirstPress(play, plays, frame, offers, walk, memory, step)) return true;
  if (await actionLeftFor(play, plays, offers, walk, memory)) return answerOrTake(play, plays, frame, offers, walk, memory, step);
  if (offers.open === null && (await skipAWait(play.page, offers, walk, memory, step))) return true;
  if (await reopenADialog(play, frame, walk, memory, step)) return true;
  if ((await pressAnUntriedControl(play, frame, offers, walk, memory, step, await leftToTheLead(play, plays))) !== undefined) return true;
  return answerOrTake(play, plays, frame, offers, walk, memory, step);
}

const touchSessions = new WeakMap<Page, Promise<CDPSession>>();

async function setTouch(page: Page, enabled: boolean): Promise<void> {
  let session = touchSessions.get(page);
  if (session === undefined) {
    session = page.context().newCDPSession(page);
    touchSessions.set(page, session);
  }
  await (await session).send('Emulation.setTouchEmulationEnabled', { enabled, maxTouchPoints: enabled ? 5 : undefined });
}

async function checkOnPhones(frame: Frame, walk: SmokeWalk, memory: WalkMemory): Promise<void> {
  const page = frame.page();
  await asAPhone(frame, async () => {
    for (const phone of PHONE_VIEWPORTS) {
      await resize(frame, { width: phone.width, height: phone.height });
      for (const scroll of await inPageTime(page, 'reading what scrolls sideways', () => frame.evaluate(sidewaysScrolls))) {
        const key = sidewaysKey(phone, scroll);
        if (walk.sideways.has(key)) continue;
        walk.sideways.add(key);
        noteIn(page, walk, sidewaysProblem(phone, scroll, stepWhere(memory)));
      }
    }
  });
}

async function asAPhone<T>(frame: Frame, run: () => Promise<T>): Promise<T> {
  const page = frame.page();
  const before = page.viewportSize();
  if (before === null) throw new Error('The smoke walk needs a fixed viewport to lay the game out on phones, and its page has none. Report this as a BoardSmith bug.');
  await inPageTime(page, 'moving the pointer off the game', () => page.mouse.move(0, 0));
  const hadTouch = await inPageTime(page, 'reading whether the page has touch', () => frame.evaluate(() => navigator.maxTouchPoints > 0));
  await inPageTime(page, 'switching on touch', () => setTouch(page, true));
  try {
    return await run();
  } finally {
    await inPageTime(page, 'putting touch back as it was', () => setTouch(page, hadTouch));
    if (frame.isDetached()) await inPageTime(page, 'putting the page\'s size back', () => page.setViewportSize(before));
    else await resize(frame, before);
  }
}

// Waits only for transitions the resize started, so the walk measures the settled layout; an already running one is the game's own.
async function resize(frame: Frame, size: { width: number; height: number }): Promise<void> {
  const page = frame.page();
  const from = await inPageTime(page, 'reading the page\'s time', () => frame.evaluate(() => document.timeline.currentTime));
  await inPageTime(page, `laying the game out at ${size.width}x${size.height}`, () => page.setViewportSize(size));
  await framesPass(frame);
  await inPageTime(page, 'waiting for the layout to stop moving', () => frame.evaluate(
    (since) =>
      Promise.all(
        document
          .getAnimations()
          .filter((moving) => moving instanceof CSSTransition && moving.playState === 'running' && (moving.startTime === null || Number(moving.startTime) >= Number(since)))
          .map((moving) => moving.finished.catch(() => undefined)),
      ),
    from,
  ));
  await framesPass(frame);
}

// The walk is far quicker than a player and would end the step before a greyed action returns, so it skips the wait (#1547).
async function skipAWait(page: Page, offers: Offers, walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean> {
  const left = stillToTake(walk, memory);
  const waiting = offers.greyed.find((name) => left.includes(name));
  if (waiting === undefined) return false;
  const skip = page.getByTestId('skip-wait').filter({ visible: true }).first();
  if ((await inPageTime(page, 'looking for "Skip wait"', () => skip.count())) === 0) return false;
  const at = await inPageTime(page, 'reading when "Skip wait" skips to', () => skip.getAttribute('data-reoffer-at'));
  if (at === null) return false;
  narrate(step, `skipping the step clock's wait, with "${waiting}" still to take and greyed`);
  await actWithinPageTime(page, PRESS_MS, 'pressing "Skip wait"', (timeout) => skip.click({ timeout }));
  await withinPageTime(page, TURN_WAIT_MS, 'waiting for the wait to be skipped', (timeout) =>
    page.locator(`[data-testid="skip-wait"][data-reoffer-at="${at}"]`).first().waitFor({ state: 'detached', timeout }),
  ).catch(saying(`The dev host had not skipped the wait ${TURN_WAIT_MS / 1000}s after "Skip wait" was pressed. Run \`boardsmith dev\` and press it to see why.`));
  return true;
}

// An OFF Action Panel holds its buttons out of the page, so it is turned ON before the panel is read (#1482, #2086).
// On a phone, Actions is in the menu, so the menu opens first; choosing Actions closes it again.
async function setTheBar(frame: Frame, to: 'open' | 'collapse'): Promise<void> {
  const pressTheControl = () =>
    inPageTime(frame.page(), to === 'open' ? 'turning the Action Panel on' : 'turning the Action Panel off', () =>
      frame.evaluate((opening) => {
        if (!opening) {
          const close = document.querySelector<HTMLElement>('[data-testid="bs-actionbar-close"]');
          close?.click();
          return close === null ? 'none' : 'pressed';
        }
        const actions = Array.from(document.querySelectorAll<HTMLElement>('[aria-controls="bs-actionbar"][aria-expanded="false"]')).find((el) => el.closest('[inert]') === null);
        if (actions !== undefined) {
          actions.click();
          return 'pressed';
        }
        const menu = document.querySelector<HTMLElement>('[data-testid="bs-menu-toggle"][aria-expanded="false"]');
        if (document.getElementById('bs-actionbar') !== null || menu === null) return 'none';
        menu.click();
        return 'menu';
      }, to === 'open'),
    );
  let pressed = await pressTheControl();
  if (pressed === 'menu') {
    await framesPass(frame);
    pressed = await pressTheControl();
  }
  if (pressed !== 'none') await framesPass(frame);
}

// The Action Panel starts OFF on a custom board, so the walk tries the board before the panel there (#2086).
function onACustomBoard(frame: Frame): Promise<boolean> {
  return inPageTime(frame.page(), 'reading whether the board is the automatic UI', () =>
    frame.evaluate(() => document.querySelector('.game-shell__game')?.hasAttribute('data-bs-custom-board') === true),
  );
}

async function readTheLead(lead: SeatPlay, walk: SmokeWalk): Promise<void> {
  const leading = await settledOffers(await gameFrame(lead.page), walk);
  if (leading.open === null && !leading.inGroup) lead.offered = leading.enabled;
}

async function leftToTheLead(play: SeatPlay, plays: readonly SeatPlay[]): Promise<Set<string>> {
  const [lead] = plays;
  return play === lead ? new Set() : new Set((await boardControls(await gameFrame(lead.page))).map((control) => control.key));
}

async function answerOrTake(
  play: SeatPlay,
  plays: readonly SeatPlay[],
  frame: Frame,
  offers: Offers,
  walk: SmokeWalk,
  memory: WalkMemory,
  step: number,
): Promise<boolean | typeof IDLE> {
  const [lead] = plays;
  const otherSeats = plays.flatMap((other) => (other === play || other.seat === null ? [] : [other.seat]));
  if (offers.open !== null) {
    narrate(step, `answering "${offers.open}"`);
    await finishOpenAction(play, frame, walk, memory, offers.open, step, otherSeats);
    return true;
  }
  const choices = play === lead ? offers : await companionStep(play, lead, frame, offers, walk, memory, step);
  if (choices === true) return true;
  return pressWhatThePanelOffers(play, frame, walk, memory, choices, step, inputView(frame, otherSeats, memory.seed));
}

async function walkOneStep(plays: readonly SeatPlay[], walk: SmokeWalk, memory: WalkMemory, step: number): Promise<boolean> {
  for (let tried = 0; tried < plays.length; tried++) {
    const at = (memory.turn + tried) % plays.length;
    const went = await stepIn(plays[at], plays, walk, memory, step);
    if (went !== IDLE) {
      memory.turn = (at + 1) % plays.length;
      return went;
    }
  }
  return waitOutAQuietWorld(plays, walk, memory, step);
}

async function walkTheGame(plays: readonly SeatPlay[], walk: SmokeWalk, memory: WalkMemory, steps: number): Promise<void> {
  let idle = 0;
  for (let step = 1; step <= steps && idle < IDLE_STEPS; step++) {
    memory.step = step;
    try {
      const seenBefore = walk.offered.size + memory.pressed.size;
      if (!(await walkOneStep(plays, walk, memory, step))) break;
      const nothingNew = walk.offered.size + memory.pressed.size === seenBefore;
      const allTaken =
        stillToTake(walk, memory).length === 0 && [...walk.offered].every((name) => walk.taken.has(name) || memory.failed.has(name));
      idle = nothingNew && allTaken ? idle + 1 : 0;
    } catch (error) {
      note(walk, walkStopped(error, PRESS_MS / 1000, { step, seed: memory.dealt }));
      return;
    }
  }
  for (const play of plays) {
    const frame = await gameFrame(play.page);
    await settle(frame);
    await drainThePage(frame, walk, memory);
    await noteErrorToasts(frame, walk, memory);
  }
  // Errors the last press raised reach the page's listeners a moment after it; let them land.
  await lastErrorsLand(plays.map((play) => play.page));
}

const acting: { now: number | null; said: number | null } = { now: null, said: null };

function narrate(step: number, what: string): void {
  if (acting.now !== acting.said) {
    acting.said = acting.now;
    console.log(`smoke step ${step}: acting as seat ${acting.now}`);
  }
  console.log(`smoke step ${step}: ${what}`);
}
