/**
 * A RESIDENT WORLD: everything a host does to a world that is not transport.
 *
 * `boardsmith/world` says what a world IS. This says how one is DRIVEN -- the
 * declare-then-run-then-checkpoint loop, the world lock that makes it
 * single-threaded, the per-seat projection a watcher is sent, the offer walk,
 * the schedule drain, the genesis/migration a start performs, and the two
 * controls that exist because somebody is watching ("fire due events now" and
 * "wake from parked").
 *
 * ## WHY IT IS HERE AND NOT IN `boardsmith dev`
 *
 * It was in `boardsmith dev`, as private methods on `LocalWorldHost`, which
 * made it unreachable to anything without a socket. That is why no test could
 * construct or drive a world the way a host does, and why the platform's own
 * hidden-information DOM gate could not be aimed at the surface that most needs
 * it (#262). There are now two drivers of exactly this loop -- the dev host and
 * `boardsmith/testing`'s `TestWorld` -- and the projection a test scans has to
 * be the one a host SENDS, not a second implementation of it that can drift.
 *
 * ## WHAT IS STILL THE HOST'S
 *
 * Sockets, frames, who is attached, what a browser is told and in what words,
 * departure grace timers, and the seat switcher. This core answers in values
 * and raises refusals; it sends nothing and knows about no client. The three
 * facts it cannot derive arrive as callbacks: who is watching (`presence`), a
 * durable id for a scheduled event (`mintId`), and where narration and notices
 * go (`onEvents`, `onNotice`).
 *
 * ## CHECKPOINT PER COMMAND
 *
 * Every command and every drained event ends in one `writeCheckpoint`, so the
 * longest window in which work can be lost is one command. The hosting platform
 * accumulates a dirty set across a batch and writes once, because it is paying
 * for storage round trips under a world lock held against 500 sockets; a laptop
 * and a test are not, and what they need to be able to trust is that the world
 * is exactly where it was left.
 *
 * ## ONE WORLD LOCK, AS A PROMISE CHAIN
 *
 * A command arriving while a drain is running would interleave two dispatches
 * over one engine, and the engine's rollback baseline is per dispatch. Every
 * entry point goes through {@link ResidentWorld.run}, so a world is
 * single-threaded here exactly as a world lock makes it single-threaded on the
 * platform.
 *
 * ## Every public member is called through a private field
 *
 * `LocalWorldHost` and `TestWorld` call each one through a private field
 * holding this class. The pinned fallow (3.28.0) resolves that reference, so
 * no member needs a `fallow-ignore` marker; the markers an older fallow needed
 * were removed in #545.
 */
import {
  WORLD_OWNER,
  assertSeatWithinWorld,
  createWorld,
  runDueOccurrences,
  dispatchStep,
  rearmAt,
  readWorldDefinition,
  settleDeclaration,
  walkDeclaration,
  applyNoticeWrites,
  worldRefusal,
  WorldRefusal,
  assertWorldOrder,
  migratedArgs,
  planEviction,
  planMigration,
  receiptAt,
  receiptFloor,
  resolveOrder,
  type PlannedEvent,
  type RoutedEvent,
  type SeatActivityStamp,
  type ScheduleAllowance,
  type StoredPartition,
  type WorldBudgets,
  type WorldCommand,
  type WorldPresenceDeclaration,
  type WorldRunner,
  type WorldRunnerHandle,
  type WorldRunnerOptions,
  type WorldActionOffer,
  type WorldOrder,
  type WorldTiming,
  type DeclaredNoticeBox,
  type SettledNoticeBox,
  type WorldNoticeWrites,
} from "../index.js";
import type { WorldHostClock } from "./clock.js";
import type { WorldStore } from "./store.js";

// Stable across restarts, because the durable roster is looked up by this name.
export function worldSeatPlayer(seat: number): string {
  return `seat-${seat}`;
}

// The platform's retry floor, so dev retries at the pace production does (#721).
const RETRY_WAIT_MS = 40_000;

function vacancyWrite(
  vacated: { readonly seat: number; readonly player: string } | undefined,
): { vacate?: { readonly seat: number; readonly player: string } } {
  return vacated === undefined ? {} : { vacate: vacated };
}

function queueWrite(
  occurrence: { readonly event: PlannedEvent; readonly owedDue: number | null } | undefined,
  plan: { readonly events: readonly PlannedEvent[]; readonly replaced: readonly string[] },
): { settle: string[]; schedule: PlannedEvent[]; displaced: boolean } {
  if (occurrence === undefined) {
    return { settle: [...plan.replaced], schedule: [...plan.events], displaced: false };
  }
  const { event, owedDue } = occurrence;
  const displaced = plan.replaced.includes(event.id);
  const rearm = displaced || owedDue === null ? [] : [{ ...event, due: owedDue, attempts: 0 }];
  return {
    settle: [event.id, ...plan.replaced.filter((id) => id !== event.id)],
    schedule: [...rearm, ...plan.events],
    displaced,
  };
}

interface ResidentWorldOptions {
  readonly definition: WorldRunnerOptions["definition"];
  // The same seed on every wake, or randomness makes a different world each time the host rebuilds it.
  readonly seed: string;
  readonly budgets: WorldBudgets;
  readonly store: WorldStore;
  readonly clock: WorldHostClock;
  // Derived and never stored: a stored claim about who holds a socket is false after the first restart.
  readonly presence: () => readonly number[];
  readonly mintId: () => string;
  readonly onEvents?: (events: readonly RoutedEvent[]) => void;
  readonly onNotice?: (message: string) => void;
  readonly onChanged?: () => Promise<void> | void;
  readonly onVacated?: (vacancy: { readonly seat: number; readonly player: string }) => void;
}

export interface WorldMigrationOutcome {
  readonly from: number;
  readonly to: number;
  readonly partitions: number;
  readonly created: number;
  readonly events: number;
}

interface WorldSeatProjections {
  seatFor: (player: string) => { readonly view: unknown; readonly placeholders: readonly number[] };
  readonly failed: Readonly<Record<string, { code?: string; message: string }>>;
  readonly revision: number;
}

type WorldCommandOutcome =
  | {
      readonly kind: "replayed";
      readonly message?: string;
    }
  | { readonly kind: "committed"; readonly events: readonly RoutedEvent[] };

interface WorldFireOutcome {
  readonly jumpMs: number;
  readonly skewMs: number;
}

export class ResidentWorld {
  readonly #store: WorldStore;
  readonly #budgets: WorldBudgets;
  readonly #definition: WorldRunnerOptions["definition"];
  readonly #seed: string;
  readonly #clock: WorldHostClock;
  readonly #presence: () => readonly number[];
  readonly #mintId: () => string;
  readonly #onEvents: (events: readonly RoutedEvent[]) => void;
  readonly #onNotice: (message: string) => void;
  readonly #onChanged: () => Promise<void> | void;
  readonly #onVacated: (vacancy: { readonly seat: number; readonly player: string }) => void;
  readonly #presenceDeclaration: WorldPresenceDeclaration | undefined;
  readonly #joinHook: string | undefined;

  #world: WorldRunner;
  // An offset, not a fabricated tick, so a handler still receives its own due; a cache of the store's durable value (#216).
  #skewMs: number;
  // Moved by a checkpoint and by the clock's advance, never by a wake, so a page can tell if an offer is about its world (#244).
  #revision = 0;
  #closed = false;
  #refused: { label: string; retryAt: number } | undefined;
  #lock: Promise<unknown> = Promise.resolve();

  constructor(options: ResidentWorldOptions) {
    // Before anything is built, so a project with no world never gets a store opened for it.
    readWorldDefinition(options.definition);
    this.#store = options.store;
    this.#budgets = options.budgets;
    this.#definition = options.definition;
    this.#seed = options.seed;
    this.#clock = options.clock;
    this.#presence = options.presence;
    this.#mintId = options.mintId;
    this.#onEvents = options.onEvents ?? (() => {});
    this.#onNotice = options.onNotice ?? (() => {});
    this.#onChanged = options.onChanged ?? (() => {});
    this.#onVacated = options.onVacated ?? (() => {});
    this.#skewMs = this.#store.clockSkewMs();
    this.#world = this.#build();
    const declared = readWorldDefinition(options.definition);
    this.#presenceDeclaration = declared.presence;
    this.#joinHook = declared.referral?.onJoin;
  }

  get seatCount(): number {
    return this.#world.seatCount;
  }

  get revision(): number {
    return this.#revision;
  }

  get completed(): boolean {
    return this.#store.endedAt() !== undefined;
  }

  get skewMs(): number {
    return this.#skewMs;
  }

  now(): number {
    return this.#clock.now() + this.#skewMs;
  }

  residency(): readonly { readonly name: string; readonly lastUsed: number }[] {
    return this.#world.runner.residency();
  }

  async settled(): Promise<void> {
    await this.#lock.catch(() => {});
  }

  run<T>(body: () => Promise<T>): Promise<T> {
    const next = this.#lock.then(body, body);
    // Swallowed here only: the chain must survive a rejection, and the caller still gets it through next.
    this.#lock = next.catch(() => {});
    return next;
  }

  #build(): WorldRunner {
    const nextElementId = this.#store.nextElementId();
    return createWorld({
      definition: this.#definition,
      seed: this.#seed,
      elementIdKey: this.#store.elementIdKey(),
      seats: new Map(this.#store.seats().map((row) => [row.player, row.seat] as const)),
      budgets: this.#budgets,
      ...(nextElementId === undefined ? {} : { nextElementId }),
    });
  }

  #discardResident(): void {
    this.#store.discardDirty(this.#store.dirtyPartitions());
    this.#world = this.#build();
  }

  async #readPartition(name: string, message: string): Promise<StoredPartition> {
    const partition = await this.#store.read(name);
    if (partition !== undefined) return partition;
    // Only the bundle can tell a first-use root from a typo, so it is asked before the refusal (#218).
    const built = await this.#world.runner.createPartition(name);
    if (built === undefined) throw worldRefusal("partition-missing", message);
    // createOne takes the allocation stamp with the bytes, so a host cannot write a root and lose the counter that minted it (#377).
    this.#store.createOne(name, built);
    return built.partition;
  }

  #activityFor(player: string | null): SeatActivityStamp | null {
    const seat = this.#seatOf(player);
    if (seat === undefined) return null;
    // No tenancy field: resolved from a player, the chair is occupied by definition, and a constant field invites branching.
    const { seat: chair, at, since } = this.#store.activityOf(seat);
    return { seat: chair, at, since };
  }

  // A player's road only, and only past every refusal: a refused command or a late drain must not move the watermark (#383).
  #activityWrite(
    player: string | null,
    arrivedAt: number,
  ): { activity?: { seat: number; at: number } } {
    const seat = this.#seatOf(player);
    return seat === undefined ? {} : { activity: { seat, at: arrivedAt } };
  }

  #evictCold(runner: WorldRunnerHandle): void {
    const dirty = new Set(this.#store.dirtyPartitions());
    runner.evict(planEviction(runner.residency(), dirty, this.#budgets.maxResidentPartitions).evict);
  }

  #seatOf(player: string | null): number | undefined {
    if (player === null || player === WORLD_OWNER) return undefined;
    return this.#store.seats().find((record) => record.player === player)?.seat;
  }

  #allowanceFor(owner: string): ScheduleAllowance {
    const { unkeyed, keyed } = this.#store.pendingOf(owner);
    return { unkeyed, keys: [...keyed.keys()], worldPending: this.#store.pendingCount() };
  }

  async start(fixture?: string): Promise<WorldMigrationOutcome | undefined> {
    let migrated: WorldMigrationOutcome | undefined;
    await this.run(async () => {
      // A crash's leftover marks describe a live tree that died with it, and the durable bytes are already right (#730).
      this.#store.discardDirty(this.#store.dirtyPartitions());
      // Fixed before genesis, migration and any command, since activityOf refuses rather than invent an epoch (#383).
      this.#store.activitySince(this.now());
      if (!this.#store.isLaunched()) {
        await this.#store.createAll(
          await (fixture === undefined ? this.#world.runner.genesis() : this.#world.runner.fixture(fixture)),
          readWorldDefinition(this.#definition).stateVersion ?? 0,
        );
      } else if (fixture !== undefined) {
        throw worldRefusal(
          "fixture-world-launched",
          `This world has already launched, so it cannot start from fixture ${JSON.stringify(fixture)}: ` +
            "a fixture builds a new world and would not replace this one's state. Start it from an empty store.",
        );
      } else {
        // Before anything is written: an ended world is never moved onto rules that read its bytes differently (#400).
        this.#refuseNewVersionIfEnded();
        migrated = await this.#migrateIfNeeded();
      }
      this.rearm();
    });
    return migrated;
  }

  async #migrateIfNeeded(): Promise<WorldMigrationOutcome | undefined> {
    const declaration = readWorldDefinition(this.#definition);
    const plan = planMigration({
      stored: this.#store.stateVersion(),
      declared: declaration.stateVersion ?? 0,
      migration: declaration.migration,
    });
    if (plan.kind === "current") return undefined;
    if (plan.kind === "refuse") throw plan.refusal;

    const { migration, from, to } = plan;

    // Every root is adopted before any hook runs, so a cross-root derivation does not depend on read order (#379).
    const stored: Record<string, StoredPartition> = Object.create(null) as Record<
      string,
      StoredPartition
    >;
    for (const name of this.#store.partitionNames()) {
      stored[name] = await this.#readPartition(
        name,
        `Migrating this world needs partition "${name}", which its store does not have.`,
      );
    }

    const events = this.#store.pendingEvents().map((event) => ({
      ...event,
      args: migratedArgs(migration, { action: event.action, args: event.args }),
    }));

    // A hook that throws leaves the world on its old rules and roots, because nothing is written until all have run.
    const migrated = await this.#world.runner.migrateAll(stored, { from, to });

    this.#store.migrate({
      partitions: migrated.partitions,
      created: migrated,
      events,
      toStateVersion: to,
    });
    // The resident tree was hydrated from the old bytes to transform them; the next command rebuilds from what was written.
    this.#discardResident();
    return {
      from,
      to,
      partitions: Object.keys(migrated.partitions).length,
      created: Object.keys(migrated.created).length,
      events: events.length,
    };
  }

  // Refuses before anything durable is written: seats are never reused, so a refusal must burn nothing.
  seat(player: string, seat: number): boolean {
    assertSeatWithinWorld(player, seat, this.#world.seatCount);
    const assigned = this.#seatOf(player) !== seat;
    this.#world.runner.seat(player, seat);
    this.#store.seat(player, seat, this.now());
    return assigned;
  }

  async viewsFor(players: readonly string[]): Promise<WorldSeatProjections> {
    const runner = this.#world.runner;
    let declined: Record<string, { code?: string; message: string }> = {};
    await settleDeclaration(
      async (supplied) => {
        const declared = await runner.declareViews(players, supplied);
        declined = { ...declared.refused };
        return declared.needs;
      },
      (name) =>
        this.#readPartition(
          name,
          `A view of this world is about partition "${name}", which this world's store does not ` +
            "have. The bundle's `world.view` names it; either the name is wrong or the " +
            "partition was never created.",
        ),
      "This world's `world.view` declaration",
    );
    const projecting = players.filter((player) => declined[player] === undefined);
    // Taken once under the lock, so the state frame and the offers carry the same revision (#244).
    const revision = this.#revision;
    const { bodies, of, refused } = await runner.viewsFor(projecting);
    return {
      seatFor: (player: string) => {
        const held = of[player];
        return held === undefined ? { view: null, placeholders: [] } : { view: bodies[held.at], placeholders: held.placeholders };
      },
      failed: { ...declined, ...refused },
      revision,
    };
  }

  async offersFor(player: string): Promise<readonly WorldActionOffer[]> {
    const runner = this.#world.runner;
    await walkDeclaration(
      async (supplied) => ({
        partitions: (await runner.declareOffers(player, supplied, this.now())).needs,
        // Empty by the engine's rule: a seated action may not declare an activity round (ShufflewickPub #423).
        seats: [],
        noticeBoxes: [],
      }),
      (name) =>
        this.#readPartition(
          name,
          `An action offered to ${player} needs partition "${name}", which this world's ` +
            "store does not have. The action's `needs` names it; either the name is wrong or " +
            "the partition was never created.",
        ),
      (chair) => Promise.resolve(this.#store.activityOf(chair)),
      (seat) => Promise.resolve({ seat, box: this.#store.noticeBox(seat) }),
    );
    return runner.offersFor(player, {
      now: this.now(),
      presence: this.#presence(),
      activity: this.#activityFor(player),
    });
  }

  async resolvePick(
    player: string,
    action: string,
    selection: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<WorldActionOffer["selections"][number]> {
    const runner = this.#world.runner;
    const now = this.now();
    await settleDeclaration(
      async (supplied) =>
        (await runner.declarePick(player, action, selection, args, now, supplied)).needs,
      (name) =>
        this.#readPartition(
          name,
          `Re-asking "${selection}" needs partition "${name}", which this world's store does ` +
            "not have. The action's own declaration names it; either the name is wrong or the " +
            "partition was never created.",
        ),
      `The "${action}" action's declaration`,
    );
    return runner.resolvePick(player, action, selection, args, {
      now,
      presence: this.#presence(),
      activity: this.#activityFor(player),
    });
  }

  async quote(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<readonly string[] | null> {
    const runner = this.#world.runner;
    const now = this.now();
    await settleDeclaration(
      async (supplied) => (await runner.declareQuote(player, action, args, now, supplied)).needs,
      (name) =>
        this.#readPartition(
          name,
          `Pricing "${action}" needs partition "${name}", which this world's store does not ` +
            "have. The action's own declaration names it; either the name is wrong or the " +
            "partition was never created.",
        ),
      `The "${action}" action's declaration`,
    );
    return runner.resolveQuote(player, action, args, {
      now,
      presence: this.#presence(),
      activity: this.#activityFor(player),
    });
  }

  async command(request: {
    player: string;
    order: WorldOrder;
    action: string;
    args?: Record<string, unknown>;
  }): Promise<WorldCommandOutcome> {
    const { player, order, action } = request;
    const args = request.args ?? {};
    assertWorldOrder(order);
    this.#refuseIfEnded();
    const decision = resolveOrder({
      order,
      receipt: this.#store.receipt(player, order.id),
      floorAt: this.#store.receiptFloorAt(),
    });
    if (decision.kind === "unanswerable") throw decision.refusal;
    if (decision.kind === "replay") {
      return {
        kind: "replayed",
        ...(decision.receipt.message === undefined ? {} : { message: decision.receipt.message }),
      };
    }
    // Read once, so a long catch-up cannot move the instant the command claims to have arrived at.
    const arrivedAt = this.now();
    try {
      // After the receipt check, so a replay never runs the clock; a world still behind refuses before dispatch (ShufflewickPub #395).
      if (await this.#catchUpBefore(arrivedAt)) {
        throw worldRefusal(
          "world-catching-up",
          this.#refused === undefined
            ? "This world is still catching up on events that were due before your command " +
                "arrived, and its rules say a command must not overtake them. Nothing was changed. " +
                "Send it again in a moment -- it will run exactly once when the world is level."
            : `This world is waiting on its scheduled event "${this.#refused.label}", which could ` +
                "not run and is still queued, and its rules say a command must not overtake it. " +
                "Nothing was changed and your command was not kept. The world keeps retrying that " +
                "event; send your command again once it has gone through, and it will run exactly once.",
        );
      }
      this.#refuseIfEnded();
      const { events } = await this.#dispatch({
        player,
        command: { name: action, args },
        timing: null,
        arrivedAt,
        receipt: { order, player },
      });
      return { kind: "committed", events };
    } finally {
      // In a finally: a refused command may still have drained a catch-up on the way in (#262).
      this.rearm();
    }
  }

  // Re-armed here too: a clock-issued verb like onArrive can schedule (#327).
  async clockCommand(name: string, args: Record<string, unknown>): Promise<void> {
    if (this.completed) return;
    const now = this.now();
    try {
      const { events } = await this.#dispatch({
        player: null,
        command: { name, args },
        timing: { due: now, missedCount: 0 },
        arrivedAt: now,
      });
      this.#onEvents(events);
    } finally {
      this.rearm();
    }
  }

  get presenceHooks(): WorldPresenceDeclaration | undefined {
    return this.#presenceDeclaration;
  }

  get joinHook(): string | undefined {
    return this.#joinHook;
  }

  async #dispatch(request: {
    player: string | null;
    command: WorldCommand;
    timing: WorldTiming;
    arrivedAt: number;
    occurrence?: { readonly event: PlannedEvent; readonly owedDue: number | null };
    receipt?: { readonly order: WorldOrder; readonly player: string };
    about?: string;
  }): Promise<{ readonly events: readonly RoutedEvent[]; readonly displaced: boolean }> {
    const { player, command, timing, arrivedAt } = request;
    const runner = this.#world.runner;

    let applied = false;
    const { result, answers: walked, plan } = await dispatchStep(
      { player, command, timing, arrivedAt },
      {
        declare: (supplied, when, declared) =>
          runner.declare(command, player, supplied, when, declared),
        readPartition: (name) =>
          this.#readPartition(
            name,
            `Action "${command.name}" needs partition "${name}", which this world's store does not have.`,
          ),
        readActivity: (seat) => Promise.resolve(this.#store.activityOf(seat)),
        readNoticeBox: (seat) => Promise.resolve({ seat, box: this.#store.noticeBox(seat) }),
        allowance: (asking) => Promise.resolve(this.#allowanceFor(asking)),
        apply: async ({ allowance, answers }) => {
          const applying = await runner.apply({
            player,
            command,
            timing,
            arrivedAt,
            allowance,
            presence: this.#presence(),
            activity: this.#activityFor(request.about ?? player),
            ...answers,
          });
          applied = true;
          return applying;
        },
        planning: (owner) => {
          let keyed: ReadonlyMap<string, string> | undefined;
          return Promise.resolve({
            nextSeq: this.#store.nextSeq(),
            mintId: this.#mintId,
            replaces: (key: string) => (keyed ??= this.#store.pendingOf(owner).keyed).get(key),
          });
        },
      },
      this.#budgets,
    ).catch((error: unknown) => {
      // The engine already changed and may have freed a chair, so the resident world is discarded (ShufflewickPub #813).
      if (!applied) throw error;
      this.#discardResident();
      throw rolledBack(error, command.name);
    });

    const { settle, schedule, displaced } = queueWrite(request.occurrence, plan);

    // Recorded before the checkpoint, so a restart that finds dirt is told the truth.
    this.#store.recordDirty(result.dirty);
    const dirty = this.#store.dirtyPartitions();
    // One reading for the receipt and the floor: from two, a receipt raised to the floor lands below it and is swept (#793).
    const wallNow = this.#clock.now();
    try {
      await this.#store.writeCheckpoint(await runner.serialize(dirty), {
        // Settled and armed in the same write as the effects, or a crash replays a handler or leaves a rolled-back command's timers.
        settle,
        schedule,
        ...(request.receipt === undefined
          ? {}
          : {
              receipt: {
                orderId: request.receipt.order.id,
                player: request.receipt.player,
                at: receiptAt(request.receipt.order, wallNow, this.#budgets),
              },
            }),
        // Wall clock, not world time: orders are stamped by the page's clock, which has no skew (#722).
        receiptFloorAt: receiptFloor(wallNow, this.#budgets, this.#store.receiptFloorAt()),
        ...this.#activityWrite(player, arrivedAt),
        ...vacancyWrite(result.vacated),
        ...(await this.#noticeWrite(result.notices, walked.declaredNotices)),
        ...(result.ending === "completed" ? { endedAt: arrivedAt } : {}),
      });
      // After the write: a refused checkpoint is a command that did not happen.
      this.#revision += 1;
      if (result.vacated !== undefined) this.#onVacated(result.vacated);
      this.#evictCold(runner);
    } catch (error) {
      // The write refused, so the durable world is the truth; discard the runner, as the platform discards its child isolate.
      this.#discardResident();
      throw rolledBack(error, command.name);
    }
    return { events: result.events, displaced };
  }

  async #noticeWrite(
    notices: WorldNoticeWrites | undefined,
    declaredNotices: readonly DeclaredNoticeBox[],
  ): Promise<{ notices?: readonly SettledNoticeBox[] }> {
    if (notices === undefined) return {};
    return {
      notices: await applyNoticeWrites(notices, (seat) => this.#store.noticeBox(seat), {
        seatCount: this.#world.seatCount,
        budgets: this.#budgets,
        declaredNotices,
      }),
    };
  }

  rearm(): void {
    if (this.#closed) return;
    const at = this.nextWakeAt();
    this.#clock.arm(at === null ? null : at - this.now(), () => {
      void this.run(async () => {
        await this.#drain();
        await this.#onChanged();
      });
    });
  }

  nextWakeAt(): number | null {
    const now = this.now();
    const earliest = this.#store.earliestEvent();
    if (earliest === undefined || earliest.due > now) {
      return rearmAt(earliest === undefined ? [] : [earliest], now);
    }
    // Overdue work may wait for a retry, and a timer due before that retry still fires on time.
    const upcoming = this.#store.earliestEvent(now);
    return rearmAt(upcoming === undefined ? [earliest] : [earliest, upcoming], now, this.#refused?.retryAt);
  }

  // One batch, not a loop, so being behind costs latency and a zero-delay re-arm makes a busy host, not a wedged one.
  async #drain(): Promise<void> {
    this.#refused = undefined;
    await this.#drainBatch(this.now(), new Set());
    this.rearm();
  }

  // The queue is re-read before every entry, since each checkpoint can insert, cancel or displace earlier events (#280).
  async #drainBatch(now: number, spent: Set<string>): Promise<number> {
    let ran = 0;
    // A refused event stays queued, so spent stops a re-read handing back the same refusal; shared across catch-up rounds (#793).
    for (let taken = 0; taken < this.#budgets.drainBatch; taken++) {
      // Re-asked before every event: the previous one may have ended the world (#395).
      if (this.completed) break;
      const event = this.#store.nextDue(now, spent);
      if (event === undefined) break;
      spent.add(event.id);
      ran += await this.#runQueued(event, now);
    }
    return ran;
  }

  async #runQueued(event: PlannedEvent, now: number): Promise<number> {
    const outcome = await runDueOccurrences(event, now, this.#budgets, async (timing, owedDue) => {
      const { events, displaced } = await this.#dispatch({
        player: null,
        command: { name: event.action, args: event.args },
        timing,
        // Its now is its due, never the wall clock, so a late drain produces the state a punctual one would.
        arrivedAt: timing.due,
        about: event.owner,
        // Settled and re-armed with every occurrence (#538), unless the handler upserted or cancelled its own key (#583).
        occurrence: { event, owedDue },
      });
      this.#onEvents(events);
      return { ended: this.completed, displaced };
    });
    if (outcome.kind === "refused") {
      const prompt = readWorldDefinition(this.#definition).actions.find((one) => one.name === event.action)?.prompt;
      const label = typeof prompt === "string" ? prompt : event.action;
      this.#refused = { label, retryAt: this.now() + RETRY_WAIT_MS };
      // Left queued where the last occurrence re-armed it; dropping it silently is how a world stops ticking with nobody told.
      this.#onNotice(
        `The scheduled action "${event.action}" refused, and stays queued: ${messageOf(outcome.error)}`,
      );
    }
    return outcome.ran;
  }

  // Still behind means the command is refused, not applied over the backlog; a durable order makes retrying safe (#380, #395).
  async #catchUpBefore(arrivedAt: number): Promise<boolean> {
    if ((readWorldDefinition(this.#definition).ordering ?? "arrival") !== "chronological") {
      return false;
    }
    this.#refused = undefined;
    const spent = new Set<string>();
    for (let round = 0; round < this.#budgets.catchUpRounds; round++) {
      if (!this.#anythingDueAt(arrivedAt)) return false;
      // A batch that ran nothing will run nothing next round either, so stop rather than spin.
      if ((await this.#drainBatch(arrivedAt, spent)) === 0) return true;
      // The lock stays held, but the runtime gets a turn so a loaded host stays answerable.
      await this.#clock.yieldTurn();
    }
    return this.#anythingDueAt(arrivedAt);
  }

  #anythingDueAt(instant: number): boolean {
    return this.#store.nextDue(instant, new Set()) !== undefined;
  }

  async fireDue(): Promise<WorldFireOutcome | null> {
    const earliest = this.#store.earliestEvent();
    if (earliest === undefined) return null;
    const jumpMs = Math.max(0, earliest.due - this.now());
    // The advance is durable before the drain, or a crash leaves state settled in a future the next host does not know.
    this.#skewMs = this.#store.advanceClock(jumpMs);
    // now is an input to offersFor, so moving the clock moves the revision (#244).
    if (jumpMs > 0) this.#revision += 1;
    await this.#drain();
    return { jumpMs, skewMs: this.#skewMs };
  }

  // Rebuilds from the store with nothing reused, which is what surfaces unadopted ids and misgrafted partitions; dirty is written first.
  async wake(): Promise<number> {
    const dirty = this.#store.dirtyPartitions();
    if (dirty.length > 0) {
      await this.#store.writeCheckpoint(await this.#world.runner.serialize(dirty));
    }
    const dropped = this.#world.runner.residency().length;
    this.#world = this.#build();
    return dropped;
  }

  async close(): Promise<void> {
    await this.settled();
    this.#closed = true;
    this.#clock.arm(null, () => {});
    try {
      const dirty = this.#store.dirtyPartitions();
      if (dirty.length > 0) {
        await this.#store.writeCheckpoint(await this.#world.runner.serialize(dirty));
      }
    } finally {
      this.#store.close();
    }
  }

  // The platform never upgrades a finished season, and a host here has only the new rules, so it refuses (#400).
  #refuseNewVersionIfEnded(): void {
    if (!this.completed) return;
    const stored = this.#store.stateVersion();
    const declared = readWorldDefinition(this.#definition).stateVersion ?? 0;
    if (stored === declared) return;
    throw worldRefusal(
      "world-ended",
      "This world's season has already ended, so there are no rules left for it to run. " +
        "A finished season keeps the version it played on. " +
        `It ended under state version ${stored} and these rules declare ${declared}, and an ` +
        "ended world is never migrated. Run `boardsmith dev --reset` to start a new season on " +
        `these rules, or run the rules it ended on (state version ${stored}) to look at the ` +
        "finished one.",
    );
  }

  #refuseIfEnded(): void {
    if (!this.completed) return;
    throw worldRefusal(
      "world-ended",
      "This world's season has ended, so it no longer answers commands.",
    );
  }

  get closed(): boolean {
    return this.#closed;
  }
}

// Any thrown text passes through: only boardsmith dev and TestWorld drive a resident world, so the reader is the author (#1045).
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rolledBack(error: unknown, command: string): Error {
  const message =
    `${messageOf(error)} Command "${command}" ran and was then rolled back, because the world ` +
    "could not be made durable -- nothing it changed survives, and sending it again is safe.";
  return error instanceof WorldRefusal
    ? worldRefusal(error.code, message)
    : Object.assign(new Error(message), { name: error instanceof Error ? error.name : "Error" });
}
