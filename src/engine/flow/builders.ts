import type { Game } from '../element/game.js';
import type { GameElement } from '../element/game-element.js';
import type {
  FlowNode,
  FlowContext,
  LoopConfig,
  EachPlayerConfig,
  ForEachConfig,
  ActionStepConfig,
  SimultaneousActionStepConfig,
  SwitchConfig,
  IfConfig,
  ExternalResultConfig,
  ExternalWork,
  JsonValue,
} from './types.js';
import { SWITCH_DEFAULT_KEY } from './flow-navigation.js';
import { refuseRetiredOptions } from './retired-options.js';

/**
 * Create a sequence of steps executed in order
 *
 * @example
 * ```typescript
 * sequence(
 *   actionStep({ actions: ['draw'] }),
 *   actionStep({ actions: ['play'] })
 * )
 * ```
 */
export function sequence<G extends Game = Game>(...steps: FlowNode<G>[]): FlowNode<G> {
  return {
    type: 'sequence',
    config: { steps },
  };
}

/**
 * Create a named game phase
 *
 * Phases are named sections of the flow that can be displayed in the UI
 * (e.g., "Duel Phase", "Income Phase"). The onEnterPhase/onExitPhase
 * hooks of the flow definition are called when entering/exiting phases.
 *
 * @example
 * ```typescript
 * sequence(
 *   phase('setup', {
 *     do: simultaneousActionStep({ actions: ['chooseCharacter'] })
 *   }),
 *   phase('duel', {
 *     do: eachPlayer({ do: actionStep({ actions: ['attack', 'defend'] }) })
 *   }),
 *   phase('income', {
 *     do: execute(ctx => ctx.game.distributeIncome())
 *   })
 * )
 * ```
 */
export function phase<G extends Game = Game>(name: string, config: { do: FlowNode<G> }): FlowNode<G> {
  return {
    type: 'phase',
    config: {
      name,
      do: config.do,
    },
  };
}

/**
 * Create a loop that repeats while a condition is true.
 *
 * A finished game (`game.finish(winners)`, or the game's own `isFinished()`)
 * ends the flow wherever it is, so `while` only needs the
 * loop's own condition.
 *
 * @example
 * ```typescript
 * // Rounds until the deck runs out, or until an action calls game.finish().
 * loop({
 *   maxIterations: 100,
 *   while: (ctx) => ctx.game.deck.count() > 0,
 *   do: eachPlayer({ do: playerTurn })
 * })
 * ```
 */
export function loop<G extends Game = Game>(config: LoopConfig<G>): FlowNode<G> {
  const { name, maxIterations, unbounded } = config as {
    name?: string;
    maxIterations?: number;
    unbounded?: boolean;
  };
  // A missing cap would silently fall back to the engine default and throw deep into a session instead of here.
  if (maxIterations === undefined && !unbounded) {
    throw new Error(
      `loop(${name ? `'${name}'` : ''}) requires maxIterations, or an explicit ` +
      `unbounded: true opt-in for a genuinely unbounded game.\n` +
      `  Bounded:   loop({ maxIterations: 100, while: ..., do: ... })\n` +
      `  Unbounded: loop({ unbounded: true, while: ..., do: ... })\n` +
      `  A high global safety tripwire (10000 whole-flow steps) still applies\n` +
      `  even when unbounded.\n` +
      `  See: https://boardsmith.io/docs/common-pitfalls#loop-safety`
    );
  }

  if (unbounded && maxIterations !== undefined) {
    throw new Error(
      `loop(${name ? `'${name}'` : ''}) cannot combine unbounded: true with an ` +
      `explicit maxIterations: ${maxIterations} -- choose one.\n` +
      `  Bounded:   loop({ maxIterations: ${maxIterations}, while: ..., do: ... })\n` +
      `  Unbounded: loop({ unbounded: true, while: ..., do: ... })\n` +
      `  See: https://boardsmith.io/docs/common-pitfalls#loop-safety`
    );
  }

  return { type: 'loop', config };
}

/**
 * Create a loop that repeats a fixed number of times
 *
 * @example
 * ```typescript
 * repeat(3, actionStep({ actions: ['draw'] }))
 * ```
 */
export function repeat<G extends Game = Game>(times: number, body: FlowNode<G>): FlowNode<G> {
  if (!Number.isInteger(times) || times < 0) {
    throw new Error(`repeat() needs a whole number of times, 0 or more, but got ${times}.`);
  }
  return {
    type: 'repeat',
    config: {
      times,
      do: body,
    },
  };
}

/**
 * Iterate through each player
 *
 * @example
 * ```typescript
 * eachPlayer({
 *   do: actionStep({ actions: ['takeTurn'] })
 * })
 * ```
 */
export function eachPlayer<G extends Game = Game>(config: EachPlayerConfig<G>): FlowNode<G> {
  return {
    type: 'each-player',
    config: {
      name: config.name,
      filter: config.filter,
      direction: config.direction,
      startingPlayer: config.startingPlayer,
      do: config.do,
    },
  };
}

/**
 * Iterate through a collection of items
 *
 * The collection is snapshotted once on loop entry, so a body that mutates the
 * source collection (moves items, adds items) still visits exactly the original
 * items. Two restrictions follow from that snapshot round-tripping through
 * checkpoint/restore:
 *
 * - Items must be `GameElement` instances or JSON primitives
 *   (`string | number | boolean | null`). Other object shapes throw at loop entry.
 * - A loop body must not permanently delete an element it iterates over (moving
 *   it — including to the pile via `remove()` — is fine); a deleted element throws
 *   when its iteration is reached.
 *
 * @example
 * ```typescript
 * forEach({
 *   collection: (ctx) => ctx.game.all(Card),
 *   as: 'card',
 *   do: actionStep({ ... })
 * })
 * ```
 */
export function forEach<
  T extends GameElement | string | number | boolean | null,
  G extends Game = Game,
>(config: ForEachConfig<T, G>): FlowNode<G> {
  return {
    type: 'for-each',
    config: {
      name: config.name,
      collection: config.collection,
      as: config.as,
      do: config.do,
    },
  };
}

/**
 * Pause for player action
 *
 * @example
 * ```typescript
 * actionStep({
 *   actions: ['ask'],
 * })
 * ```
 *
 * @example
 * ```typescript
 * // With move limits (action points)
 * actionStep({
 *   actions: ['move', 'attack', 'heal'],
 *   maxMoves: 3,  // Can take at most 3 actions
 * })
 * ```
 */
export function actionStep<G extends Game = Game>(config: ActionStepConfig<G>): FlowNode<G> {
  refuseRetiredOptions('actionStep', config);
  return {
    type: 'action-step',
    config: {
      name: config.name,
      player: config.player,
      actions: config.actions,
      repeatUntil: config.repeatUntil,
      skipIf: config.skipIf,
      maxMoves: config.maxMoves,
      turnScope: config.turnScope,
      undo: config.undo,
      handoffUndo: config.handoffUndo,
      timed: config.timed,
    },
  };
}

/**
 * Pause for multiple players to act simultaneously.
 *
 * All specified players can take actions in any order until each has completed.
 *
 * ## The default `allDone` only counts seats that could act when the step opened
 *
 * On entry the step builds an awaiting set: every seat with at least one
 * available action. The default completion rule is "every awaiting seat is
 * done", so a seat whose action is temporarily unavailable is never waited for,
 * and the step can end early without an error. That is right for a discard
 * step and wrong for any design where a seat can have no legal move for a
 * moment and must still act before the round ends.
 *
 * **If seats in your game can temporarily have no legal move, pass an explicit
 * `allDone`** stating the condition the round really ends on:
 *
 * ```typescript
 * simultaneousActionStep({
 *   actions: ['submitOrder'],
 *   allDone: (ctx) => ctx.game.all(Player, p => p.isActive)
 *     .every(p => p.order !== undefined),
 * })
 * ```
 *
 * A custom `allDone` is authoritative: the step stays open while it returns
 * `false` even with no eligible actor (the engine warns in dev).
 *
 * Every seat's offer is worked out again whenever any seat's action settles,
 * so a seat another seat's move gives a legal action joins the set. A change
 * made outside any action admits nobody until `game.refreshAwaitingActions()`
 * (`resume` for a seat outside the set is rejected with "Player N is not
 * awaiting action"). To let a seat act later, keep its action available and
 * enforce "not yet" via `playerDone` (preferred), or re-enter the step (e.g.
 * inside a `loop`), which rebuilds the set.
 *
 * @param config.allDone - Round-level completion. Defaults to "every awaiting
 *   seat is done"; see above before relying on it.
 * @param config.timed - The host closes the step when the table's time per
 *   turn runs out, with the game's `idleAction`; see {@link ActionStepConfig.timed}.
 *
 * @example
 * ```typescript
 * simultaneousActionStep({
 *   actions: ['discard'],
 *   playerDone: (ctx, player) => player.hand.count() <= 4,
 * })
 * ```
 */
export function simultaneousActionStep<G extends Game = Game>(config: SimultaneousActionStepConfig<G>): FlowNode<G> {
  refuseRetiredOptions('simultaneousActionStep', config);
  return {
    type: 'simultaneous-action-step',
    config: {
      name: config.name,
      players: config.players,
      actions: config.actions,
      playerDone: config.playerDone,
      allDone: config.allDone,
      skipPlayer: config.skipPlayer,
      timed: config.timed,
      seatUndo: config.seatUndo,
    },
  };
}

/**
 * Branch based on a value
 *
 * @example
 * ```typescript
 * switchOn({
 *   on: (ctx) => ctx.get('phase'),
 *   cases: {
 *     'draw': drawPhase,
 *     'play': playPhase
 *   },
 *   default: endTurn
 * })
 * ```
 */
export function switchOn<G extends Game = Game>(config: SwitchConfig<G>): FlowNode<G> {
  if (Object.prototype.hasOwnProperty.call(config.cases, SWITCH_DEFAULT_KEY)) {
    const label = config.name ? `switchOn "${config.name}"` : 'switchOn';
    throw new Error(
      `${label} has a case named "${SWITCH_DEFAULT_KEY}", the name a save uses for the default branch, ` +
      `so a save in that case could not be told apart from one in the default branch. Rename the case.`
    );
  }
  return {
    type: 'switch',
    config: {
      name: config.name,
      on: config.on,
      cases: config.cases,
      default: config.default,
    },
  };
}

/**
 * Conditional execution
 *
 * @example
 * ```typescript
 * ifThen({
 *   condition: (ctx) => ctx.player.hand.isEmpty(),
 *   then: drawCards,
 *   else: playCard
 * })
 * ```
 */
export function ifThen<G extends Game = Game>(config: IfConfig<G>): FlowNode<G> {
  return {
    type: 'if',
    config: {
      name: config.name,
      condition: config.condition,
      then: config.then,
      else: config.else,
    },
  };
}

/**
 * Execute a function during flow (for side effects)
 *
 * @example
 * ```typescript
 * sequence(
 *   execute((ctx) => ctx.game.message('Starting turn')),
 *   actionStep({ actions: ['play'] })
 * )
 * ```
 *
 * ## Undo
 *
 * By default undo and rewind may cross this step, because everything it
 * touches is game state and a checkpoint restore reproduces that state exactly.
 *
 * Pass `{ irreversible: true }` when the step commits something a restore
 * cannot honestly take back: above all, information reaching a human (dealing
 * or revealing hidden cards, showing a secret role). That fences undo/rewind:
 * no restore may target an action before it.
 *
 * @example
 * ```typescript
 * // Bookkeeping — undo may cross it (the default).
 * execute((ctx) => ctx.set('turnComplete', true))
 *
 * // The hand is now in a player's eyes. Undo must not reach behind this.
 * execute((ctx) => ctx.game.deck.deal(ctx.game.players, 7), { irreversible: true })
 * ```
 *
 * @param options.irreversible - Fence undo/rewind at this point. Default false.
 *   See {@link ExecuteConfig.irreversible} for how to decide.
 */
export function execute<G extends Game = Game>(
  fn: (context: FlowContext<G>) => void,
  options?: { irreversible?: boolean }
): FlowNode<G> {
  return {
    type: 'execute',
    config: { fn, ...(options?.irreversible ? { irreversible: true } : {}) },
  };
}

const madeExternalWork = new WeakSet<object>();

/**
 * The computation of an external-result step, defined once at module level so the game's flow and
 * a browser holding only the rules bundle run the same code. List it in the game definition's
 * `externalWork`, and use it in the flow with {@link externalResult}.
 *
 * @example
 * ```typescript
 * export const battle = externalWork<BattleInput, BattleResult, BattleProgress>({
 *   name: 'battle',
 *   version: 1,
 *   validate: (report, input) => checkBattleReport(report, input),
 *   advance: (input, progress) => simulateSomeTicks(input, progress),
 *   report: (input) => simulateWholeBattle(input),
 * })
 * ```
 */
export function externalWork<
  Input extends JsonValue = JsonValue,
  Result extends JsonValue = JsonValue,
  Progress extends JsonValue = JsonValue,
>(work: ExternalWork<Input, Result, Progress>): ExternalWork<Input, Result, Progress> {
  if (typeof work.name !== 'string' || work.name.length === 0) {
    throw new Error('externalWork needs a name: the host and the pending work name the step by it.');
  }
  if (!Number.isInteger(work.version) || work.version < 1) {
    throw new Error(`externalWork '${work.name}' has version ${String(work.version)}; give a whole number from 1.`);
  }
  madeExternalWork.add(work);
  return work;
}

/**
 * A step whose result is computed outside the game, such as a battle the players' browsers
 * simulate. Entering it fixes its input and stops the flow with no seat due; the host applies a
 * reported result once, or runs the work's `advance` itself a bounded unit at a time, and the flow
 * goes on. Undo and rewind never reach back past it.
 *
 * @example
 * ```typescript
 * externalResult<MyGame, BattleInput, BattleResult, BattleProgress>({
 *   work: battle,
 *   input: (ctx) => ctx.game.battleInput(),
 *   apply: (ctx, result) => ctx.game.applyBattle(result),
 * })
 * ```
 */
export function externalResult<
  G extends Game = Game,
  Input extends JsonValue = JsonValue,
  Result extends JsonValue = JsonValue,
  Progress extends JsonValue = JsonValue,
>(config: ExternalResultConfig<G, Input, Result, Progress>): FlowNode<G> {
  if (typeof config.work !== 'object' || config.work === null || !madeExternalWork.has(config.work)) {
    throw new Error(
      'externalResult takes work made with externalWork(), which checks its name and version; ' +
        `this step was given ${config.work === undefined ? 'no work' : 'work made some other way'}.`,
    );
  }
  return { type: 'external-result', config };
}

/**
 * Set a flow variable
 *
 * Initialize a variable (e.g. in flow setup) before reading it. Reading a
 * variable that was never set returns undefined and a `?? default` fallback
 * would silently mask a typo, so `ctx.get` warns in dev mode for unset keys.
 *
 * @example
 * ```typescript
 * // Initialize once, then increment — no `?? default` needed
 * sequence(
 *   setVar('turnCount', 0),
 *   loop({
 *     maxIterations: 100,
 *     do: setVar('turnCount', (ctx) => ctx.get<number>('turnCount')! + 1),
 *   })
 * )
 * ```
 */
export function setVar<G extends Game = Game>(
  name: string,
  value: unknown | ((context: FlowContext<G>) => unknown)
): FlowNode<G> {
  return execute((ctx) => {
    const resolvedValue = typeof value === 'function' ? (value as Function)(ctx) : value;
    ctx.set(name, resolvedValue);
  });
}
