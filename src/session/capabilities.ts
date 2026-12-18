import type { GameClass } from '../engine/index.js';
import type { GameOptionDefinition } from '../types/protocol.js';
import { valuesEqual } from '../engine/action/choice-matching.js';
import { declaredGameOptionsOf, selectGameOptions } from './game-option-selection.js';
import { timedStepNames } from '../engine/flow/timed-step.js';
import { constructGame } from '../engine/element/game.js';
import { paletteGameOptions } from './colors.js';
import { resolveFirstTurnTip } from './first-turn-tip.js';
import { ownValue, setOwnValue } from '../utils/own-key.js';

/** The backends one engine runs. */
export const GAME_BACKENDS = ['table', 'world', 'realtime'] as const;

export type GameBackend = (typeof GAME_BACKENDS)[number];

/** Is `value` one of the declared backend names? */
export function isGameBackend(value: unknown): value is GameBackend {
  return typeof value === 'string' && (GAME_BACKENDS as readonly string[]).includes(value);
}

/**
 * What a published bundle can be asked to do.
 *
 * Every member is a boolean, answered for every backend. Seat counts are not
 * members: a table's or a real-time game's range is `playerCount` and a
 * world's ceiling is `world.maxPlayers`, each already carried by the manifest.
 * A real-time game runs in its players' browsers in step with a relay, so it
 * answers false to everything but `spectators` and `bots`: a page past the
 * last seat watches the steps the relay sends, and a game that defines
 * `botInput` lets its host give seats to bots.
 */
export interface GameCapabilities {
  /**
   * Can a table of this game be started: a fixed roster that starts, takes
   * turns, and ends?
   *
   * table: true. world: false, since a resident world has no start, no minimum
   * to reach before it can begin, and no end.
   */
  table: boolean;
  /**
   * Can a persistent WORLD of this game be created?
   *
   * table: false. world: true.
   */
  world: boolean;
  /**
   * May a move be taken back?
   *
   * table: true, since the per-action snapshot is what undo rewinds to.
   * world: false, since a world checkpoints only what a command dirtied, so
   * there is no whole-tree snapshot to go back to, and a neighbour has already
   * acted on the consequences.
   */
  undo: boolean;
  /**
   * May somebody watch without holding a seat?
   *
   * table: true, since the session builds a public observer view beside the
   * seated ones. world: false, since a world projects a view per seat, from the
   * partitions that seat's `view()` names, and there is no seatless place to
   * stand.
   */
  spectators: boolean;
  /**
   * May a seat be played by a bot?
   *
   * table: true exactly when the compiled `gameDefinition.bot` exists, derived
   * from the code, never from a flag.
   * world: false, since a world has no turn to take and no terminal state to
   * search toward, which is what an MCTS bot needs.
   * realtime: true exactly when the compiled `realtimeGame.botInput` exists.
   */
  bots: boolean;
  /**
   * Does state survive the end of a sitting?
   *
   * table: the compiled `gameDefinition.persistence`: the game opts into the
   * host's cross-session key/value store, which is what lets a series of
   * sittings carry on (a campaign).
   * world: always true. A world's partitions are the state that survives, and
   * there is no sitting to end.
   *
   * To decide whether to offer a campaign, read `table && crossSessionState`: a
   * campaign is a series of sittings, and a world has none.
   */
  crossSessionState: boolean;
  /**
   * Does a step of this game close on a clock?
   *
   * table: true exactly when a step of the compiled flow is declared
   * `timed: true`, derived from the code like `bots`. The engine marks the step
   * on the turn boundary and never closes it itself; the host does, by
   * submitting the game's `idleAction` for every seat still due. So a host
   * reading `true` must hold the bundle's `idleAction`, and `boardsmith build`
   * refuses a timed game that declares none (`capabilityContradictions`).
   * world: false, since a world has no steps to time.
   */
  timedSteps: boolean;
}

/**
 * What a resolved set is derived FROM: the declared backend, the compiled game
 * definition, and the `boardsmith.json` fields named in `declared`.
 *
 * Typed loosely on purpose. `boardsmith build` hands this raw JSON and a
 * freshly compiled definition, so every field arrives as whatever was written
 * there, and `resolveCapabilities` never reads truthiness.
 */
export type CapabilityInputs = CompiledRules & { declared: DeclaredFields };

/** A backend and the compiled rules it runs: a `gameDefinition` for a table or world, a `realtimeGame` for a real-time game. */
export type CompiledRules = TableCompiledRules | RealtimeCompiledRules;

interface TableCompiledRules {
  backend: 'table' | 'world';
  /**
   * The compiled `gameDefinition`. Its `gameClass` is constructed to read the
   * flow a table actually runs (see `findTimedBuild`), which is where
   * `timedSteps` comes from.
   */
  definition: {
    gameClass: GameClass;
    minPlayers?: unknown;
    maxPlayers?: unknown;
    bot?: unknown;
    persistence?: unknown;
    world?: { maxPlayers?: unknown } | null;
    firstTurnTip?: unknown;
  };
}

interface RealtimeCompiledRules {
  backend: 'realtime';
  /** The rules entry's `realtimeGame`, whose `seats` is the range a host seats it at and whose `botInput` lets bots play. */
  definition: { seats?: unknown; botInput?: unknown };
}

/** The `boardsmith.json` fields a capability or contradiction reads. */
interface DeclaredFields {
  /** Round policy. Table-only: a world has no rounds to put a deadline on. */
  roundDeadline?: unknown;
  idleAction?: unknown;
  /** The most watch time a timed step may add to its turn. */
  maxWatchSeconds?: unknown;
  /** The seat colours, which each build is constructed with, as a host seats players. */
  colorPalette?: unknown;
  /** Optional single-sentence Turn 1 onboarding tip. */
  firstTurnTip?: unknown;
}

// 256 covers six seats with five boolean options; ten booleans alone would need 1024.
const MAX_FLOW_BUILDS = 256;

export interface TableBuild {
  playerCount: number;
  choices: Record<string, unknown>;
}

interface TimedBuild extends TableBuild {
  steps: string[];
}

function nonDefaultValues(def: GameOptionDefinition): unknown[] {
  if (def.designerOnly) return [];
  if (def.type === 'boolean') return [!def.default];
  if (def.type === 'select') return def.choices.map((c) => c.value).filter((v) => !valuesEqual(v, def.default));
  return [];
}

function optionChoiceSets(declared: Record<string, GameOptionDefinition>): Array<Record<string, unknown>> {
  let sets: Array<Record<string, unknown>> = [{}];
  for (const [name, def] of Object.entries(declared)) {
    const others = nonDefaultValues(def);
    sets = sets.flatMap((set) => [set, ...others.map((value) => ({ ...set, [name]: value }))]);
  }
  return sets;
}

export function constructBuild(
  definition: { gameClass: GameClass },
  colorPalette: unknown,
  build: TableBuild,
  seed: string,
) {
  const options = selectGameOptions(declaredGameOptionsOf(definition), build.choices);
  return constructGame(definition.gameClass, { ...options, ...paletteGameOptions(colorPalette, build.playerCount), playerCount: build.playerCount, seed });
}

function timedStepsOf(
  definition: TableCompiledRules['definition'],
  colorPalette: unknown,
  build: TableBuild,
): ReturnType<typeof timedStepNames> {
  let game;
  try {
    game = constructBuild(definition, colorPalette, build, 'compiled-flow');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Constructing this game ${describeBuild(build)} threw: ${reason}`, { cause: error });
  }
  const root = game.getFlow()?.root;
  return timedStepNames(root ? [root] : []);
}

// A constructor may build a different flow per seat count or options, so every combination is built (#812).
function findTimedBuild(
  definition: TableCompiledRules['definition'],
  colorPalette: unknown,
  want: 'timed' | 'watching' = 'timed',
): TimedBuildSearch {
  let cached = timedBuildSearches.get(definition);
  if (cached === undefined || cached.colorPalette !== colorPalette) {
    cached = { colorPalette, searches: {} };
    timedBuildSearches.set(definition, cached);
  }
  return ownValue(cached.searches, want) ?? setOwnValue(cached.searches, want, searchTimedBuild(definition, colorPalette, want));
}

type TimedBuildSearch = { timed?: TimedBuild; watching?: TimedBuild; refusal?: string };

const timedBuildSearches = new WeakMap<
  TableCompiledRules['definition'],
  { colorPalette: unknown; searches: Partial<Record<'timed' | 'watching', TimedBuildSearch>> }
>();

function searchTimedBuild(
  definition: TableCompiledRules['definition'],
  colorPalette: unknown,
  want: 'timed' | 'watching',
): TimedBuildSearch {
  if (seatRangeProblem(definition) !== undefined) return {};
  const { builds, refusal } = tableBuilds(definition, 'to find every step declared timed: true');
  let timed: TimedBuild | undefined;
  for (const build of builds) {
    const steps = timedStepsOf(definition, colorPalette, build);
    timed ??= buildWith(build, steps.timed);
    const watching = buildWith(build, steps.watching);
    if (watching !== undefined || (want === 'timed' && timed !== undefined)) return { timed, watching };
  }
  return { timed, refusal: timed === undefined ? untimedRefusal(refusal, builds.length) : refusal };
}

function buildWith(build: TableBuild, steps: string[]): TimedBuild | undefined {
  return steps.length > 0 ? { ...build, steps } : undefined;
}

function untimedRefusal(refusal: string | undefined, built: number): string | undefined {
  if (refusal === undefined || built === 0) return refusal;
  return `${refusal} If the game has timed steps, time a step with its default options, which ends the search at the first build.`;
}

function seatRangeProblem(definition: { minPlayers?: unknown; maxPlayers?: unknown }): string | undefined {
  const { minPlayers, maxPlayers } = definition;
  if (!Number.isInteger(minPlayers) || !Number.isInteger(maxPlayers)) {
    return (
      'Cannot determine player count: this game declares "backend": "table" and its gameDefinition ' +
      'is missing minPlayers/maxPlayers. Declare both as integers in your gameDefinition ' +
      '(src/rules/index.ts), e.g. minPlayers: 2, maxPlayers: 4.'
    );
  }
  if ((minPlayers as number) < 1) {
    return `minPlayers is ${minPlayers}, but a table needs at least one seat. Set minPlayers to 1 or more in your gameDefinition (src/rules/index.ts).`;
  }
  if ((minPlayers as number) > (maxPlayers as number)) {
    return (
      `minPlayers (${minPlayers}) is more than maxPlayers (${maxPlayers}), so there is no seat count to build this game at. ` +
      'Set minPlayers to at most maxPlayers in your gameDefinition (src/rules/index.ts).'
    );
  }
  return undefined;
}

// A game may build its flow and elements differently per table, so a check that builds one misses the others (#1303).
export function tableBuilds(
  definition: { minPlayers?: unknown; maxPlayers?: unknown },
  purpose: string,
): { builds: TableBuild[]; refusal?: string } {
  const problem = seatRangeProblem(definition);
  if (problem !== undefined) return { builds: [], refusal: problem };
  const minPlayers = definition.minPlayers as number;
  const seats = (definition.maxPlayers as number) - minPlayers + 1;
  const declared = declaredGameOptionsOf(definition) ?? {};
  const combinations = Object.values(declared).reduce((n, def) => n * (nonDefaultValues(def).length + 1), 1);
  const atEverySeat = (sets: Array<Record<string, unknown>>) =>
    sets.flatMap((choices) => Array.from({ length: seats }, (_, i) => ({ playerCount: minPlayers + i, choices })));
  if (combinations * seats <= MAX_FLOW_BUILDS) return { builds: atEverySeat(optionChoiceSets(declared)) };
  const refusal = tooManyBuildsRefusal(combinations, seats, purpose);
  return { builds: seats <= MAX_FLOW_BUILDS ? atEverySeat([{}]) : [], refusal };
}

function tooManyBuildsRefusal(combinations: number, seats: number, purpose: string): string {
  return (
    `This game would have to be built ${combinations * seats} times ${purpose} ` +
    `(${combinations} combinations of its boolean and select game options at each of its ${seats} ` +
    `seat counts), and boardsmith builds it at most ${MAX_FLOW_BUILDS} times. What a game builds can ` +
    'depend on the options and the seat count, so each is built. Declare fewer boolean or select ' +
    'options or a narrower seat range, or mark balance knobs designerOnly.'
  );
}

export function describeBuild({ playerCount, choices }: TableBuild): string {
  const chosen = Object.entries(choices).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  return `at ${playerCount} players with ` +
    (chosen.length === 0 ? 'the default game options' : `game options ${chosen.join(', ')}`);
}

/**
 * Whether the compiled definition ships a `bot`: what `bots` is derived from, and what validate
 * requires of a table of more than one seat.
 */
export function shipsBot(definition: { bot?: unknown }): boolean {
  return definition.bot !== undefined && definition.bot !== null;
}

/**
 * The one resolution. Total over both backends and every input shape, so a
 * caller never has to ask which backend it is holding.
 */
export function resolveCapabilities(inputs: CapabilityInputs): GameCapabilities {
  if (inputs.backend === 'realtime') {
    const bots = typeof inputs.definition.botInput === 'function';
    return { table: false, world: false, undo: false, spectators: true, bots, crossSessionState: false, timedSteps: false };
  }
  const { backend, definition, declared } = inputs;
  const isWorld = backend === 'world';

  return {
    table: !isWorld,
    world: isWorld,
    undo: !isWorld,
    spectators: !isWorld,
    bots: !isWorld && shipsBot(definition),
    crossSessionState: isWorld || definition.persistence === true,
    timedSteps: timedStepsResolved(backend, definition, declared.colorPalette),
  };
}

function timedStepsResolved(backend: TableCompiledRules['backend'], definition: TableCompiledRules['definition'], colorPalette: unknown): boolean {
  if (backend !== 'table') return false;
  const { timed, refusal } = findTimedBuild(definition, colorPalette);
  if (timed === undefined && refusal !== undefined) throw new Error(refusal);
  return timed !== undefined;
}

function worldSeatContradictions(definition: TableCompiledRules['definition']): string[] {
  const issues: string[] = [];
  const world = definition.world;

  if (world === undefined || world === null) {
    issues.push(
      'boardsmith.json declares "backend": "world", but this game\'s gameDefinition exports no ' +
        '`world` block, so there is nothing to run as a world. Export ' +
        '`world: { maxPlayers, actions, view }` from src/rules/index.ts, or declare ' +
        '"backend": "table".',
    );
  } else if (!Number.isInteger(world.maxPlayers) || (world.maxPlayers as number) < 1) {
    issues.push(
      'This game\'s gameDefinition.world declares no usable `world.maxPlayers`, so its world has ' +
        'no seats for anybody to play. Declare the largest roster the world holds, e.g. ' +
        '`world: { maxPlayers: 40, ... }`. It is the ONE seat count a world has -- the manifest\'s ' +
        'world.maxPlayers is derived from it, so the two can never disagree.',
    );
  }

  if (definition.minPlayers !== undefined || definition.maxPlayers !== undefined) {
    issues.push(
      'This game declares "backend": "world" and a table roster (gameDefinition.minPlayers/' +
        'maxPlayers). A world has no table: it does not start, so there is no minimum to reach, ' +
        'and its seats are `world.maxPlayers`. Delete minPlayers/maxPlayers from your ' +
        'gameDefinition.',
    );
  }

  return issues;
}

// A field that says nothing would be believed by the next reader, so each is refused rather than ignored.
function worldFieldContradictions(
  definition: TableCompiledRules['definition'],
  declared: DeclaredFields,
): string[] {
  const refusals: Array<{ present: boolean; message: string }> = [
    ...(['roundDeadline', 'idleAction'] as const).map((key) => ({
      present: declared[key] !== undefined,
      message:
        `boardsmith.json declares "${key}" on a game whose backend is "world". That is a ROUND ` +
        'policy, and a world has no rounds: it runs continuously, so nothing ever comes due for ' +
        `everybody at once. Delete "${key}".`,
    })),
    {
      present: definition.persistence !== undefined,
      message:
        'This game\'s gameDefinition declares `persistence` on a game whose backend is "world", ' +
        'and the world backend already answers it: its partitions ARE the state that survives, ' +
        'because there is no sitting to end. Delete `persistence` from your gameDefinition.',
    },
    {
      present: shipsBot(definition),
      message:
        'This game\'s gameDefinition ships a `bot` on a game whose backend is "world". The world ' +
        'backend has no bots: a bot searches toward a terminal state on its turn, and a world ' +
        'has neither. Delete the `bot` block, or declare "backend": "table".',
    },
  ];

  return refusals.filter((refusal) => refusal.present).map((refusal) => refusal.message);
}

function realtimeSeatProblem(seats: unknown): string | undefined {
  const { min, max } = (typeof seats === 'object' && seats !== null ? seats : {}) as { min?: unknown; max?: unknown };
  if (!Number.isInteger(min) || !Number.isInteger(max)) {
    return (
      'boardsmith.json declares "backend": "realtime", but the rules entry\'s realtimeGame declares no usable seat range. ' +
      'Declare it as whole numbers, e.g. `seats: { min: 1, max: 4 }`: a host seats the game within it, and the manifest\'s playerCount comes from it.'
    );
  }
  if ((min as number) < 1) return `realtimeGame.seats.min is ${min}, but a game needs at least one seat. Set it to 1 or more.`;
  if ((min as number) > (max as number)) {
    return `realtimeGame.seats.min (${min}) is more than seats.max (${max}), so there is no seat count to play this game at. Set min to at most max.`;
  }
  return undefined;
}

// A real-time game runs on its relay's clock in every browser at once, so a policy about turns or rounds governs nothing.
function realtimeContradictions(definition: RealtimeCompiledRules['definition'], declared: DeclaredFields): string[] {
  const seatProblem = realtimeSeatProblem(definition.seats);
  const { botInput } = definition;
  const botProblem = botInput === undefined || typeof botInput === 'function'
    ? []
    : [`realtimeGame.botInput is ${botInput === null ? 'null' : typeof botInput === 'object' ? 'an object' : `a ${typeof botInput}`}, but it must be a function, ` +
      '(state, { seat, random }) => input or null, or be left out for a game without bots.'];
  const fields = (['roundDeadline', 'idleAction', 'maxWatchSeconds'] as const)
    .filter((key) => declared[key] !== undefined)
    .map((key) =>
      `boardsmith.json declares "${key}" on a game whose backend is "realtime". That is a turn and round policy, ` +
      `and a real-time game has neither: every seat plays every step on the relay's clock. Delete "${key}".`);
  return [...(seatProblem === undefined ? [] : [seatProblem]), ...botProblem, ...fields];
}

function tableContradictions(definition: TableCompiledRules['definition']): string[] {
  const issues: string[] = [];

  if (definition.world !== undefined && definition.world !== null) {
    issues.push(
      'boardsmith.json declares "backend": "table", but this game\'s gameDefinition exports a ' +
        '`world` block. A bundle runs on one backend; declare "backend": "world" to run the ' +
        'world, or delete the block.',
    );
  }

  const seatProblem = seatRangeProblem(definition);
  if (seatProblem !== undefined) issues.push(seatProblem);

  return issues;
}

// The host closes a timed step by submitting idleAction; a bot is no substitute, as the player is present, just slow.
function timedStepContradictions(
  definition: TableCompiledRules['definition'],
  declared: DeclaredFields,
): string[] {
  const { timed, refusal } = findTimedBuild(definition, declared.colorPalette);
  if (timed === undefined && refusal !== undefined) return [refusal];
  if (timed === undefined || declared.idleAction !== undefined) return [];
  const one = timed.steps.length === 1;
  const steps = timed.steps.map((name) => `'${name}'`).join(', ');
  return [
    `This game's flow has ${one ? 'a step' : 'steps'} declared ` +
      `timed: true (${steps}, ${describeBuild(timed)}), but boardsmith.json declares no "idleAction". The host closes a ` +
      'timed step when the time per turn runs out by submitting the idle action for every seat that has ' +
      'not acted, so without one nothing can close it. Add the legal no-op action your rules ' +
      'register to boardsmith.json, e.g. "idleAction": { "name": "pass" }. A bot is not an ' +
      'alternative: a timed-out seat is never handed to a bot.',
  ];
}

// The host adds at most maxWatchSeconds of watch time, so watch time without a cap gets none (#1831).
function watchTimeContradictions(
  definition: TableCompiledRules['definition'],
  declared: DeclaredFields,
): string[] {
  const declaresCap = declared.maxWatchSeconds !== undefined;
  const first = findTimedBuild(definition, declared.colorPalette);
  const { watching, refusal } = first.watching === undefined && declaresCap
    ? findTimedBuild(definition, declared.colorPalette, 'watching')
    : first;
  if (watching !== undefined && !declaresCap) {
    const steps = watching.steps.map((name) => `'${name}'`).join(', ');
    return [
      `This game's flow has a step that reports watch time with watchSeconds (${steps}, ${describeBuild(watching)}), ` +
        'but boardsmith.json declares no "maxWatchSeconds". The host adds at most that many seconds of watching to a ' +
        'turn, so without it the watching gets none. Declare the longest watch time any step can report, e.g. ' +
        '"maxWatchSeconds": 123.',
    ];
  }
  if (watching !== undefined || !declaresCap) return [];
  if (refusal !== undefined) return [refusal];
  return [
    `boardsmith.json declares "maxWatchSeconds", but no step in this game's flow reports watch time, at any seat ` +
      'count or game options. Delete "maxWatchSeconds", or declare a step timed: { watchSeconds: (ctx) => ... }.',
  ];
}

/**
 * Every way this bundle's declaration contradicts its code, as sentences for
 * the author. An empty array means the bundle is consistent.
 *
 * A contradiction is refused, never resolved by a precedence rule: a bundle
 * whose manifest says one thing and whose rules do another already holds a
 * mistake, and picking a winner would ship it.
 */
export function capabilityContradictions(inputs: CapabilityInputs): string[] {
  if (inputs.backend === 'realtime') return realtimeContradictions(inputs.definition, inputs.declared);
  const { backend, definition, declared } = inputs;
  const tipProblem = resolveFirstTurnTip(declared.firstTurnTip, definition.firstTurnTip).problem;
  const tipIssues = tipProblem === undefined ? [] : [tipProblem];
  return backend === 'world'
    ? [...worldSeatContradictions(definition), ...worldFieldContradictions(definition, declared), ...tipIssues]
    : [
      ...tableContradictions(definition),
      ...timedStepContradictions(definition, declared),
      ...watchTimeContradictions(definition, declared),
      ...tipIssues,
    ];
}
