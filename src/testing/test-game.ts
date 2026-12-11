import {
  Game,
  Player,
  GameElement,
  followUpForSeat,
  type GameOptions,
  type FlowState,
  type AnnotatedChoice,
  type ElementJSON,
  type GameMetrics,
} from '../engine/index.js';
import type { MetricRecord, MetricSink } from '../engine/metrics.js';
import { seatDisplayName } from '../engine/element/seat-defaults.js';
import {
  GameRunner,
  type ActionExecutionResult,
  type PlayerStateView,
  type CheckpointPolicy,
} from '../runtime/index.js';
import { ActionBuilder } from './action-builder.js';
import { formatSelectionLines } from './debug.js';
import { markEngineView } from './view-fixture.js';
import { setUpScenario, type GameScenarios } from '../session/scenarios.js';
import { projectColorOptions, projectGameOptions } from '#testing/project-game-options';

/**
 * Options for creating a test game.
 */
export interface TestGameOptions {
  /** Number of players */
  playerCount: number;
  /** Player names (optional) */
  playerNames?: string[];
  /** Random seed for deterministic tests */
  seed?: string;
  /** Whether to auto-start the game */
  autoStart?: boolean;
  /**
   * Per-action checkpoint retention policy for this game's runner — the same
   * `checkpoints` block a `GameDefinition` declares.
   *
   * Applied to the RUNNER, not passed to the game constructor, so a state-size
   * budget test runs under the policy the game actually ships (see
   * `docs/state-size.md`). Without it the runner keeps checkpoints back to the
   * turn start, as a hosted table does.
   */
  checkpoints?: CheckpointPolicy;
  /**
   * The host's instant, epoch ms, the game starts at, for a game whose rules
   * read `game.stepOpenFor()`: its opening step opens then. Stamp
   * later moves with `testGame.runner.setNow(ms)`.
   */
  now?: number;
  /**
   * The game's own `gameDefinition.metrics`, to keep the game's metric records
   * for {@link TestGame.metricRecords}, as the balance simulator keeps them.
   */
  metrics?: GameMetrics;
  /**
   * Start from the game's scenario of this name, the same one the dev-host
   * lobby lists, so a hand check and a test open on the same board.
   *
   * @example
   * ```typescript
   * createTestGame(MercGame, { playerCount: 2, scenario: { definition: gameDefinition, name: 'Surgeon heals in a fight' } });
   * ```
   */
  scenario?: { definition: { scenarios?: GameScenarios }; name: string };
  /**
   * Extra game-specific constructor options passed through to the game class.
   *
   * Any fields other than `playerCount`, `playerNames`, `seed`, `autoStart`, `checkpoints`, `now`, `metrics` and `scenario`
   * are spread into `gameOptions` so game subclasses can receive custom options
   * (e.g. `{ tutorialSetup: true }` for a tutorial-mode board position). Every
   * game option the project's `boardsmith.json` declares (the nearest one at
   * or above the directory the tests run in) that is left out here is passed
   * at its default, as every host starts the game.
   *
   * @example
   * ```typescript
   * createTestGame(CheckersGame, { playerCount: 2, tutorialSetup: true });
   * ```
   */
  [key: string]: unknown;
}

/**
 * One selection's choices, including disabled ones with their reasons.
 * See {@link TestGame.getActionSpaceWithChoices}.
 */
export interface SelectionChoicesView {
  /** Selection name (key in action args) */
  name: string;
  /** Every choice for this selection, including disabled ones with `disabled` set to the reason string */
  choices: AnnotatedChoice<unknown>[];
}

/**
 * One action's full choice space for a seat — every selection with every
 * choice (enabled AND disabled, each disabled choice carrying its reason).
 * See {@link TestGame.getActionSpaceWithChoices}.
 */
export interface ActionChoicesView {
  /** Action name */
  name: string;
  /** Action prompt, if defined */
  prompt?: string;
  /** Every selection for this action, each with its full (enabled + disabled) choice list */
  selections: SelectionChoicesView[];
}

/**
 * The full action space for one seat, with disabled choices AND their reasons
 * included inline — one call instead of `getSelectionChoices()` per selection.
 * See {@link TestGame.getActionSpaceWithChoices}.
 */
export interface ActionSpaceWithChoicesView {
  /** Only the actions this seat can legally execute right now */
  actions: ActionChoicesView[];
}

/**
 * Thrown by {@link TestGame.doAction} when the action fails.
 *
 * Carries structured fields (the action name, seat, args, and the wrapped
 * {@link ActionExecutionResult}) so the failure is diagnosable from the
 * error object alone, in addition to the human-readable `message` which
 * includes the `debugActionAvailability` trace.
 */
export class ActionExecutionError extends Error {
  /** Always `'ActionExecutionError'` — safe for `error.name` switch/comparisons. */
  readonly name = 'ActionExecutionError' as const;
  /** The action name that was attempted */
  readonly actionName: string;
  /** The seat that attempted the action (1-indexed) */
  readonly playerSeat: number;
  /** The args passed to the action */
  readonly args: Record<string, unknown>;
  /** The raw (failed) result from the runner */
  readonly result: ActionExecutionResult;

  constructor(
    message: string,
    actionName: string,
    playerSeat: number,
    args: Record<string, unknown>,
    result: ActionExecutionResult,
  ) {
    super(message);
    this.actionName = actionName;
    this.playerSeat = playerSeat;
    this.args = args;
    this.result = result;
    // Required for instanceof to work when extending Error in TS.
    Object.setPrototypeOf(this, ActionExecutionError.prototype);
  }
}

let newTestGame: <G extends Game>(runner: GameRunner<G>, seed: string, metricSink: MetricSink | undefined) => TestGame<G>;

/**
 * A test game wrapper that provides convenient testing utilities.
 *
 * Wraps a GameRunner and provides methods for performing actions,
 * checking game state, and inspecting players.
 *
 * @typeParam G - The game class type
 *
 * @example
 * ```typescript
 * const testGame = createTestGame(GoFishGame, {
 *   playerCount: 2,
 *   seed: 'deterministic',
 * });
 *
 * testGame.doAction(1, 'ask', { target: 2, rank: 'K' }); // throws ActionExecutionError on failure
 * expect(testGame.isComplete()).toBe(false);
 * ```
 *
 * `doAction` throws when the action fails — use {@link TestGame.tryAction} for
 * tests that deliberately exercise the failure path.
 */
export class TestGame<G extends Game = Game> {
  /** The underlying GameRunner instance */
  readonly runner: GameRunner<G>;
  /** The game instance */
  readonly game: G;
  /**
   * The resolved seed this game was constructed with — the fixed literal
   * default (`'test-seed'`) when no `seed` option was supplied, or the
   * caller-supplied `seed` otherwise. Deterministic by default: two
   * `createTestGame()` calls with no `seed` option produce identical
   * shuffles/command history. Include this in bug reports and flaky-test
   * repros for a one-copy-paste deterministic reproduction.
   */
  readonly seed: string;

  readonly #metricSink: MetricSink | undefined;
  readonly #keptMetricRecords: MetricRecord[] = [];

  private constructor(runner: GameRunner<G>, seed: string, metricSink: MetricSink | undefined) {
    this.runner = runner;
    this.game = runner.game;
    this.seed = seed;
    this.#metricSink = metricSink;
    this.#settleMetricRecords(true);
  }

  // Lets createTestGame, the one way to make a TestGame, reach the private constructor.
  static {
    newTestGame = (runner, seed, metricSink) => new TestGame(runner, seed, metricSink);
  }

  /** Start the game flow and return its initial state. */
  start(): FlowState {
    this.#refuseStrayMetricRecords();
    const state = this.runner.start();
    this.#settleMetricRecords(true);
    return state;
  }

  // The simulator's rule: an op's records are kept only when it succeeds, and a refused record fails the game.
  #settleMetricRecords(succeeded: boolean): void {
    const sink = this.#metricSink;
    if (sink === undefined) return;
    if (sink.refused) throw sink.refused;
    if (succeeded) this.#keptMetricRecords.push(...sink.pending);
    sink.pending = [];
  }

  #refuseStrayMetricRecords(): void {
    const [stray] = this.#metricSink?.pending ?? [];
    if (stray === undefined) return;
    throw new Error(
      `Metric '${stray.metric}' was recorded by an op this test game did not run, such as one called on ` +
        'testGame.runner directly. A test game keeps the records of its constructor, start, tryAction and doAction ' +
        'only, so make the move through one of those.',
    );
  }

  /**
   * The metric records this game has kept so far, oldest first: those of its
   * constructor and start, and of each successful `tryAction` or `doAction`
   * with the flow steps it ran. A failed action's records are dropped, as the
   * balance simulator drops them. Records read at the end of a game
   * (`finalScore`, `segment`, `sample({ atEnd })`) are not here: a test reads
   * those from the game itself. Needs `metrics` passed to `createTestGame`.
   *
   * @example
   * ```typescript
   * const testGame = createTestGame(MyGame, { playerCount: 2, metrics: gameDefinition.metrics });
   * testGame.doAction(1, 'draw');
   * expect(testGame.metricRecords()).toContainEqual({ metric: 'drawn', key: '', value: 1 });
   * ```
   */
  metricRecords(): readonly Readonly<MetricRecord>[] {
    if (this.#metricSink === undefined) {
      throw new Error(
        'This test game keeps no metric records. Create it with ' +
          'createTestGame(GameClass, { playerCount, metrics: gameDefinition.metrics }) to keep them.',
      );
    }
    this.#refuseStrayMetricRecords();
    return Object.freeze(this.#keptMetricRecords.map((record) => Object.freeze({ ...record })));
  }

  /** Get the current flow state, or undefined if the game has not started. */
  getFlowState(): FlowState | undefined {
    return this.runner.getFlowState();
  }

  /** Check if the game has ended. */
  isComplete(): boolean {
    return this.runner.isComplete();
  }

  /** Check if the game is waiting for a player to act. */
  isAwaitingInput(): boolean {
    return this.game.isAwaitingInput();
  }

  /** Get the current player who should act, or undefined if no player is active. */
  getCurrentPlayer(): Player | undefined {
    const flowState = this.getFlowState();
    if (flowState?.currentPlayer !== undefined) {
      return this.game.getPlayer(flowState.currentPlayer);
    }
    return undefined;
  }

  /** Get all players in the game. */
  getPlayers(): Player[] {
    return [...this.game.all(Player)];
  }

  /**
   * Get a player by position (1-indexed).
   *
   * @throws Error if player position is invalid
   */
  getPlayer(position: number): Player {
    const player = this.game.getPlayer(position);
    if (!player) {
      throw new Error(`Player ${position} not found`);
    }
    return player;
  }

  /**
   * Perform an action as a player, returning the raw
   * {@link ActionExecutionResult} even on failure. It throws only when the
   * action recorded a metric the game's `metrics` refuse, or something other
   * than this test game recorded one.
   *
   * For tests that deliberately exercise the failure path. For everything
   * else, prefer {@link TestGame.doAction}, which throws on failure with an
   * actionable trace.
   *
   * @param playerSeat - 1-indexed
   *
   * @example
   * ```typescript
   * const result = testGame.tryAction(1, 'playCard', { card: myCard });
   * if (!result.success) {
   *   console.error(result.error);
   * }
   * ```
   */
  tryAction(
    playerSeat: number,
    actionName: string,
    args: Record<string, unknown> = {}
  ): ActionExecutionResult {
    this.#refuseStrayMetricRecords();
    const result = this.runner.performAction(actionName, playerSeat, args);
    this.#settleMetricRecords(result.success);
    return result;
  }

  /**
   * Run every pending `externalResult` step's trusted computation to its result and apply it, as a
   * host with no seat reports does. To test a reported result instead, call
   * `testGame.runner.applyExternalResult(id, report)` with the id `runner.pendingExternalWork()` names.
   */
  settleExternalWork(): void {
    this.#refuseStrayMetricRecords();
    this.runner.settleExternalWork();
    this.#settleMetricRecords(true);
  }

  /**
   * Perform an action as a player. THROWS an {@link ActionExecutionError}
   * when the action fails, naming the action and seat and including the
   * `debugActionAvailability` trace and `testGame.seed`, so a setup move that
   * fails is caught where it happens. For tests that deliberately exercise
   * the failure path, use {@link TestGame.tryAction} instead.
   *
   * @param playerSeat - 1-indexed
   * @throws {ActionExecutionError} When the action fails
   *
   * @example
   * ```typescript
   * testGame.doAction(1, 'playCard', { card: myCard }); // throws on failure
   * ```
   */
  doAction(
    playerSeat: number,
    actionName: string,
    args: Record<string, unknown> = {}
  ): void {
    const result = this.tryAction(playerSeat, actionName, args);
    if (result.success) return;

    let message =
      `Action '${actionName}' failed for seat ${playerSeat}: ${result.error ?? 'unknown error'}\n` +
      `Seed: ${this.seed}`;

    // Built on failure only, and skipped for a seat with no player, where getPlayer throws.
    try {
      const player = this.getPlayer(playerSeat);
      const debugInfo = this.game.debugActionAvailability(actionName, player);
      const selLines = formatSelectionLines(debugInfo);
      message =
        `Action '${actionName}' failed for seat ${playerSeat}.\n` +
        `Error: ${result.error ?? 'unknown error'}${result.errorCode ? ` (${result.errorCode})` : ''}\n` +
        `Why: ${debugInfo.reason}` +
        (selLines ? `\nSelections:\n${selLines}` : '') +
        `\nFlow position: ${this.game.getFlowDebugInfo().describe()}\n` +
        `Seed: ${this.seed}`;
    } catch {
      // Fall back to the plain message built above.
    }

    throw new ActionExecutionError(message, actionName, playerSeat, args, result);
  }

  /** Get the winners of the game: empty if the game is not complete. */
  getWinners(): Player[] {
    return this.runner.getWinners();
  }

  /**
   * Get the history of all actions performed: under a game's
   * `checkpoints: { actionHistory: 'undo' }`, only the kept ones, which start
   * at action `runner.actionHistoryBase`.
   */
  getActionHistory() {
    return [...this.runner.actionHistory];
  }

  /** Get a serializable snapshot of the current game state. */
  getSnapshot() {
    return this.runner.getSnapshot();
  }

  /**
   * Create an {@link ActionBuilder} for driving a multi-step / dependent-selection
   * action.
   *
   * The builder exposes only enabled choices via `getChoices()`, accumulates
   * selection values via `select()`, and executes the action via `execute()`,
   * throwing a descriptive error on failure.
   *
   * @param seat - 1-indexed
   *
   * @example
   * ```typescript
   * const choices = testGame.action('categorize', 1).getChoices('category');
   * testGame.action('categorize', 1)
   *   .select('category', choices[0])
   *   .select('item', 10)
   *   .execute();
   * ```
   */
  action(actionName: string, seat: number): ActionBuilder {
    return new ActionBuilder(this, actionName, seat);
  }

  /**
   * Get the perspective-correct observable game state for a player.
   *
   * This is the primary API for reading game state in tests. The returned
   * {@link PlayerStateView} is filtered for the seat, so hidden information
   * (opponent hands, face-down decks, etc.) is excluded, exactly as the
   * production UI receives it.
   *
   * **Two correct read patterns:**
   *
   * **Pattern 1: observable state (use this for flow/action assertions):**
   * ```typescript
   * const view = testGame.getPlayerView(1);  // PlayerStateView — IDE shows the type
   * view.flowState?.availableActions;         // what actions are available
   * view.complete;                            // has the game ended?
   * view.phase;                               // current game phase name
   * ```
   *
   * **Pattern 2: typed per-game custom properties (use this for domain state):**
   * ```typescript
   * testGame.game.score;          // typed as your Game subclass property
   * testGame.game.deckSize;       // no JSON parsing, full IDE autocomplete
   * ```
   *
   * Do not parse `view.state` JSON to read game-specific properties:
   * `view.state` is an `ElementJSON` tree for the UI renderer, not for domain
   * assertions. Use `testGame.game.<prop>` instead.
   *
   * @param playerSeat - 1-indexed
   */
  getPlayerView(playerSeat: number): PlayerStateView {
    const view = this.runner.getPlayerView(playerSeat);
    markEngineView(view.state);
    return view;
  }

  /**
   * Every element this game holds, unredacted: the full `toJSON()` of the
   * game, every element in its tree and every element in its pile.
   *
   * The hidden-information gate (`assertNoHiddenInfoLeak`) diffs this against
   * what a seat is sent.
   */
  unredactedElements(): readonly ElementJSON[] {
    const { game } = this;
    return [game, ...game.all(GameElement), ...game.pile.all(GameElement)].map((element) => element.toJSON());
  }

  /**
   * Get a seat's full action space with disabled choices AND their reasons
   * included, in one call instead of `game.getSelectionChoices()` per selection.
   * A disabled choice surfaced here still cannot be submitted through gameplay.
   *
   * Choices are fetched with no upstream args, so a selection whose
   * choices depend on an earlier selection (`dependsOn`/`filterBy`) reflects
   * the pre-selection (typically empty or unfiltered) choice set. Use
   * {@link ActionBuilder} to inspect choices after an earlier selection is made.
   * The one exception is a follow-up the seat holds: its choices are fetched
   * with its published args, as the seat will take it.
   *
   * @param seat - 1-indexed
   * @returns `{ actions: [] }` for an out-of-range seat (no throw).
   */
  getActionSpaceWithChoices(seat: number): ActionSpaceWithChoicesView {
    const player = this.game.getPlayer(seat);
    if (!player) return { actions: [] };

    const actionSpace = this.game.getActionSpace(seat);
    const followUp = followUpForSeat(this.getFlowState(), seat);
    const followUpAction = followUp && this.game.getAction(followUp.action);
    const followUpArgs = followUpAction ? this.game.getActionExecutor().resolveArgs(followUpAction, followUp.args ?? {}, player) : {};

    return {
      actions: actionSpace.actions.map((actionSchema): ActionChoicesView => ({
        name: actionSchema.name,
        prompt: actionSchema.prompt,
        selections: actionSchema.selections.map((sel): SelectionChoicesView => ({
          name: sel.name,
          choices: this.game.getSelectionChoices(actionSchema.name, sel.name, player, actionSchema.name === followUp?.action ? followUpArgs : {}),
        })),
      })),
    };
  }
}

/**
 * Create a test game with the given configuration.
 *
 * @example
 * ```typescript
 * import { createTestGame } from 'boardsmith/testing';
 * import { GoFishGame } from '../games/go-fish';
 *
 * test('player can ask for a card', () => {
 *   const game = createTestGame(GoFishGame, {
 *     playerCount: 2,
 *     seed: 'test-seed',
 *   });
 *
 *   game.doAction(1, 'ask', { target: 2, rank: 'K' }); // throws on failure
 * });
 * ```
 */
export function createTestGame<G extends Game>(
  GameClass: new (options: GameOptions) => G,
  options: TestGameOptions
): TestGame<G> {
  // A fixed seed, never Date.now or Math.random, so seedless games repeat exactly.
  const seed = options.seed ?? 'test-seed';
  const playerNames = options.playerNames ??
    Array.from({ length: options.playerCount }, (_, i) => seatDisplayName(i + 1));

  const {
    playerCount,
    playerNames: _pn,
    seed: _s,
    autoStart: _a,
    checkpoints,
    now,
    metrics,
    scenario,
    ...extraOptions
  } = options;
  const metricSink: MetricSink | undefined = metrics === undefined ? undefined : { declared: metrics, pending: [] };

  const runner = new GameRunner({
    GameClass,
    gameType: GameClass.name.toLowerCase(),
    gameOptions: {
      // Seats get boardsmith.json's colours, as a host gives them, unless the test passes its own (#1552).
      ...projectColorOptions(playerCount),
      ...extraOptions,
      playerCount,
      playerNames,
      seed,
      ...(metricSink !== undefined && { metricSink }),
    },
    checkpoints,
    declaredGameOptions: projectGameOptions(),
  });

  if (now !== undefined) runner.setNow(now);
  if (scenario !== undefined) {
    const refusal = setUpScenario(runner.game, scenario.definition.scenarios, scenario.name);
    if (refusal) throw new Error(refusal);
  }
  const testGame = newTestGame(runner, seed, metricSink);

  if (options.autoStart !== false) {
    testGame.start();
  }

  return testGame;
}
