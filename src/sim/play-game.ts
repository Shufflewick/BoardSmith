import type { Game, FlowState, PublishedFollowUp } from '../engine/index.js';
import { followUpForSeat } from '../engine/index.js';
import { dueSeatOffers, describeRefused } from '../engine/flow/seat-activity.js';
import { refuseChangeSince } from '../engine/element/state-version.js';
import { encodeValue } from '../engine/element/game-element.js';
import { endOfGameRecords, type GameMetrics, type MetricRecord, type MetricSink } from '../engine/metrics.js';
import { createTestGame, type TestGame } from '../testing/test-game.js';
import { SeededRandom } from '../utils/random.js';
import { FROZEN_NOW } from '../runtime/runner.js';
import { ClockWaits } from '../runtime/clock-waits.js';
import type { Policy, SimulatedGame } from './policies.js';

function describeMove(args: Record<string, unknown>, game: Game, action: string): string {
  try {
    return `the move ${JSON.stringify(encodeValue(args, game._ctx, `action '${action}'`, 'args'))}`;
  } catch {
    return 'a move that could not be shown';
  }
}

/**
 * Says whether a game has reached the place it is meant to rest: return the
 * reason it rests there, or `false` when it is not there. The simulator asks it
 * after every move it applies to a game that has not ended, handing it the game
 * as that move left it, and stops the game as `resting` the first time it
 * returns a reason. So it can check the resting state as well as name it.
 *
 * A game built chunk by chunk has no ending until a later chunk adds one. Its
 * random games either stop with no move left, which without this is `stuck`,
 * the same verdict a flow deadlock gets (#317), or keep acting forever, which
 * without this runs to `timeout` or `maxActions` (#383).
 */
export type IsResting<G extends Game> = (game: G) => string | false;

/**
 * Result of a single simulated game.
 */
export interface SingleGameResult {
  /** Whether the game completed successfully */
  completed: boolean;
  /** Whether the game crashed with an error */
  crashed: boolean;
  /** Whether the game timed out */
  timedOut: boolean;
  /** Whether the game exceeded max actions */
  exceededMaxActions: boolean;
  /**
   * Whether the simulation got stuck: no seat had an enabled action and the
   * game did not declare that stop a rest, it could not produce a valid move
   * (e.g. an action requires input the random simulator cannot generate),
   * or the game rejected a move a policy chose. See {@link SingleGameResult.error}.
   */
  stuck: boolean;
  /**
   * Whether the game stopped at a rest its `isResting` declared, after the
   * move that reached it. See {@link SingleGameResult.restReason}.
   */
  resting: boolean;
  /** The reason `isResting` gave, when the game is resting */
  restReason?: string;
  /** Error message if crashed, or the reason the simulation got stuck, timed out or exceeded max actions */
  error?: string;
  /** Number of actions taken */
  actionCount: number;
  /** Time taken in milliseconds */
  duration: number;
  /** Player count for this game */
  playerCount: number;
  /** Seed used for this game (feed back into {@link replayRandomGame} to reproduce) */
  seed: string;
  /** Winner indices (if completed) */
  winners?: number[];
  /**
   * The game's author metrics, totalled: the records of its construction and
   * the flow's start, of each committed action, and (when the game completed)
   * the end-of-game reads, once per player.
   */
  metrics: GameMetricSummary;
}

// A .disabled() or tutorial-gated action stays in the flow's actions for the panel but is not a move; dueSeatOffers is the rule bots share (#318, #1133).
function enabledSeats(
  game: Game,
  flowState: FlowState
): { seats: Array<{ seat: number; actionNames: string[]; followUp?: PublishedFollowUp }>; refused: string[] } {
  const offers = dueSeatOffers(flowState, game);
  return {
    seats: offers
      .filter((offer) => offer.canMove)
      .map(({ seat, enabled }) => ({ seat, actionNames: enabled, followUp: followUpForSeat(flowState, seat) })),
    refused: describeRefused(offers),
  };
}

function seatsToAsk(testGame: TestGame<Game>, flowState: FlowState, waits: ClockWaits): ReturnType<typeof enabledSeats>['seats'] | string {
  let refused: string[] = [];
  const seats = waits.seatsToAsk(testGame.runner, () => {
    const due = enabledSeats(testGame.game, flowState);
    refused = due.refused;
    return due.seats;
  });
  if (typeof seats === 'string' || seats.length > 0) return seats;
  return (
    'Game is awaiting input but no player has an enabled action to take.' +
    (refused.length > 0 ? ` Refused: ${refused.join('; ')}.` : '') +
    ' If the game is meant to rest here until a rule not built yet ends it, declare that ' +
    'with isResting in a simulateRandomGames test; otherwise the flow is deadlocked.'
  );
}

export function noSeatHasEnabledAction(game: Game): boolean {
  const flowState = game.getFlowState();
  return game.isAwaitingInput() && flowState !== undefined && enabledSeats(game, flowState).seats.length === 0;
}

// Refused rather than merged: the harness sets these after gameOptions, so a caller's value would be silently overwritten.
const HARNESS_OWNED_OPTIONS = ['playerCount', 'playerNames', 'seed', 'autoStart', 'now'] as const;

function assertGameOptionsAreGameSpecific(gameOptions: Record<string, unknown> | undefined): void {
  if (!gameOptions) return;
  const clashes = HARNESS_OWNED_OPTIONS.filter((key) => key in gameOptions);
  if (clashes.length > 0) {
    throw new Error(
      `gameOptions cannot set ${clashes.join(', ')} — the simulation harness supplies ` +
        `${HARNESS_OWNED_OPTIONS.join(', ')} itself. ` +
        `Use the playerCounts and seed options to vary those, and keep gameOptions for ` +
        `your game's own options.`,
    );
  }
}

function declaredRest<G extends Game>(isResting: IsResting<G> | undefined, game: G): string | undefined {
  if (!isResting) return undefined;
  const reason = isResting(game);
  if (reason === false) return undefined;
  if (reason.trim() === '') {
    throw new Error(
      'isResting returned an empty reason. Return a sentence saying why the game rests here, ' +
        'or false when it is not meant to stop here.',
    );
  }
  return reason;
}

export function gameSeed(baseSeed: string, playerCount: number, index: number): string {
  return `${baseSeed}-${playerCount}-${index}`;
}

/**
 * One game's author metrics, totalled as it is played: what the report needs
 * and nothing more.
 */
export interface GameMetricSummary {
  /** Count or category -> key ('' when not keyed) -> its total. */
  totals: Record<string, Record<string, number>>;
  /** Sample -> every value, in the order kept; finalScore -> each seat's score, seat 1 first. */
  values: Record<string, number[]>;
  /** Segment -> each seat's label, seat 1 first. */
  labels: Record<string, string[]>;
}

function addRecords(summary: GameMetricSummary, metrics: GameMetrics, records: MetricRecord[]): void {
  for (const { metric, key, value } of records) {
    const kind = metrics[metric].kind;
    if (kind === 'count' || kind === 'category') {
      const totals = (summary.totals[metric] ??= {});
      totals[key] = (totals[key] ?? 0) + value;
    } else if (kind === 'segment') {
      (summary.labels[metric] ??= [])[value - 1] = key;
    } else {
      (summary.values[metric] ??= []).push(value);
    }
  }
}

// Only the live game gets the sink, through its constructor options, which no copy or restore inherits.
function metricRecorder(metrics: GameMetrics | undefined) {
  const sink: MetricSink = { declared: metrics ?? {}, pending: [] };
  const summary: GameMetricSummary = { totals: {}, values: {}, labels: {} };
  // A refused record ends the game even when game code caught the throw.
  const check = () => {
    if (sink.refused) throw sink.refused;
  };
  return {
    summary,
    sink: metrics === undefined ? undefined : sink,
    check,
    refuseStray: (who: string) => {
      const [stray] = sink.pending;
      if (stray === undefined) return;
      throw new Error(`${who}: metric '${stray.metric}' was recorded on the simulated game while it chose a move. A policy must only read the game.`);
    },
    discard: () => {
      sink.pending = [];
    },
    keep: () => {
      check();
      if (metrics) addRecords(summary, metrics, sink.pending);
      sink.pending = [];
    },
    end: (game: Game) => {
      if (metrics) addRecords(summary, metrics, endOfGameRecords(metrics, game));
    },
  };
}

/** What one simulated game is played with. */
export interface PlayGameConfig<G extends Game> {
  playerCount: number;
  /** The game's own seed. The seat-to-move and per-seat policy generators are derived from it. */
  seed: string;
  /** One policy per seat, seat 1 first. */
  policies: readonly Policy[];
  /** Stop the game as hung after this many actions. */
  maxActions: number;
  /** Stop the game as timed out after this many milliseconds. Without it, only `maxActions` stops a game. */
  timeout?: number;
  gameOptions?: Record<string, unknown>;
  isResting?: IsResting<G>;
}

function assertSeatsMatch<G extends Game>(definition: SimulatedGame<G>, config: PlayGameConfig<G>): void {
  const { playerCount, policies } = config;
  const { minPlayers = playerCount, maxPlayers = playerCount } = definition;
  if (playerCount < minPlayers || playerCount > maxPlayers) {
    throw new Error(
      `Cannot simulate ${playerCount} players: the game is for ${minPlayers} to ${maxPlayers} players.`,
    );
  }
  if (policies.length !== playerCount) {
    throw new Error(
      `A game of ${playerCount} seats needs one policy per seat, but ${policies.length} policies were given.`,
    );
  }
}

/**
 * Play one seeded game to its end. The game draws from `seed`; which of
 * several due seats moves is drawn from its own generator; and each seat's
 * policy draws from that seat's own generator, so changing one seat's policy
 * does not change another seat's draws. A policy whose work changes the game
 * ends the game as crashed, naming the policy.
 *
 * A bad player count, policy list, `timeout` or `gameOptions` throws; everything the game
 * or a policy does is reported on the result.
 */
export async function playGame<G extends Game>(
  definition: SimulatedGame<G>,
  config: PlayGameConfig<G>,
): Promise<SingleGameResult> {
  const { playerCount, seed, policies, timeout = Infinity, maxActions, gameOptions, isResting } = config;
  assertSeatsMatch(definition, config);
  assertGameOptionsAreGameSpecific(gameOptions);
  if (typeof timeout !== 'number' || !(timeout > 0)) {
    throw new Error(`A timeout of ${String(timeout)} ms cannot bound a game: give a number of milliseconds above 0.`);
  }
  const startTime = Date.now();
  const mover = new SeededRandom(`${seed}:mover`);
  const seatRandom = policies.map((_, i) => new SeededRandom(`${seed}:seat-${i + 1}`));

  let testGame: TestGame<G>;
  let actionCount = 0;
  let timedOut = false;
  let exceededMaxActions = false;
  let stuck = false;
  let stopReason: string | undefined;
  let restReason: string | undefined;
  const waits = new ClockWaits();
  const recorder = metricRecorder(definition.metrics);

  try {
    testGame = createTestGame(definition.gameClass, {
      ...gameOptions,
      playerCount,
      seed,
      autoStart: false,
      now: FROZEN_NOW,
      metricSink: recorder.sink,
    });
    testGame.start();
    recorder.keep();

    while (!testGame.isComplete()) {
      if (Date.now() - startTime > timeout) {
        timedOut = true;
        stopReason =
          `Game did not finish within its timeout of ${timeout} ms. ` +
          'Raise timeout if the game is just slow, or check for a move or rule that takes far longer than it should.';
        break;
      }

      if (actionCount >= maxActions) {
        exceededMaxActions = true;
        stopReason =
          `Game did not finish within the maximum of ${maxActions} action${maxActions === 1 ? '' : 's'}. ` +
          'Raise maxActions if the game is just long, or check its flow for a loop that never ends.';
        break;
      }

      if (!testGame.isAwaitingInput()) {
        stuck = true;
        stopReason =
          'Game is neither complete nor awaiting input -- the flow stalled without a terminal state.';
        break;
      }

      const flowState = testGame.getFlowState();
      if (!flowState) {
        stuck = true;
        stopReason = 'Game is awaiting input but exposes no flow state.';
        break;
      }

      const seats = seatsToAsk(testGame, flowState, waits);
      if (typeof seats === 'string') {
        stuck = true;
        stopReason = seats;
        break;
      }
      const actor = mover.pick(seats);
      const policy = policies[actor.seat - 1];
      const version = testGame.game._ctx._stateVersion;
      const choice = await policy.choose({
        game: testGame.game,
        seat: actor.seat,
        actions: actor.actionNames,
        followUp: actor.followUp,
        random: seatRandom[actor.seat - 1],
        definition,
      });
      recorder.check();
      refuseChangeSince(
        testGame.game._ctx,
        version,
        `policy '${policy.name}'`,
        'a policy picks a move and the simulator plays it.',
      );
      if ('noMove' in choice) {
        stuck = true;
        stopReason = choice.noMove;
        break;
      }
      if ('waitUntil' in choice) {
        waits.add(actor.seat, choice.waitUntil, `Policy '${policy.name}'`);
        continue;
      }

      // tryAction (not doAction) so a rejection below is reported as stuck, not a crash.
      recorder.refuseStray(`policy '${policy.name}'`);
      const result = testGame.tryAction(actor.seat, choice.action, choice.args);
      recorder.check();

      if (result.success) {
        recorder.keep();
        waits.clear();
        actionCount++;
        if (!testGame.isComplete()) {
          restReason = declaredRest(isResting, testGame.game);
          if (restReason !== undefined) break;
        }
        continue;
      }

      recorder.discard();
      stuck = true;
      stopReason =
        `Action '${choice.action}' rejected ${describeMove(choice.args, testGame.game, choice.action)}, chosen by policy '${policy.name}': ` +
        `${(result.error ?? 'unknown error').replace(/\.$/, '')}. A simulated game fails on its first rejected move: ` +
        'an action must accept every move its enabled choices offer, and a policy must choose only from them.';
      break;
    }

    const duration = Date.now() - startTime;
    const completed = testGame.isComplete();
    if (completed) recorder.end(testGame.game);

    return {
      completed,
      crashed: false,
      timedOut,
      exceededMaxActions,
      stuck,
      resting: restReason !== undefined,
      ...(restReason !== undefined ? { restReason } : {}),
      error: stopReason,
      actionCount,
      duration,
      playerCount,
      seed,
      winners: completed ? testGame.getWinners().map(p => p.seat) : undefined,
      metrics: recorder.summary,
    };
  } catch (error) {
    return {
      completed: false,
      crashed: true,
      timedOut: false,
      exceededMaxActions: false,
      stuck: false,
      resting: false,
      error: error instanceof Error ? error.message : String(error),
      actionCount,
      duration: Date.now() - startTime,
      playerCount,
      seed,
      metrics: recorder.summary,
    };
  }
}
