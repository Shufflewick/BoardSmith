import { SnapshotSessionHost } from '../session/snapshot-session-host.js';
import {
  executeOp,
  SUBMISSION_OP_TYPES,
  type GameDefinitionLike,
  type Op,
  type OpOfType,
  type OpResultFor,
} from '../session/stateless-ops.js';
import { runnerFromSnapshot } from '../session/runner-from-snapshot.js';
import type { Game, GameClass, TutorialChoice } from '../engine/index.js';
import { chooseTutorial } from '../engine/tutorial/lesson.js';
import type { BotSeat, SeatOpType, SeatPush, SnapshotSessionAdapters } from '../session/snapshot-session-host.js';
import { fillGameOptionDefaults, type GameOptionSelection } from '../session/game-option-selection.js';
import { projectColorOptions, projectGameOptions } from '#testing/project-game-options';
import type { PlayerGameState } from '../session/types.js';

/**
 * An op as a headless caller writes it: a submission may omit `boundaryKey`,
 * and {@link createHeadlessSession}'s `send` stamps the host's current key.
 *
 * That is safe only because this driver composes and submits in the same
 * tick, so no round can close in between
 * (docs/simultaneous-and-interrupt-semantics.md §7). An explicitly supplied
 * key, even a stale one, is forwarded verbatim.
 */
type WithOptionalBoundary<T> = T extends { boundaryKey: string }
  ? Omit<T, 'boundaryKey'> & { boundaryKey?: string }
  : T;
// Distributes over the Op union so each submission member keeps its own fields.
export type HeadlessOp = HeadlessOpOf<SeatOpType>;

/** The headless op of type `T`, so `send` answers with that op's own result. */
type HeadlessOpOf<T extends SeatOpType> = { [K in T]: WithOptionalBoundary<OpOfType<K>> }[T];

/** The `meta` object the host hands to every broadcast, captured verbatim. */
type BroadcastMeta = Parameters<SnapshotSessionAdapters['record']>[1];

interface SeatView {
  state: PlayerGameState;
}

/** How a headless table is set up: who sits at it, the seed, and the game options chosen. */
export interface HeadlessGameOptions {
  playerCount: number;
  seed?: string;
  playerNames?: string[];
  /**
   * The players' choice of the game's declared options, admitted by
   * `selectGameOptions`. Every option the project's boardsmith.json declares
   * that it leaves out (all of them when it is absent) is played at its default.
   */
  options?: GameOptionSelection;
  /**
   * Lock the teaching tools (the demo and the tutorial) for the whole session,
   * as a host does for a ranked table. Both the host and the executor refuse
   * them, and every seat is told.
   */
  teachingDisabled?: boolean;
  /**
   * Create the game in tutorial mode: the game's tutorial (`true`), or one
   * lesson of its course (`{ lesson: '<id>' }`), runs for its learner seat and
   * the game's bot plays every other seat, so pass no bot seats of your own.
   */
  tutorial?: TutorialChoice;
  /**
   * Keep every per-action checkpoint, as `boardsmith dev` does, so debug time
   * travel and rewind reach the first action. Off by default: the session
   * keeps checkpoints back to the turn start, as a hosted table does.
   */
  fullHistory?: boolean;
  /**
   * The host's clock, epoch ms, read once per op to stamp it, for a
   * game whose rules read `game.stepOpenFor()`. Without it ops carry no
   * instant, and such a game refuses them.
   */
  now?: () => number;
}

/**
 * Drives a SnapshotSessionHost with an IN-PROCESS executeOp, forcing every op
 * payload and every broadcast through structuredClone so non-cloneable data
 * throws exactly as postMessage would in the production iframe.
 *
 * Use this to run a game headlessly (no server, no browser) with seed control
 * and optional bot seats — e.g. for scripted simulation, agent-driven testing,
 * or reproducing a bug from a fixed seed.
 *
 * @example
 * ```typescript
 * import { createHeadlessSession } from 'boardsmith/testing';
 * import { gameDefinition } from '../src/rules/index.js';
 *
 * const session = createHeadlessSession(
 *   gameDefinition,
 *   { playerCount: 2, seed: 'demo' },
 *   [{ seat: 2, level: 'easy' }], // seat 2 is bot-driven
 * );
 *
 * await session.start();
 * const result = await session.send(1, {
 *   type: 'action',
 *   actionName: 'move',
 *   player: 1,
 *   args: { to: 'b4' },
 * });
 *
 * console.log(result.success, session.broadcasts.length);
 *
 * // The engine's authoritative turn boundary for broadcast N is `metas[N]`:
 * console.log(session.metas.at(-1)?.turnBoundary.dueSeats);
 * ```
 */
export function createHeadlessSession<G extends Game = Game>(
  def: GameDefinitionLike & { gameClass: GameClass<G> },
  tableOptions: HeadlessGameOptions,
  botSeats: BotSeat[] = [],
) {
  const { options, teachingDisabled, fullHistory, now, tutorial, ...table } = tableOptions;
  if (tutorial && botSeats.length > 0) {
    throw new Error('A tutorial-mode table seats the game\'s bot at every seat but the learner\'s, so pass no bot seats with tutorial: true.');
  }
  const gameOptions = {
    ...projectColorOptions(table.playerCount),
    ...fillGameOptionDefaults(projectGameOptions(), { ...options }),
    ...table,
  };
  const broadcasts: unknown[] = [];
  const metas: BroadcastMeta[] = [];
  const pushes: Array<ReadonlyArray<SeatPush>> = [];
  const spectatorViews: unknown[] = [];
  // A choice the game cannot play seats no bot, and start() then says why.
  const chosen = tutorial && def.tutorial ? chooseTutorial(def.tutorial, tutorial) : undefined;
  const learnerSeat = typeof chosen === 'object' ? chosen.learnerSeat : undefined;
  const botRoster: BotSeat[] = learnerSeat !== undefined
    ? Array.from({ length: table.playerCount }, (_, i) => ({ seat: i + 1 })).filter(({ seat }) => seat !== learnerSeat)
    : [...botSeats];
  const host = new SnapshotSessionHost({
    playerCount: gameOptions.playerCount,
    // One in-process caller drives every seat, so there is no other player to keep a view from (#481).
    debug: true,
    teachingDisabled,
    executeOp: (snap, pend, op) =>
      executeOp(def, gameOptions, snap, pend, op, { debug: true, teachingDisabled, fullHistory, now: now?.() }),
    record: (views, meta) => {
      // Cloned to mirror the production postMessage boundary, where a live game object would throw.
      broadcasts.push(structuredClone(views.players));
      spectatorViews.push(structuredClone(views.spectator));
      metas.push(structuredClone(meta));
    },
    push: (changed) => {
      pushes.push(structuredClone(changed));
    },
  });
  host.setBotSeats(botRoster);
  function currentSnapshot() {
    const snapshot = host.snapshot;
    if (!snapshot) throw new Error('The table has no game yet. Call start() before reading or arranging it.');
    return snapshot;
  }
  return {
    host,
    broadcasts,
    /**
     * The `meta` of each broadcast, index-aligned with {@link broadcasts}.
     * Carries `turnBoundary` — the engine's authoritative statement of which
     * seats owe a move, and in which boundary. Never reconstruct that from a
     * player view.
     */
    metas,
    /**
     * What the host pushed, one entry per push: only the seats (0 = the
     * spectators) whose view changed, each its whole view or a patch
     * against the one it was last pushed. {@link broadcasts} is the state
     * of record after every change, pushed or not.
     */
    pushes,
    /** The spectator's view of record, index-aligned with {@link broadcasts}. */
    spectatorViews,
    /**
     * Record on the roster that `seat` is now bot-driven, as the platform does
     * when a seat converts to a bot.
     *
     * This is half of a conversion. It tells the host the roster changed
     * (`setBotSeats()`), so every page learns it now, but it does not wake the
     * bot: send the `convertSeatToBot` op for that. Flipping the roster and never
     * sending the op leaves the table parked; sending the op without flipping
     * the roster is refused.
     *
     * Idempotent: a seat already on the roster keeps its existing entry.
     */
    makeSeatBot(seat: number, level?: string) {
      if (botRoster.some((s) => s.seat === seat)) return;
      botRoster.push({ seat, level });
      host.setBotSeats(botRoster);
    },
    async start() {
      await host.start(tutorial ? { tutorial } : {});
    },
    async send<T extends SeatOpType>(seat: number, op: HeadlessOpOf<T>): Promise<OpResultFor<T>> {
      structuredClone(op); // Throws if a payload holds a non-cloneable game object.
      // An explicit key, even a stale one, is the caller's statement of the round it composed against, so it is never overwritten.
      const needsStamp =
        SUBMISSION_OP_TYPES.has(op.type) && (op as { boundaryKey?: string }).boundaryKey === undefined;
      const stamped = (
        needsStamp
          ? { ...op, boundaryKey: host.status?.turnBoundary.key }
          : op
      ) as OpOfType<T>;
      const result = await host.handleOp(seat, stamped);
      await host.settled();
      return result;
    },
    /**
     * `seat`'s state of record: what the host last published to that seat,
     * read again after every move the way a page receives a broadcast.
     */
    playerState(seat: number): PlayerGameState {
      const views = broadcasts.at(-1) as SeatView[] | undefined;
      if (!views) {
        throw new Error('The table has not published a state yet. Call start() before reading a seat.');
      }
      if (!Number.isInteger(seat) || seat < 1 || seat > views.length) {
        throw new Error(`There is no seat ${seat} at this table; it has seats 1 to ${views.length}.`);
      }
      return views[seat - 1].state;
    },
    /**
     * A copy of the game as it stands now, rebuilt from the host's snapshot
     * the way every op rebuilds it. Read from it; an edit to it changes
     * nothing at the table. To set up a position, use {@link arrange}.
     */
    readGame(): G {
      return runnerFromSnapshot(currentSnapshot(), { ...def, randomness: 'allowed' }).game as G;
    },
    /**
     * Set up a position between moves: `edit` changes a copy of the game, and
     * the table then restores that copy as a debug restore does, so every
     * seat is published the new position, with the actions it allows, and
     * the next move plays from it.
     * When the position is a bot seat's turn, the bot has moved before this resolves.
     */
    async arrange(edit: (game: G) => void): Promise<void> {
      const runner = runnerFromSnapshot(currentSnapshot(), { ...def, randomness: 'allowed' });
      edit(runner.game as G);
      const result = await host.restoreEarlier(runner.getSnapshot());
      if (!result.success) throw new Error(`The arranged position could not be restored: ${result.error}`);
      await host.settled();
    },
  };
}

/** A table {@link createHeadlessSession} returns, playing a `G`: name it to pass one to a test helper. */
export type HeadlessSession<G extends Game = Game> = ReturnType<typeof createHeadlessSession<G>>;
