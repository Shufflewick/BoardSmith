import { addressedTo, awaited, canUndo, carryOf, choices, due, schemaJson, type Addressed, type BotAnswer, type BotRequest, type Carried, nextPick, offers, start, undo, view, viewOf, worldChoices, WorldBudget, worldNextPick, type FieldJson, type GameEnding, type GameRules, type Json, type PickOffer, type PresenceChange, type SchemaJson, type SeatChoices, type SetWake, type State, type TableState, type Timer, type UndoRow } from '../../stepped/index.js';
import type { Answer, RosterPlayer, ShownView } from '../../ui/host/format.js';
import { playStep, reachedBy, type RecordedPosition, type RecordedStep, type Recording } from '../../stepped/testing.js';
import { hosted, RulesFailed } from '../../stepped/hosted.js';
import { nextDue, pendingAfter } from '../../stepped/clock.js';
import { freezeJson, isEnded, seatRefusal } from '../../stepped/state.js';
import { checkGoesOn, Stuck, undeclared } from '../../stepped/moves.js';
import { chooseOptions, chooseSeatOptions, type GameOption, type SeatOption, type SeatPicks } from '../../stepped/options.js';
import { MAX_STATE_BYTES } from '../lib/bundle-limits.js';

// What one seat's page is shown: as the Pub's play page posts it to the frame.
export interface SeatFrame {
  readonly view: ShownView;
  readonly log: readonly string[];
  // The events the steps since the last showing emitted to this seat.
  readonly events: readonly Json[];
  readonly ending: GameEnding | null;
}

export interface DevTableShown {
  readonly seats: number;
  readonly moves: readonly RecordedStep[];
  // How many of the moves the table stands after: fewer than all while it has travelled back.
  readonly at: number;
  // Every seat's in a table game, and in a world only those it holds or somebody looks at, as a world may have hundreds of seats.
  readonly frames: Readonly<Record<number, SeatFrame>>;
  // What a watcher is shown, such as a page on a world's seat the world does not hold.
  readonly watcher: SeatFrame;
  // The seats the table holds, named as dev names them: every seat of a table game, and a world's from arrive until leave.
  readonly players: readonly RosterPlayer[];
  // What went wrong since the table was last shown, such as a wake the rules refused.
  readonly notice?: string;
  // Why the platform would refuse the world the table stands at as too big to show a seat, or null when it would not.
  readonly tooBig: string | null;
  // Whether this is a world, whose seats the page may give up.
  readonly isWorld: boolean;
  // The time limit the game is under, which dev runs out at its deadline, or the dev bar sooner.
  readonly timer: Timer | null;
  // When the next wake falls due, which the dev bar lets run now: null when none is pending or the table stands back in time.
  readonly nextWake: number | null;
  // The seats with a frame that the game awaits a move from, which a tab following whose turn it is goes to.
  readonly awaiting: readonly number[];
  readonly bots: readonly number[];
  readonly botLevel: string;
  // What the game was dealt from, which the dev bar shows and deals again from.
  readonly seed: string;
  readonly playerRange: { readonly min: number; readonly max: number };
  readonly options: readonly ({ readonly id: string; readonly value: Json } & GameOption)[];
  // Each seat option with every seat's value, by seat from 1.
  readonly seatOptions: readonly ({ readonly id: string; readonly values: Readonly<Record<number, Json>> } & SeatOption)[];
  // The scenarios the game declares, and the one the game was dealt from: null for the game's own setup.
  readonly scenarios: readonly string[];
  readonly scenario: string | null;
  // The whole data the table stands at, with the fields no seat's frame shows, for the dev bar's debug panel only.
  readonly data: Json;
  readonly hidden: readonly HiddenField[];
}

// A field some seat is not shown, by its path in the data (* for any piece's id or seat), and who sees it.
export interface HiddenField {
  readonly path: string;
  readonly see: 'nobody' | 'secret' | 'each' | 'owner';
}

// Where a field holds more fields: a per-seat field's copy, or a piece's fields, under * for a zone's piece ids.
function inner(field: FieldJson, path: string): { readonly of: FieldJson } | { readonly piece: number; readonly prefix: string } | null {
  if (field.kind === 'perSeat') return { of: field.of };
  if (field.kind === 'zone') return { piece: field.of, prefix: `${path}.*` };
  return field.kind === 'piece' ? { piece: field.piece, prefix: path } : null;
}

function hiddenFields({ fields, pieces }: SchemaJson): HiddenField[] {
  const found: HiddenField[] = [];
  const walk = (field: FieldJson, path: string, within: readonly number[]): void => {
    if (field.kind !== 'piece' && field.see !== 'everyone') found.push({ path, see: field.see });
    const held = inner(field, path);
    if (held === null) return;
    if ('of' in held) return walk(held.of, `${path}.*`, within);
    // A piece that holds its own kind repeats the fields already listed.
    if (within.includes(held.piece)) return;
    for (const [name, one] of Object.entries(pieces[held.piece]!)) walk(one, `${held.prefix}.${name}`, [...within, held.piece]);
  };
  for (const [name, field] of Object.entries(fields)) walk(field, name, []);
  return found;
}

// Reloaded rules may declare a field the edited start leaves out, which deals from the deal instead, and says so. Frozen again, as the copy a worker is sent is not.
function editedStart(game: GameRules<unknown>, edited: RecordedPosition | null, deal: Deal, refused: string[]): RecordedPosition | null {
  const missing = edited === null ? undefined : undeclared(game, edited.data);
  if (missing === undefined) return edited === null ? null : (freezeJson(edited, 'the edited start') as unknown as RecordedPosition);
  const dealt = deal.scenario === undefined ? 'its own setup' : `the scenario "${deal.scenario}"`;
  refused.push(`The edited start leaves out ${missing}, which the schema of ${game.name} declares now, so dev dealt from ${dealt} and dropped the moves made from the edit.`);
  return null;
}

// An edit of a game that has ended plays on when it leaves some seat a move, and stays over when it does not.
function goesOn(game: GameRules<unknown>, state: RecordedPosition): boolean {
  try {
    checkGoesOn(game, state);
    return true;
  } catch (error) {
    if (error instanceof Stuck) return false;
    throw error;
  }
}

// The highest whole-number id the data holds, as a key or a value, so ids issued after an edit pass every id the author wrote.
function highestId(data: Json): number {
  if (typeof data === 'string') return /^\d+$/.test(data) ? Number(data) : 0;
  if (data === null || typeof data !== 'object') return 0;
  const entries = Array.isArray(data) ? data.map((value) => ['', value] as const) : Object.entries(data);
  return Math.max(0, ...entries.map(([key, value]) => Math.max(highestId(key), highestId(value))));
}

// The deal with every option and seat option resolved, so the dev bar shows what the game was dealt; throws what the rules refuse.
function dealOf(game: GameRules<unknown>, deal: Deal): Deal {
  return { ...deal, options: chooseOptions(game.name, game.options, deal.options, deal.seats), seatOptions: chooseSeatOptions(game.name, game.seatOptions, deal.seatOptions ?? {}, deal.seats) };
}

// Whether the check passes; what it throws is told, as dev leaves the value out.
function droppedInto(refused: string[]): (check: () => void) => boolean {
  return (check) => {
    try {
      check();
      return true;
    } catch (error) {
      refused.push(`${(error as Error).message} Dev left it out of the deal.`);
      return false;
    }
  };
}

// Each pick is tried with the ones kept before it, so two seats that now share an exclusive value keep only the first.
function keptPicks(game: GameRules<unknown>, deal: Deal, takes: (check: () => void) => boolean): SeatPicks {
  const kept: Record<number, Record<string, Json>> = {};
  for (const [seat, picks] of Object.entries(deal.seatOptions ?? {})) {
    for (const [name, value] of Object.entries(picks)) {
      const tried = { ...kept, [seat]: { ...kept[Number(seat)], [name]: value } };
      if (takes(() => chooseSeatOptions(game.name, game.seatOptions, tried, deal.seats))) Object.assign(kept, tried);
    }
  }
  return kept;
}

// What a new game starts from.
export interface Deal {
  readonly seed: string;
  readonly seats: number;
  // The options chosen; each one left out plays at its default.
  readonly options: Readonly<Record<string, Json>>;
  // The seat options each seat picked, by seat from 1; each one left out plays at its default.
  readonly seatOptions?: SeatPicks;
  // The scenario to deal from in place of the game's own setup.
  readonly scenario?: string;
}

interface Position {
  readonly state: State<unknown>;
  readonly log: readonly Addressed<string>[];
  // A world's wakes pending here, in due order.
  readonly wakes: readonly SetWake[];
}

interface Seen {
  readonly tooBig: string | null;
  readonly offers: Readonly<Record<number, SeatChoices>>;
  view(audience: number | 'spectator'): { readonly data: Json; readonly derived: Json };
}

// A bot's search the host runs away from the table, with the id the table checks its answer by.
export interface BotSearch {
  readonly id: number;
  readonly request: BotRequest;
}

// What a bot's search came back with: its answer, or what it threw.
export type BotSearched = BotAnswer | { readonly threw: string };

// Dev's bots search at the middle level: strong enough to judge, quick enough to wait for.
const BOT_LEVEL = 'medium';

// A game where a bot always has a move, such as one any seat may make at any time, would otherwise keep the bots moving forever.
const BOT_RUN = 50;

const whyThrown = (error: unknown): string => (error instanceof RulesFailed ? error.message : `the rules threw: ${error instanceof Error ? error.message : String(error)}`);

// Worked out for every seat, open in a tab or not, as the platform refuses a change that leaves any of them too much.
function tooBigFor(game: GameRules<unknown>, { data: _, ...engine }: State<unknown>, partitions: Readonly<Record<string, Json>>, maxStateBytes: number): string | null {
  const seats = Object.keys(engine.steps).map(Number);
  const budget = new WorldBudget(game.schema, seats.length, maxStateBytes);
  const own = new Map(seats.map((seat) => [seat, 0]));
  let shared = 0;
  for (const [name, value] of Object.entries(partitions)) {
    const { audience, cost } = budget.partition(name, value);
    if (audience === 'everyone') shared += cost;
    else for (const seat of audience) own.set(seat, own.get(seat)! + cost);
  }
  const heaviest = seats.map((seat) => ({ seat, cost: own.get(seat)! })).reduce((most, one) => (one.cost > most.cost ? one : most));
  const why = budget.refusal(engine, shared, heaviest);
  return why === null ? null : `The platform would refuse this world as it stands: ${why}`;
}

// Keeps the move list, so dev can travel back to any move and a table on changed rules can resume it; the bots play the seats named, and an edited start replaces the deal's setup.
export function createDevTable(game: GameRules<unknown>, options: Deal & { readonly carried: Carried | null; readonly bots: readonly number[]; readonly edited?: RecordedPosition | null; readonly maxStateBytes?: number }) {
  // What the last sitting of a campaign left this one, and what it was dealt; a new sitting replaces both. The host changes the bots' seats while a game is played.
  let { carried, bots } = options;
  const { maxStateBytes = MAX_STATE_BYTES } = options;
  // Reloaded rules may no longer take an option the last deal chose, which is left out, so the rules still load.
  const refused: string[] = [];
  const takes = droppedInto(refused);
  const accepted = Object.entries(options.options).filter(([name, value]) => takes(() => chooseOptions(game.name, game.options, { [name]: value }, options.seats)));
  const picked = keptPicks(game, options, takes);
  // Reloaded rules may no longer declare the scenario the last deal chose, which deals from the game's own setup.
  const declared = options.scenario !== undefined && Object.hasOwn(game.scenarios ?? {}, options.scenario);
  if (options.scenario !== undefined && !declared) refused.push(`${game.name} has no scenario "${options.scenario}" now, so dev dealt from its own setup.`);
  let deal: Deal = { ...dealOf(game, { seed: options.seed, seats: options.seats, options: Object.fromEntries(accepted), seatOptions: picked }), ...(declared ? { scenario: options.scenario } : {}) };
  let edited = editedStart(game, options.edited ?? null, deal, refused);
  // The moves the last table made were made from the edit, so with it dropped none of them are played.
  const editDropped = options.edited != null && edited === null;
  const hidden = hiddenFields(schemaJson(game.schema));
  let moves: RecordedStep[] = [];
  // Each move's undo row, beside it in the move list.
  let rows: UndoRow[] = [];
  let positions: Position[] = [];
  let at = 0;
  // What the steps since the last showing emitted, for the next showing to hand each seat once.
  let fresh: Addressed<Json>[] = [];
  // What a new deal's setup emitted, for the first showing to each seat until a move is made, and the seats shown it.
  let opening: readonly Addressed<Json>[] = [];
  let heard: readonly number[] = [];

  const begin = (): { readonly first: Position; readonly events: readonly Addressed<Json>[] } => {
    if (edited !== null) return { first: { state: edited, log: [], wakes: [] }, events: [] };
    const { state, log, events } = start(game, { ...deal, carried });
    return { first: { state, log, wakes: [] }, events: events as readonly Addressed<Json>[] };
  };

  // A world's rules that throw are told in the platform's words.
  const running = <R>(rules: () => R): R => {
    try {
      return rules();
    } catch (error) {
      throw game.world !== true || error instanceof RulesFailed ? error : new RulesFailed(error instanceof Error ? error.message : String(error), { cause: error });
    }
  };

  // The position after one step, or the reason the rules refused it; a move or a wake that throws is thrown.
  const after = (before: Position, step: RecordedStep): { readonly ok: true; readonly position: Position; readonly row: UndoRow; readonly events: readonly Addressed<Json>[] } | { readonly ok: false; readonly reason: string } => {
    const played = running(() => playStep(game, before.state, step));
    if (!played.ok) return played;
    // A wake is used up when it runs: one its move sets again under the same key is a new wake.
    const standing = 'wake' in step ? before.wakes.filter(({ key }) => key !== step.wake) : before.wakes;
    const wakes = played.wakes === undefined ? standing : pendingAfter(standing, played.wakes, played.state);
    return { ok: true, row: played.undo, events: played.events as readonly Addressed<Json>[], position: { state: played.state, log: [...before.log, ...played.log], wakes } };
  };

  // Plays the moves again; the first one the rules refuse or throw at, and every move after it, is dropped.
  const replay = (list: readonly RecordedStep[]): { readonly dropped?: { readonly index: number; readonly reason: string } } => {
    const { first, events } = begin();
    const replayed: Position[] = [first];
    const kept: RecordedStep[] = [];
    const keptRows: UndoRow[] = [];
    let dropped: { readonly index: number; readonly reason: string } | undefined;
    for (const [index, move] of list.entries()) {
      try {
        const played = after(replayed.at(-1)!, move);
        if (!played.ok) {
          dropped = { index, reason: played.reason };
          break;
        }
        replayed.push(played.position);
        kept.push(move);
        keptRows.push(played.row);
      } catch (error) {
        dropped = { index, reason: whyThrown(error) };
        break;
      }
    }
    positions = replayed;
    moves = kept;
    rows = keptRows;
    at = moves.length;
    fresh = [];
    // A world is set up before any seat arrives to hear it.
    opening = game.world === true ? [] : events;
    heard = [];
    return dropped === undefined ? {} : { dropped };
  };

  const record = (step: RecordedStep): Answer => {
    const played = after(positions[at]!, step);
    if (!played.ok) return played;
    fresh = [...fresh, ...played.events];
    opening = [];
    moves = [...moves.slice(0, at), step];
    rows = [...rows.slice(0, at), played.row];
    positions = [...positions.slice(0, at + 1), played.position];
    at = moves.length;
    return { ok: true };
  };

  // Options and wakes dropped since the table was last shown, for the next showing to tell.
  let notices: string[] = refused;

  // A wake the rules refuse or throw at is dropped and told, so the wakes behind it still run.
  const wakeUntil = (now: number): void => {
    for (let next = nextDue(positions[at]!.wakes, now); next !== undefined; next = nextDue(positions[at]!.wakes, now)) {
      let reason: string;
      try {
        const { key, ...row } = next;
        const ran = record({ wake: key, ...row, until: now });
        if (ran.ok) continue;
        reason = ran.reason;
      } catch (error) {
        reason = whyThrown(error);
      }
      moves = moves.slice(0, at);
      rows = rows.slice(0, at);
      positions = [...positions.slice(0, at), { ...positions[at]!, wakes: positions[at]!.wakes.filter((wake) => wake !== next) }];
      notices = [...notices, `The wake ${next.key} (${next.move}) was dropped: ${reason}`];
    }
  };

  // A world has no winners to name.
  const endingOf = (state: TableState<unknown>): GameEnding | null => (isEnded(state) ? (state.ending ?? { winners: [] }) : null);

  // What the seats are offered and shown: in a world, worked out for each seat looked at from the partitions it sees alone, as the platform does.
  const seen = (state: State<unknown>, looked: readonly number[]): Seen => {
    if (game.world !== true) return { tooBig: null, offers: choices(game, state), view: (audience) => view(game, state, audience as number) as { data: Json; derived: Json } };
    const world = hosted(game, state);
    return { tooBig: tooBigFor(game, state, world.partitions, maxStateBytes), offers: Object.fromEntries(looked.map((seat) => [seat, worldChoices(game, world.resident(seat), seat)])), view: world.view };
  };

  const frame = (seat: number, { state, log }: Position, events: readonly Addressed<Json>[], { offers: seatOffers, view: viewFor }: Seen): SeatFrame => {
    const ending = endingOf(state);
    return {
      view: { ...viewFor(seat), offers: seatOffers[seat]!, canUndo: ending === null && canUndo(game, state, rows.slice(0, at), seat) === true },
      log: addressedTo(log, seat),
      events: addressedTo(events, seat),
      ending,
    };
  };

  const watcher = ({ state, log }: Position, events: readonly Addressed<Json>[], { view: viewFor }: Seen): SeatFrame => ({
    view: viewFor('spectator'),
    log: addressedTo(log, 'spectator'),
    events: addressedTo(events, 'spectator'),
    ending: endingOf(state),
  });

  const latest = (): boolean => at === moves.length;

  const nextWake = (): number | null => (latest() ? (positions[at]!.wakes[0]?.at ?? null) : null);

  const lastPresence = (): ReadonlyMap<number, PresenceChange> => {
    const last = new Map<number, PresenceChange>();
    for (const step of moves.slice(0, at)) if ('presence' in step) last.set(step.seat, step.presence);
    return last;
  };

  // The seats a world holds: arrived and not yet left, whether or not they are here now, in seat order.
  const held = (): number[] => [...lastPresence()].filter(([, change]) => change !== 'leave').map(([seat]) => seat).sort((a, b) => a - b);

  // The moves the bots made, as the seats they play change while a game is played (#2205).
  const botMoves = new WeakSet<RecordedStep>();

  // The last search handed out and the position it is for, as each change makes a new position.
  let asked: { readonly id: number; readonly seat: number; readonly position: Position } | null = null;

  // The search already handed out for this position is still the one to answer, so asking again does not drop it.
  const askFor = (seat: number): number => {
    if (asked?.position !== positions[at] || asked.seat !== seat) asked = { id: (asked?.id ?? 0) + 1, seat, position: positions[at]! };
    return asked.id;
  };

  // A bot seat's search, from what its seat sees, seeded by the move list so a replay finds the same move.
  const botSearch = (state: State<unknown>): Answer | { readonly search: BotSearch } | null => {
    if (bots.length === 0) return null;
    const seatOffers = offers(game, state);
    const seat = bots.find((bot) => awaited(seatOffers[bot]!));
    if (seat === undefined) return null;
    let run = 0;
    while (run < moves.length && botMoves.has(moves[moves.length - 1 - run]!)) run += 1;
    if (run >= BOT_RUN) return { ok: false, reason: `The bots have made ${BOT_RUN} moves in a row with no other step between, so dev stopped them. Make a move, or go back in the move list.` };
    return { search: { id: askFor(seat), request: { view: viewOf(game.schema, state, seat), seats: deal.seats, seat, seed: `${deal.seed}:${moves.length}`, level: BOT_LEVEL } } };
  };

  // What the pages are shown of where the table stands, with what the next showing tells; throws what the rules throw. Only a world leaves out seats: those it does not hold and nobody looks at.
  const showing = (looking?: readonly number[]): DevTableShown => {
    const position = positions[at]!;
    const everySeat = Array.from({ length: deal.seats }, (_, i) => i + 1);
    const seated = game.world === true ? held() : everySeat;
    const looked = game.world === true && looking !== undefined ? everySeat.filter((seat) => seated.includes(seat) || looking.includes(seat)) : everySeat;
    const sight = seen(position.state, looked);
    const seatOffers = sight.offers;
    const frames = Object.fromEntries(looked.map((seat) => [seat, frame(seat, position, looking?.includes(seat) === true && !heard.includes(seat) ? opening : fresh, sight)]));
    const watching = watcher(position, fresh, sight);
    const notice = notices.join(' ');
    const players = seated.map((seat) => ({ seat, name: bots.includes(seat) ? `Seat ${seat} (bot)` : `Seat ${seat}` }));
    return {
      seats: deal.seats,
      moves,
      at,
      frames,
      watcher: watching,
      players,
      isWorld: game.world === true,
      timer: due(game, position.state).timer,
      nextWake: nextWake(),
      awaiting: Object.keys(seatOffers).map(Number).filter((seat) => awaited(seatOffers[seat]!)),
      bots,
      botLevel: BOT_LEVEL,
      seed: deal.seed,
      playerRange: game.players,
      options: Object.entries(game.options).map(([id, option]) => ({ id, ...option, value: deal.options[id]! })),
      seatOptions: Object.entries(game.seatOptions).map(([id, option]) => ({ id, ...option, values: Object.fromEntries(Object.entries(deal.seatOptions ?? {}).map(([seat, values]) => [seat, values[id]!])) })),
      scenarios: Object.keys(game.scenarios ?? {}),
      scenario: deal.scenario ?? null,
      data: position.state.data as Json,
      hidden,
      tooBig: sight.tooBig,
      ...(notice === '' ? {} : { notice }),
    };
  };

  // A scenario or an edit is the author's own position, so one the table cannot show is refused, naming it, before it replaces the table.
  const dealFresh = (): void => {
    replay([]);
    const authored = edited !== null ? 'The edit makes' : deal.scenario === undefined ? undefined : `The scenario "${deal.scenario}" deals`;
    if (authored === undefined) return;
    try {
      checkGoesOn(game, positions[0]!.state);
      showing();
    } catch (error) {
      throw new Error(`${authored} a position dev cannot show: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  dealFresh();

  // A new start that cannot be dealt leaves the table as it was.
  const startAgain = (change: () => void): void => {
    const was = { carried, deal, edited, positions, moves, rows, at, fresh, opening, heard };
    change();
    try {
      dealFresh();
    } catch (error) {
      ({ carried, deal, edited, positions, moves, rows, at, fresh, opening, heard } = was);
      throw error;
    }
  };

  return {
    // Shown to pages looking at the seats named, or at every seat when none are.
    shown(looking?: readonly number[]): DevTableShown {
      const shown = showing(looking);
      notices = [];
      fresh = [];
      heard = [...heard, ...(looking ?? [])];
      return shown;
    },
    // Plays the work the game waits on, or hands out a bot seat's search: null when it owes neither, or while the table stands back in time.
    owed(): Answer | { readonly search: BotSearch } | null {
      if (!latest()) return null;
      const { state } = positions[at]!;
      const work = due(game, state).work;
      return work === null ? botSearch(state) : record({ work: work.name });
    },
    // Plays the bot's answer to the last search handed out: null, playing nothing, once the table has moved on from the position searched or no bot plays the seat now.
    playBot(id: number, answer: BotSearched): Answer | null {
      if (asked?.id !== id || asked.position !== positions[at] || !bots.includes(asked.seat)) return null;
      const { seat } = asked;
      if ('threw' in answer) return { ok: false, reason: `The bot for seat ${seat}'s search threw: ${answer.threw}` };
      if (!answer.ok) return { ok: false, reason: `The bot for seat ${seat} has no move: ${answer.reason}` };
      const step = { seat, move: answer.move, picks: answer.picks };
      const played = record(step);
      if (played.ok) botMoves.add(step);
      return played.ok ? played : { ok: false, reason: `The bot for seat ${seat} chose ${answer.move}, which the rules refused: ${played.reason}` };
    },
    setBots(seats: readonly number[]): void {
      bots = seats;
    },
    // Time runs out for every seat the timer's idle move is offered to, as the platform's clock would make it.
    expire(): Answer {
      if (!latest()) return { ok: false, reason: 'The table stands back in time. Go to the last move to let time run out.' };
      const timer = due(game, positions[at]!.state).timer;
      if (timer === null) return { ok: false, reason: 'No time limit is running now, so there is no time to run out.' };
      // Each seat's time runs out on the state the ones before it left, while the same time limit runs.
      for (let seat = 1; seat <= deal.seats; seat += 1) {
        const { state } = positions[at]!;
        if (due(game, state).timer?.window !== timer.window) break;
        if (!offers(game, state)[seat]!.moves.some((offer) => offer.move === timer.idle && offer.available)) continue;
        const ran = record({ expire: seat, window: timer.window });
        if (!ran.ok) return ran;
      }
      return { ok: true };
    },
    nextPick(seat: number, partial: { readonly move: string; readonly picks: Readonly<Record<string, Json>> }): Answer<{ readonly next: PickOffer | null }> {
      const { state } = positions[at]!;
      return running(() => (game.world === true ? hosted(game, state).loading('move', seat, (resident) => worldNextPick(game, resident, { seat, ...partial })).answer : nextPick(game, state, { seat, ...partial })));
    },
    // Wakes already due run first, so the move list's times never go back.
    play(seat: number, submission: { readonly move: string; readonly picks: Readonly<Record<string, Json>>; readonly step: number }, now: number): Answer {
      const stale: Answer = { ok: false, reason: 'This move was made against an earlier step of the game. Look at the board again and choose again.' };
      const noSeat = seatRefusal(positions[at]!.state, seat, 'game');
      if (noSeat !== undefined) return { ok: false, reason: noSeat };
      if (submission.step !== positions[at]!.state.steps[seat]) return stale;
      wakeUntil(now);
      if (submission.step !== positions[at]!.state.steps[seat]) return stale;
      return record({ seat, move: submission.move, picks: submission.picks, ...(game.world === true ? { now } : {}) });
    },
    // Recorded whether or not the world has a handler for it, as `after` runs either way; a table game has no presence, and none is recorded while the table stands back in time.
    presence(seat: number, change: PresenceChange, now: number): Answer {
      if (game.world !== true || at !== moves.length) return { ok: true };
      wakeUntil(now);
      if (isEnded(positions[at]!.state)) return { ok: true };
      return record({ presence: change, seat, now });
    },
    // The seats whose last presence step in the moves the table stands after is an arrive.
    present(): number[] {
      return [...lastPresence()].filter(([, change]) => change === 'arrive').map(([seat]) => seat);
    },
    // Where the clock waits.
    due: nextWake,
    runDue(now: number): void {
      if (nextWake() !== null) wakeUntil(now);
    },
    // The moves after the one taken back are played again without it, each with the ids it first had, as the engine's undo checked them.
    undo(seat: number, request: { readonly step: number }): Answer {
      const standing = rows.slice(0, at);
      const undone = undo(game, positions[at]!.state, standing, { seat, ...request });
      if (!undone.ok) return undone;
      const taken = standing.findIndex((row) => !undone.rows.includes(row));
      const kept = positions.slice(0, taken + 1);
      for (const row of standing.slice(taken + 1)) {
        const before = kept.at(-1)!;
        const played = playStep(game, { ...before.state, nextId: row.nextId }, { seat: row.seat, move: row.move, picks: row.picks as Readonly<Record<string, Json>> });
        if (!played.ok) throw new Error(`The engine let seat ${seat} take back move ${taken + 1}, but ${row.move} by seat ${row.seat} after it then did not play: ${played.reason}`);
        kept.push({ state: played.state, log: [...before.log, ...played.log], wakes: [] });
      }
      positions = [...kept.slice(0, -1), { state: undone.state, log: kept.at(-1)!.log, wakes: [] }];
      moves = moves.slice(0, at).filter((_, index) => index !== taken);
      rows = [...undone.rows];
      at = moves.length;
      return { ok: true };
    },
    travel(to: number): void {
      if (!Number.isInteger(to) || to < 0 || to > moves.length) throw new Error(`There is no move ${to} to go back to: the table has ${moves.length} moves.`);
      at = to;
      fresh = [];
    },
    // What the game the table stands at leaves the next sitting: null for a game that is no campaign or has not ended. Throws what the engine refuses.
    carry(): Carried | null {
      const { state } = positions[at]!;
      return game.carry === undefined || !isEnded(state) ? null : carryOf(game, state);
    },
    // A new sitting, from what the last one carried and a new deal.
    restart(next: Carried | null, nextDeal: Deal): void {
      const chosen = dealOf(game, nextDeal);
      startAgain(() => {
        carried = next;
        deal = chosen;
        edited = null;
      });
    },
    // The table starts again from the data, with the ids, random draws and steps of the position it stands at, so a new piece's id is not one already used. Returns the state it starts from.
    edit(data: Json): RecordedPosition {
      if (game.world === true) throw new Error(`Dev edits a table game's state, not a world's: starting ${game.name} again would clear who is present and the wakes pending.`);
      const missing = undeclared(game, data);
      if (missing !== undefined) throw new Error(`The edit leaves out ${missing}, which the schema of ${game.name} declares. Give ${missing} a value.`);
      const { ending, ...state }: TableState<unknown> = positions[at]!.state;
      // Every seat moves on a step, so a move sent from the board before the edit is refused as stale.
      const steps = Object.fromEntries(Object.entries(state.steps).map(([seat, step]) => [seat, step + 1]));
      const open: RecordedPosition = { ...state, data, steps, nextId: Math.max(state.nextId, highestId(data) + 1) };
      const from = freezeJson(ending === undefined || goesOn(game, open) ? open : { ...open, ending }, 'the edit') as unknown as RecordedPosition;
      startAgain(() => (edited = from));
      return from;
    },
    // The state the table starts from in place of the deal's setup, or null when it starts from the deal.
    edited(): RecordedPosition | null {
      return edited;
    },
    // The deal the table plays, which leaves out what reloaded rules no longer take.
    dealt(): Deal {
      return deal;
    },
    // Goes on from the moves the table before reloaded rules stood after, whose pages have seen the deal.
    resume(list: readonly RecordedStep[]): string | undefined {
      if (editDropped) return undefined;
      const { dropped } = replay(list);
      opening = [];
      return dropped === undefined ? undefined : `Move ${dropped.index + 1} no longer plays under the changed rules, so the table stands after move ${dropped.index}: ${dropped.reason}`;
    },
    recording(): Recording {
      if (edited !== null) return { seats: deal.seats, seed: deal.seed, position: edited, moves: moves.slice(0, at), ...reachedBy(positions[at]!.state) };
      return { seats: deal.seats, seed: deal.seed, options: deal.options, ...(Object.keys(game.seatOptions).length === 0 ? {} : { seatOptions: deal.seatOptions }), ...(carried === null ? {} : { carried }), ...(deal.scenario === undefined ? {} : { scenario: deal.scenario }), moves: moves.slice(0, at), ...reachedBy(positions[at]!.state) };
    },
  };
}
