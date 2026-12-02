// Partitions are absent until loaded, never stubbed: the finders recurse eagerly, so a lazy stub would fault in the whole world.

import type { Game, GameElement } from "../engine/index.js";
import type { ScheduleAllowance, ScheduleRequest } from "./schedule-api.js";
import type { DeclaredNoticeBox, WorldNoticeWrites } from "./notices.js";
// Type only, so boardsmith/world takes no runtime dependency on the session layer.
import type { ActionMetadata, PickMetadata } from "../session/types.js";

/**
 * What one seat may do here, one action at a time.
 *
 * The table's own `ActionMetadata`, the same shape the Action Panel, the board bridge and the
 * drag-drop targets consume.
 *
 * Its first pick's candidates are already resolved: an offer carries `selections[0].choices` /
 * `.validElements` filled in, so a verb that asks one question costs no round trip. Every later
 * selection carries its shape only (name, type, and a prompt or bounds given as a value) and is
 * re-asked with `resolvePick` when the player reaches it.
 */
export interface WorldActionOffer extends ActionMetadata {
  /**
   * Why this action is offered but cannot be taken right now.
   *
   * Absent when it can. A world uses the engine's own `.disabled()` channel
   * rather than a refusal thrown from inside the rules, so a neighbour at full
   * growth is greyed with a reason instead of accepting the click and refusing
   * it afterwards.
   */
  readonly disabled?: string;
}

/**
 * When this seat last did something here.
 *
 * The platform's durable answer, and the only input a gameplay inactivity deadline may be built on.
 * It arrives on the host's stamp, as `now` and `presence` do, but is remembered rather than
 * derived.
 *
 * What counts: a command sent by this seat, into this world, that the world accepted, stamped with
 * the instant it arrived.
 *
 *   - Only this seat's own commands.
 *   - Only this world.
 *   - Only accepted commands. It moves in the checkpoint transaction, with the effects, so a
 *     refusal cannot postpone a deadline.
 *   - A scheduled event is not activity, even one this seat armed.
 *   - An open socket is not activity; that is `presence`.
 */
export interface SeatActivityStamp {
  /**
   * The seat the dispatch belongs to: the acting seat on a player's road, and the owner of a
   * scheduled event on the clock's.
   */
  readonly seat: number;
  /**
   * The last accepted arrival instant for this seat, or null if the world has recorded none since
   * `since`.
   *
   * As of arrival: it does not count the command carrying it, so a seat's own command can still
   * tell how long the seat was away.
   */
  readonly at: number | null;
  /**
   * When this world began recording activity.
   *
   * A world opened before activity was recorded has no per-seat history, so its seats read `at:
   * null`; idleness is measured from here rather than from zero.
   */
  readonly since: number;
}

/**
 * `SeatActivityStamp` as a handler reads it, with the fallback already applied.
 *
 * The engine derives `inactiveSince` as `at ?? since`, so a game never subtracts a null `at` for a
 * seat with no history.
 */
export interface SeatActivity extends SeatActivityStamp {
  /** How long this seat has been silent, measured from here: `at ?? since`.
   *  `world.now - activity.inactiveSince` on every road, for every seat. */
  readonly inactiveSince: number;
}

/**
 * Who is in the chair a watermark is about.
 *
 * Only arises when a phase names a chair rather than the acting seat, since a named chair may be
 * empty.
 *
 * It matters because an empty chair's watermark is deleted with it: an empty chair reads `at: null`
 * and looks, on the numbers alone, like a seat that has been quiet since recording began.
 *
 * Three values, the three a host can vouch for. There is no "never issued": a host's roster records
 * who holds a chair, not who ever did.
 */
export type SeatTenancy =
  | "held"
  // Nobody holds it; a vacated chair's watermark went with it, so `at` is null (#399).
  | "empty"
  // Still held, not empty (#410): treating it as empty leaves the roster claiming a seat nobody can act from.
  | "erased";

/**
 * One chair's watermark, as a declared point read answers it.
 *
 * `SeatActivityStamp` is about the seat a dispatch belongs to; this is about a seat a world-owned
 * phase named. The host answers one of these per declared seat, as a point read of one row.
 */
export interface DeclaredSeatActivityStamp extends SeatActivityStamp {
  readonly tenancy: SeatTenancy;
}

/** `DeclaredSeatActivityStamp` as a handler reads it, with `inactiveSince`
 *  derived by the engine exactly as `SeatActivity` derives it. */
export interface DeclaredSeatActivity extends SeatActivity {
  readonly tenancy: SeatTenancy;
}

/**
 * What one round of a dispatch's declaration is still waiting for.
 *
 * Separate lists because each is answered from a different place: a partition comes from the
 * partition store and becomes resident, while a chair's watermark and a notice box come from the
 * host's own tables and are handed to the dispatch without becoming resident.
 *
 * All empty is how the walk ends: a round that names only things already answered costs no read.
 */
export interface WorldDispatchNeeds {
  /** Partition names the host must make resident before asking again. */
  readonly partitions: readonly string[];
  /**
   * Chairs the host must answer a point read for, at most one per round, so the number of chairs a
   * dispatch can ask about is the number of `.about()` rounds in the action's source.
   */
  readonly seats: readonly number[];
  /**
   * Seats whose notice box the host must answer a point read for, at most one per round. A box is
   * one small row per seat, kept by the host beside the partitions, so a handler can read or take a
   * seat's notices without loading that seat's partition.
   */
  readonly noticeBoxes: readonly number[];
}

/**
 * Everything a host answered on one dispatch's walk, which is exactly what `apply` takes.
 *
 * Both lists accumulate on the host's side, in the order they were asked, because neither answer
 * becomes resident in the child. `walkDeclaration` builds and returns this, so a host cannot drive
 * the walk and then hand `apply` a different set of answers.
 */
export interface WorldWalkAnswers {
  readonly declaredActivity: readonly DeclaredSeatActivityStamp[];
  readonly declaredNotices: readonly DeclaredNoticeBox[];
}

/**
 * When a dispatch's declaration is being made, as one fact.
 *
 * A declaration is answered against an instant, `world.now`, and a scheduled one also against an
 * occurrence: which moment on the recurrence this is, and how many were folded into it. The
 * declaration needs the occurrence too, because a handler may write only what its declaration
 * named.
 *
 * Two cases rather than two fields, so a host cannot hand the walk one instant and the handler
 * another: a scheduled dispatch's clock is its occurrence's own `due`.
 */
export type WorldDispatchWhen =
  | { readonly kind: "arrival"; readonly now: number }
  // missedCount excludes this call, so a declaration and a handler both integrate with 1 + missedCount.
  | {
      readonly kind: "scheduled";
      readonly timing: { readonly due: number; readonly missedCount: number };
    };

/**
 * What the host knows at the moment it asks for an offer.
 *
 * Time and presence live outside the world, so they arrive as arguments. A condition may ask
 * whether a timer has come due or whether anybody is watching, and a world that read a clock would
 * compute a different offer depending on how busy its host was.
 */
export interface WorldOfferStamp {
  readonly now: number;
  readonly presence: readonly number[];
  /**
   * The watching seat's activity, so a prompt may say how long this player has been away. Null only
   * in the offer paths that are not about a seat.
   */
  readonly activity: SeatActivityStamp | null;
}

/** A command as the platform hands it to the engine, opaque to the platform. */
export interface WorldCommand {
  readonly name: string;
  /** The game's own payload. The platform never parses inside it. */
  readonly args: Readonly<Record<string, unknown>>;
}

/**
 * Something that happened, addressed to the part of the world that can see it.
 *
 * `scope` is what makes a broadcast cost O(room) rather than O(world): the engine resolves the
 * audience from it, and nothing between the rules and the game's UI reads `payload`. A game
 * expresses co-location by giving two players the same scope.
 *
 * This is what a handler emits. What the engine answers is a `RoutedEvent`, the same event with its
 * audience resolved.
 */
interface WorldEvent {
  readonly scope: string;
  readonly payload: unknown;
  /**
   * The sentence the game wrote, if it wrote one.
   *
   * `payload` is read only by the game's own UI, so the shell's log renders this line instead, in
   * the shape `GameHistory` takes.
   *
   * Absent means silence: most events only tell a board that something moved.
   */
  readonly text?: string;
  /** The line's kind, verbatim to `GameHistory` -- presentation only, and no
   *  layer between the rules and the shell reads it as a rule. */
  readonly type?: string;
}

/**
 * A world log line as a game writes it: a bare string, or `{ text, type }` when it needs a type.
 * The same shape a table's log takes.
 */
export type WorldNarrationLine = string | { readonly text: string; readonly type?: string };

/**
 * One event with its audience already worked out.
 *
 * `seats` is the routing: the engine resolves the event's scope to the seats that should hear it,
 * and the platform sends it only to sockets attached to those seats. Seats, not player ids, because
 * only the parent knows which account sits in a seat.
 */
export interface RoutedEvent extends WorldEvent {
  readonly seats: readonly number[];
}

/**
 * What one command did.
 *
 * `dirty` is the set of partition names whose serialized form changed, as the engine reports it. An
 * empty `dirty` with non-empty `events` is legal: a command that only tells people something
 * changed nothing durable.
 */
export interface WorldCommandResult {
  readonly events: readonly RoutedEvent[];
  readonly dirty: readonly string[];
  /**
   * What the command asked the platform to wake for, through `ctx.schedule()`.
   *
   * Requests, never insertions: the parent stamps the owner from the acting player, enforces the
   * caps and inserts. Empty is the normal case.
   */
  readonly schedules: readonly ScheduleRequest[];
  /**
   * `"completed"` when this command declared the season over, absent otherwise.
   *
   * Only the game may declare a completion. Every other ending (refusal-parked, cancelled) is the
   * platform's own answer about a world that stopped.
   */
  readonly ending?: "completed";
  /**
   * The chair this dispatch freed, absent otherwise: the world's `vacate` verb succeeding for its
   * sender, or the clock's `vacateByClock` verb naming a seat. The engine has already reset the
   * seat's Player element and forgotten its holder when this is reported.
   *
   * `seat` is the world's seat number and `player` the roster key of the holder it freed. Both come
   * from the engine, never from the game. Absent also on a retry once the chair is already free, so
   * a completion driven twice frees one chair.
   *
   * A host releases the chair in the same checkpoint as the departure's last write, and discards it
   * if that checkpoint refuses.
   */
  readonly vacated?: { readonly seat: number; readonly player: string };
  /**
   * What this dispatch did to notice boxes, absent when it did nothing.
   *
   * Sends and takes in the order the handler made them. A host applies them with
   * `applyNoticeWrites`, which refuses a take or a `refuse` send to a box the walk did not declare,
   * and writes the boxes in the same transaction as this dispatch's checkpoint, so a refused
   * command sends and takes nothing.
   */
  readonly notices?: WorldNoticeWrites;
}

/**
 * The facts about a command that only the platform has.
 *
 * Handed down rather than read: the engine runs untrusted game code in a child isolate with no
 * bindings, so anything it could read for itself is either wrong or forgeable.
 */
export interface WorldCommandStamp {
  /**
   * The platform's stamped arrival instant, handed to the handler as `ctx.now`.
   *
   * Not `Date.now()` inside the isolate, which is the execution instant and diverges when the world
   * is busy, and never the client's `args`, so a player cannot name the time.
   */
  readonly now: number;
  /**
   * What the queue already holds for the acting player, and for this world.
   *
   * `ctx.schedule()` refuses against it, so a cap is hit inside the handler and the rollback leaves
   * the world unchanged. The parent still re-checks the returned requests before writing any.
   *
   * On the clock's road it is what the queue holds for the world itself: a due event's own
   * schedules are charged to the world under a reserved owner, and capped like everybody else's.
   */
  readonly allowance: ScheduleAllowance;
  /**
   * Which seats hold at least one open socket at this instant.
   *
   * Per seat, not per connection: a player with two tabs is present once. Derived by the parent per
   * command and never stored, so a world woken after parking is handed whoever is actually there.
   *
   * It does not distinguish "left" from "dropped and about to reconnect". A game that wants durable
   * consequences of leaving models them as state changed by commands. Scheduled events get it too;
   * one that runs while the world is empty gets an empty list.
   */
  readonly presence: readonly number[];
  /**
   * The acting seat's activity watermark, from before this command. See `SeatActivity` for what
   * counts.
   *
   * Null when there is no seat behind the command. On the clock's road it is the watermark of the
   * seat whose timer this is, not the charge owner, and null for an event the world armed for
   * itself.
   */
  readonly activity: SeatActivityStamp | null;
  /**
   * The chairs this dispatch's walk named: one answer per seat asked about, in the order asked.
   *
   * Empty for every seated action, since a player's road cannot declare an activity round.
   * Accumulated by the host and handed back whole on every round of the walk as well as here,
   * because the child holds no store.
   */
  readonly declaredActivity: readonly DeclaredSeatActivityStamp[];
  /**
   * The notice boxes this dispatch's walk named, answered. One per `.noticeBox()` round that named
   * a seat, in the order asked.
   */
  readonly declaredNotices: readonly DeclaredNoticeBox[];
}

/**
 * The platform facts that ride a scheduled event.
 *
 * `WorldCommandStamp` without `now`: a scheduled event's clock is its own `due`, which `onEvent`'s
 * timing already carries.
 */
export type WorldEventStamp = Omit<WorldCommandStamp, "now">;

/**
 * One partition as the checkpoint store holds it.
 *
 * `json` is opaque: whatever the engine's serializer produced. Nothing on the platform side reads
 * inside it; an engine implementation narrows it for its own use.
 */
export interface StoredPartition {
  /**
   * The id of the element this subtree hangs from. It is the platform's job
   * to record it, because the parent is outside the subtree and so is not in
   * the serialized bytes.
   */
  readonly parentId: number;
  /** The subtree, exactly as the engine's `serializePartitions` wrote it. */
  readonly json: unknown;
}

/**
 * Where partitions are read from.
 *
 * Read-only, and asynchronous because production storage is. Writing is not
 * here: the platform writes what `serializePartitions` hands it, at a
 * checkpoint, and an engine that could write behind the platform's back would
 * make the checkpoint's dirty set a lie.
 */
export interface WorldPartitionStore {
  read(name: string): Promise<StoredPartition | undefined>;
}

/**
 * Where the engine reads partitions from: a store that can also `forget` a name.
 *
 * When the engine releases a live subtree (on `evict` or a rollback), the source must stop claiming
 * it can answer for that name, or the partition becomes neither resident nor obtainable. A durable
 * store has nothing to forget and is not one of these.
 */
export interface WorldPartitionSource extends WorldPartitionStore {
  forget(name: string): void;
}

/**
 * One seat's answer out of a batched projection: the index of its body, or `refused` with what it
 * threw.
 *
 * A union so "this seat was not answered" cannot read as "answered with nothing", which would show
 * a watcher an empty world instead of telling them to ask again.
 */
export type WorldAudienceSeat =
  | {
      readonly player: string;
      readonly refused: false;
      readonly at: number;
      /**
       * This seat's own ids for the placeholders in `bodies[at]`, in order; `seatView` puts them
       * back.
       */
      readonly placeholders: readonly number[];
    }
  | { readonly player: string; readonly refused: true; readonly failure: unknown };

/**
 * What a whole audience is told, with each distinct answer said once.
 *
 * `bodies` holds each distinct view once, and each seat names which one is its own, with its own
 * placeholder ids beside it. A body carries no seat number, no viewer's player element and no
 * seat's placeholder ids, so it is a seat's view only once `seatView` has put that seat's ids back.
 * A host may encode each body once and send it to every seat naming that index.
 */
export interface WorldAudienceViews {
  /** Each distinct view, once. `WorldAudienceSeat.at` indexes this. */
  readonly bodies: readonly unknown[];
  /** One entry per player asked, in the order asked, duplicates included. */
  readonly seats: readonly WorldAudienceSeat[];
}

/**
 * A resident world engine.
 *
 * Long-lived: one instance per world per host lifetime, holding the world as live objects, with
 * every method called many times against the same instance.
 */
export interface WorldEngine {
  /**
   * Apply one player's command.
   *
   * Must not produce a snapshot or accumulate applied-action history. `stamp.now` is the platform's
   * stamped arrival instant, handed down because game code sees only execution time and the client
   * must not be able to name the time.
   */
  applyCommand(
    player: string,
    command: WorldCommand,
    stamp: WorldCommandStamp,
  ): Promise<WorldCommandResult>;

  /**
   * Admit a player to a world that is already running.
   *
   * Re-seating a player in the seat they already hold is a no-op, which is what a reconnect looks
   * like. Moving a seated player to another seat, or taking a seat another player holds, is refused
   * (`seat-conflict`). A chair is freed only by a successful dispatch of the world's `vacate` verb,
   * or the clock's `vacateByClock` verb naming it, which reports it as `vacated`.
   */
  seat(player: string, seat: number): void;

  /**
   * Which partitions are resident, and when each was last named by a command or a view.
   *
   * What `planEviction` reads. `lastUsed` is a monotonic counter rather than a clock, so two uses
   * in the same millisecond are still ordered.
   */
  residency(): readonly { readonly name: string; readonly lastUsed: number }[];

  /**
   * Release these partitions from memory.
   *
   * Safe only immediately after a checkpoint, and the caller owns that pairing: a partition evicted
   * while dirty is deleted, not spilled, and the next command adopts the last checkpointed bytes,
   * so the world silently rolls back. `planEviction` returns `blocked` so a caller can tell
   * "nothing to evict" from "checkpoint first".
   *
   * A name this engine does not hold is a no-op, not a refusal.
   */
  evict(names: readonly string[]): void;

  /**
   * Apply one scheduled event that came due.
   *
   * Receives the event's scheduled `due`, never the wall clock at execution, so a world that
   * drained late reaches the same state as one that drained on time.
   *
   * `missedCount` is non-zero only for a coalesced catch-up: how many occurrences of a recurrence
   * got no call of their own. This call is not one of them, so a handler integrates with `1 +
   * timing.missedCount`. The same timing reaches `commandNeeds`, so a `needs()` round can size a
   * catch-up.
   */
  onEvent(
    event: WorldCommand,
    timing: { readonly due: number; readonly missedCount: number },
    /** The platform facts this event runs under -- see `WorldEventStamp`. */
    stamp: WorldEventStamp,
  ): Promise<WorldCommandResult>;

  /**
   * Which partitions this player's view is about.
   *
   * Loads nothing itself: the platform reads this, loads what it names, and only then asks for the
   * projection. It may read only what an earlier round of the same declaration already loaded;
   * nothing is resident on the first round.
   *
   * Empty is a legal answer and means a view that needs nothing loaded.
   */
  viewPartitions(player: string): readonly string[];

  /**
   * What this dispatch needs before it runs: partitions, chairs and notice boxes.
   *
   * `player` is null for a scheduled event. `when` is the platform's: the declaration reads it as
   * `world.now` (a command's stamped arrival, or a scheduled event's own `due`), and on the clock's
   * road reads the whole occurrence as `world.timing`, which is `null` for a seat's command. A
   * scheduled event declared as an `arrival` is refused.
   *
   * Loads nothing itself: the platform reads this, loads what it names, and asks again. It may read
   * only what an earlier round already loaded (see `hydrate`). `answered` is what the host has
   * answered so far, in the order asked, and is subtracted as a resident partition is, so the walk
   * ends when nothing on any list is outstanding.
   */
  commandNeeds(
    player: string | null,
    command: WorldCommand,
    when: WorldDispatchWhen,
    answered: WorldWalkAnswers,
  ): WorldDispatchNeeds;

  /**
   * Adopt these partitions so the next round of a declaration can read them.
   *
   * Runs no game code and writes nothing; it changes only what is resident. A partition adopted for
   * a declaration that came to nothing is cold by `residency`'s ordering and is evicted first.
   */
  hydrate(names: readonly string[]): Promise<void>;

  /**
   * Transform one resident partition in place.
   *
   * The migration hook gets the partition's own live element and nothing else: no clock, schedule
   * or seat, because a migration is not a command.
   */
  migratePartition(name: string, transform: (element: GameElement) => void): void;

  /**
   * Read one resident partition and write nothing.
   *
   * The first pass of a bounded cross-root migration. The fold is handed the read-only projection a
   * declaration reads through, so a write is refused.
   */
  surveyPartition<TDigest>(name: string, fold: (element: GameElement) => TDigest): TDigest;

  /**
   * The original bytes of other roots, readable for exactly one call.
   *
   * For an exact join a digest cannot carry: the records travel as bytes beside the page and this
   * reads them. They are hydrated into a second, empty game, because a resident root's ids may not
   * be in one tree twice, and the reader does not outlive the call.
   */
  migrateSources<T>(
    supplied: Readonly<Record<string, StoredPartition>>,
    run: (source: (name: string) => GameElement) => T,
  ): T;

  /**
   * The migration's last phase, run once over every root.
   *
   * For an existing root whose new value is derived from another existing root. Every root is
   * resident and nothing is serialized yet, so the result does not depend on the order a host lists
   * its keys in.
   */
  migrateFinalize(run: (game: Game, partition: (name: string) => GameElement) => void): void;

  /**
   * Hand the migration's bytes to the host.
   *
   * A migration does not run through a dispatch, so nothing clears the touch-marks it leaves, and
   * without this every command after a migrated root is evicted refuses. Call it with exactly the
   * names whose serialized bytes are in the answer the host is about to write, and only after they
   * have been taken.
   */
  migrateBaseline(names: readonly string[]): void;

  /**
   * Build a partition root the store has never held.
   *
   * A host that finds no stored row for a declared partition asks here. The bundle answers an
   * element, which becomes that partition, or nothing, in which case the name is the typo the
   * `partition-missing` refusal says it is.
   *
   * Idempotent: a name already resident is answered from residency rather than rebuilt. The host
   * owns the write.
   */
  createPartition(name: string): StoredPartition | undefined;

  /**
   * What re-asking one pick still needs resident.
   *
   * `commandNeeds` for a single selection, declared with the args bound so far, so a round may name
   * a partition the empty-args offer could not. Loads nothing itself: the platform loads what it
   * names, then asks.
   */
  pickPartitions(
    player: string,
    action: string,
    selection: string,
    args: Readonly<Record<string, unknown>>,
    now: number,
  ): readonly string[];

  /**
   * That pick, re-evaluated with the args bound so far.
   *
   * A world's offer resolves only the first selection, so the panel asks for each later one when
   * the player reaches it. A read, under the same read-only facilities an offer runs under.
   */
  resolvePick(
    player: string,
    action: string,
    selection: string,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
  ): Promise<PickMetadata>;

  /**
   * What quoting this draft still needs resident.
   *
   * `pickPartitions` for the action's whole walk, because a quote reads what execute reads, which
   * is usually named by the round after the last selection.
   */
  quotePartitions(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
    now: number,
  ): readonly string[];

  /**
   * What the draft would cost, according to the game.
   *
   * Runs the action's own `.quote()` over the args drafted so far, a typed but unsubmitted number
   * included, and answers the lines to show. `null` when the draft has nothing to price yet.
   *
   * A read: nothing is dispatched or checkpointed. Advisory: the transaction still validates
   * against the world when the order arrives.
   */
  resolveQuote(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
  ): Promise<readonly string[] | null>;

  /**
   * The counter value the next element this world mints takes.
   *
   * A counter value, not an id: an id is the counter run through the world's keyed cipher, so never
   * compare it with one. It cannot be rebuilt from residency, so the host persists it in the same
   * write as the bytes it was minted for and hands it back when the world is next built.
   */
  nextElementId(): number;

  /**
   * Durable partition roots an upgrade adds.
   *
   * `existing` is every name the world already holds, which only the host knows; the bundle's hook
   * filters against it and a duplicate name is refused. Nothing is written here: the caller lands
   * these in the same write as the transformed partitions, so a migration stays all or nothing.
   */
  createMigratedPartitions(
    build: (game: Game) => Record<string, GameElement>,
    existing: readonly string[],
  ): Record<string, StoredPartition>;

  /**
   * One source root, split into itself plus the roots it answers.
   *
   * Runs per source root, on the page that holds it, with the live element, for an upgrade where
   * each owner becomes a header plus the pages its payload moves into. `existing` is every name the
   * world holds plus every name already derived on this page; a collision is refused, which also
   * refuses a host that re-sends a page it already committed.
   */
  migrateDerive(
    name: string,
    split: (element: GameElement) => Record<string, GameElement>,
    existing: readonly string[],
  ): Record<string, StoredPartition>;

  /**
   * Each player's view of the world, for a whole audience in one call.
   *
   * Returns state, never actions (those are `offersFor`). Each view may read only the partitions
   * `viewPartitions` named for that seat, which the platform has supplied before this is called;
   * anything else is absent on purpose.
   * Seats whose projection and declared partitions match share one body. A body holds no seat
   * number, viewer's player element or placeholder ids; each seat carries its own `placeholders`.
   * See `WorldAudienceViews`.
   * A seat that is not seated, or whose view throws, comes back `refused` with the thrown value,
   * and the rest of the audience is still answered.
   * Answers are in the order asked, one per entry, duplicates included.
   */
  viewsFor(players: readonly string[]): Promise<WorldAudienceViews>;

  /**
   * What this seat may do here, enumerated.
   *
   * The non-mutating half of the action protocol: this world's actions available to this seat, from
   * the same `getAvailableActions` a table uses. Enumeration walks and hydrates each action's own
   * declaration, so an action whose declaration is not a subset of the seat's view costs a
   * hydration per offer.
   *
   * Sorted by name.
   */
  offersFor(player: string, stamp: WorldOfferStamp): Promise<readonly WorldActionOffer[]>;

  /**
   * Which partitions an offer for this seat still needs, one round at a time.
   *
   * The read path's `commandNeeds`: answer, supply, ask again, until this answers nothing. `now`
   * must be `offersFor`'s own stamp, or the walk and the enumeration would disagree about what is
   * due.
   */
  offerPartitions(player: string, now: number): readonly string[];

  /**
   * Serialize exactly the named partitions.
   *
   * Called with a checkpoint's accumulated dirty set. Serializing more satisfies the type and
   * defeats the purpose; the conformance suite checks that the output shrinks with the input.
   */
  serializePartitions(dirty: readonly string[]): Promise<Record<string, string>>;
}

/**
 * The engine's platform-facing verbs, as runtime values.
 *
 * `src/contract/fingerprint.ts` classifies every name here as covered by the payload fixture or
 * not, and `engine-contract.test.ts` checks the covered ones are really called. `satisfies` makes a
 * verb missing from this list a type error.
 */
export const WORLD_ENGINE_METHODS = Object.keys({
  applyCommand: null,
  commandNeeds: null,
  createMigratedPartitions: null,
  createPartition: null,
  evict: null,
  hydrate: null,
  offerPartitions: null,
  migrateBaseline: null,
  migrateDerive: null,
  migrateFinalize: null,
  migratePartition: null,
  migrateSources: null,
  nextElementId: null,
  pickPartitions: null,
  resolvePick: null,
  quotePartitions: null,
  resolveQuote: null,
  offersFor: null,
  onEvent: null,
  residency: null,
  seat: null,
  serializePartitions: null,
  surveyPartition: null,
  viewsFor: null,
  viewPartitions: null,
} satisfies Record<keyof WorldEngine, null>) as readonly (keyof WorldEngine)[];
