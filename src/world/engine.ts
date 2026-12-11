import { cappedListCannotBeFilled } from "../engine/utils/draw-ordered-list.js";
import { resolveOptional, resolveOrderedList } from "../engine/utils/resolve-multiselect.js";
import type {
  ActionContext,
  ActionResult,
  ActionDefinition,
  ElementJSON,
  Game,
  Player,
} from "../engine/index.js";
import type { PickMetadata } from "../session/types.js";
import { buildPickMetadata, evaluatePrompt } from "../engine/element/action-metadata.js";
import { picksFromSeat, placeholderIdOf, sharePlaceholders } from "../engine/element/seat-placeholders.js";
import { PARTITION_ROOT_RULE } from "../engine/element/game.js";
import { decodeValue, encodeValue, readDynamicAttribute, savedAttributeKeys } from "../engine/element/game-element.js";
import {
  formatChoiceCandidates,
  formatElementCandidates,
  type AnnotatedCandidate,
} from "../engine/element/pick-candidates.js";
import {
  assertCandidateBudget,
  assertWorldAction,
  bindWorldFacilities,
  positionsThrough,
  type WorldActionBlock,
  type WorldActivityRound,
  type WorldClockFacilities,
  type WorldNeedsRound,
  type WorldNoticeBoxRound,
  type WorldPartitionsRound,
  type WorldRoundPosition,
} from "./action.js";
import type {
  DeclaredSeatActivity,
  DeclaredSeatActivityStamp,
  SeatActivity,
  SeatActivityStamp,
  WorldActionOffer,
  WorldDispatchNeeds,
  WorldDispatchWhen,
  WorldWalkAnswers,
  WorldCommand,
  WorldCommandResult,
  WorldCommandStamp,
  WorldEngine,
  WorldEventStamp,
  WorldNarrationLine,
  WorldOfferStamp,
  WorldAudienceViews,
  WorldPartitionSource,
  WorldAudienceSeat,
  RoutedEvent,
  StoredPartition,
} from "./contract.js";
import {
  scheduleBudget,
  WORLD_OWNER,
  type ScheduleArm,
  type ScheduleCancel,
  type ScheduleRequest,
} from "./schedule-api.js";
import { isWorldRefusal, migrationUnavailable, worldRefusal, type WorldRefusal } from "./refusals.js";
import {
  applyNoticeWrite,
  NOTICE_SCOPE,
  stampNotice,
  type WorldNoticeBox,
  type WorldNoticeWrite,
} from "./notices.js";
import { devWarn, evaluateCondition, GameElement } from "../engine/index.js";
import { acceptExecuteResult, executing, failedExecute, gameCodeThrew } from "../engine/action/action.js";
import type { AnnotatedChoice } from "../engine/action/types.js";
import { readOnlyScope } from "./readonly.js";
import { assertAnsweredAllocations, assertCreatedRoots } from "./migration.js";
import { worldBudgets, type WorldBudgets } from "./budgets.js";
import { assertMintedUnderThisKey } from "./key-check.js";
import { PlayerFacingError, StaleAllocationStampError } from "../engine/errors.js";

// One projector per call, so its reads share one identity (#1438).
type Projecting = ReturnType<typeof readOnlyScope>;

type RestoreEntry = { readonly id: number; readonly bytes: string };

type RestorePoint = ReadonlyMap<string, RestoreEntry>;

// Keyed on a pass's projected root, so memo answers die with the pass that projected it (#1584).
const passMemos = new WeakMap<object, Map<string, unknown>>();

// Reserved: every other scope names a partition, so a broadcast costs what its room costs (#58).
const WORLD_SCOPE = "world";

export function unclaimedAllocations<T>(game: Game, run: () => T): { answer: T; unclaimed: GameElement[] } {
  const before = unclaimedTopLevel(game);
  const answer = run();
  const unclaimed = [...unclaimedTopLevel(game)].filter(([id]) => !before.has(id)).map(([, element]) => element);
  return { answer, unclaimed };
}

export function namedForRefusal(elements: readonly GameElement[]): string[] {
  return elements.map((element) => `"${element.name ?? element.constructor.name}" (id ${element.id})`).sort();
}

function unclaimedTopLevel(game: Game): Map<number, GameElement> {
  const unclaimed = new Map<number, GameElement>();
  for (const child of game.children) {
    if (game.partitionRoot(child.id) === undefined) unclaimed.set(child.id, child);
  }
  return unclaimed;
}

// Order kept: it is how a bundle ranks partitions, and dispatch stamps lastUsed by walking it.
function declaredOnce(names: readonly string[]): readonly string[] {
  return [...new Set(names)];
}

// Refused: a walk driven as an arrival would size catch-up for zero folded occurrences and lose the rest (#271).
function assertClockIsTimed(action: string, seat: number | null, when: WorldDispatchWhen): void {
  if (seat !== null || when.kind === "scheduled") return;
  throw worldRefusal(
    "untimed-clock-declaration",
    `The clock's action "${action}" had its declaration driven as an arrival, with no scheduled ` +
      "occurrence. A due event's declaration is answered against the occurrence it is " +
      "running -- its own `due`, and how many occurrences were folded into it -- so drive it " +
      'with `{ kind: "scheduled", timing }`, the same timing `apply` is given.',
  );
}

function arrivalAt(now: number): WorldDispatchWhen {
  return { kind: "arrival", now };
}

function whenOf(
  timing: { readonly due: number; readonly missedCount: number } | null,
  now: number,
): WorldDispatchWhen {
  return timing === null ? arrivalAt(now) : { kind: "scheduled", timing };
}

// adoptSubtree refuses an id already in the resident tree or the pile, so rollback frees these first.
function idsIn(json: ElementJSON, into: number[] = []): number[] {
  into.push(json.id);
  for (const child of json.children ?? []) idsIn(child, into);
  return into;
}

/**
 * What a declaration can read of the world so far: `world` in a `needs` round's
 * context, and the second argument to `world.view`.
 *
 * It answers the resident root of a partition, or `undefined` while that partition
 * is absent, which on the first round is every partition. So a declaration whose
 * subject is decided by state names the index while it is absent, and the room it
 * points at once it is resident; the platform asks again with each round resident.
 *
 * It is not the whole game: what is reachable is exactly what an earlier round of
 * the same declaration asked for.
 */
export interface WorldResidency {
  /** The resident root of `name`, or `undefined` while it is still absent. */
  partition(name: string): GameElement | undefined;
}

/**
 * What a declaration may read: the resident tree, and the dispatch's clock.
 *
 * It has no `presence`, though `execute` does: what a declaration names decides
 * what is resident, and that must not depend on who happens to be connected.
 */
export interface WorldDeclarationFacilities extends WorldResidency {
  /**
   * The instant this dispatch is happening at, stamped by the platform.
   *
   * A command's stamped arrival, or a scheduled event's own `due`: the same instant
   * `execute` is given. On the offer path, the instant the offer is being made at.
   */
  readonly now: number;
  /**
   * Which occurrence of a recurrence this is, or null for a seat's own command and
   * for an offer.
   *
   * The same value `execute` reads as `world.timing`. `missedCount` is how many
   * occurrences were folded into this one without a call of their own, so a walk
   * that names a partition per occurrence names `1 + missedCount` of them.
   */
  readonly timing: { readonly due: number; readonly missedCount: number } | null;
}

/**
 * Which partitions one seat's view is about. Required of a world bundle; `() => []`
 * declares a view that needs nothing loaded.
 *
 * It is asked again with what it named resident until its answer stops changing,
 * up to a ceiling.
 */
export type WorldViewDeclaration = (
  seat: number,
  world: WorldResidency,
) => readonly string[];

export interface BoardSmithWorldEngineOptions {
  /**
   * The resident game, ALREADY in world mode and with its element classes
   * registered. Its tree may be empty: every partition is adopted from the
   * store, so a Durable Object waking with nothing but a root is the normal
   * case rather than a special one.
   */
  readonly game: Game;
  /**
   * Which seat each player id the platform will name plays, AS THE WORLD IS
   * BUILT. A persistent world's roster is not fixed at construction -- players
   * join a season that is already running -- so `seat` below adds to it.
   */
  readonly seats: ReadonlyMap<string, number>;
  /** Where partitions are read from, and told when this engine lets one go. */
  readonly store: WorldPartitionSource;
  /**
   * The world's verbs, as `worldAction()` built them.
   *
   * Registered on the game, so they are reached through `game.getAction` exactly as
   * a table's actions are. Taken as a list rather than read off the game, because a
   * game class may register a table's actions in its own constructor and those are
   * not this world's verbs. What is named here is what a seat may be offered.
   */
  readonly actions: readonly ActionDefinition[];
  /**
   * The seated verb that is a seat's own departure: the bundle's `world.vacate`.
   *
   * When a dispatch of it succeeds, the engine clears the seat and frees the chair
   * in that same dispatch. An engine built without one has no seated road to a free
   * chair.
   */
  readonly vacate?: string;
  /**
   * Which verb may finalize a vacancy from the clock, or nothing for a world that
   * declares no such road. The bundle's `world.vacateByClock`, already checked by
   * `readWorldDefinition`.
   */
  readonly vacateByClock?: string;
  /**
   * How many notices one seat's box keeps, or nothing for a world that declares no
   * notice box, where `ctx.world.notify` is refused by name. The bundle's
   * `world.notices.perSeat`, already held under the host's `maxNoticesPerSeat` by
   * `createWorld`.
   */
  readonly noticesPerSeat?: number;
  /** What one seat's view is about: the bundle's own `world.view`, asked by seat. */
  readonly view: WorldViewDeclaration;
  /**
   * The ceilings this host runs the world against. Left out, the library's defaults.
   *
   * `ctx.schedule()` refuses against these inside the handler, so a host whose own
   * queue counted with different numbers would let a command complete believing in
   * timers it will not get. Count with the same object on both sides.
   */
  readonly budgets?: WorldBudgets;
  /**
   * Build a partition root the store does not have yet: the bundle's
   * `world.createPartition`.
   *
   * Answer `undefined` for a name this world does not create, and the command meets
   * the usual missing-partition refusal. Left out, no partition is ever created on
   * first use.
   */
  readonly createPartition?: (game: Game, name: string) => GameElement | undefined;
  /**
   * The world's durable id allocation stamp, as the host last persisted it from
   * `nextElementId()`.
   *
   * Left out, this engine may not create a partition on demand: it has no way to know
   * which ids the store already owns.
   */
  readonly nextElementId?: number;
  /**
   * A second, empty game to hydrate a migration's original sources into.
   *
   * A join's originals cannot be adopted into the live tree, because one element id
   * may not be in a tree twice. Each is hydrated into this game, read through the
   * read-only projection, and dropped with it when the call ends. A reference
   * pointing out of the source subtree stays the `{ __elementId }` it was stored as.
   *
   * Left out, a migration that reads a `join` source is refused.
   */
  readonly sourceGame?: () => Game;
}

// The one place inactiveSince is computed, so no host hands down a number inconsistent with the rest.
function seatActivity(stamp: SeatActivityStamp | null): SeatActivity | null {
  if (stamp === null) return null;
  return { ...stamp, inactiveSince: stamp.at ?? stamp.since };
}

// Read by both facility builders, so an offer and a dispatch agree (#1585).
const CREDIT_CONVERSION_AVAILABLE = false;

// Thrown from both facility builders, so an offer and a dispatch never disagree about whether money moved.
function creditsUnavailable(action: string): WorldRefusal {
  return worldRefusal(
    "credit-conversion-unavailable",
    `The "${action}" action asked to convert platform credits into this game's own currency, ` +
      "which is NOT YET IMPLEMENTED. ShufflewickPub has no currency system yet, and the " +
      "exchange rate, the amount bounds and the reversal policy are all still undecided, so " +
      "there is nothing here that could have debited anybody. NOTHING WAS CHARGED and nothing " +
      "was granted: this command has been unwound and the world is exactly as it was. The " +
      "surface exists so that a game has a boundary to call rather than a payment system to " +
      "write; when the platform can answer, this call is what will start working.",
  );
}

// rules-error marks a crash in the rules so callers can tell it from a refusal (#847).
function failedResultError(action: string, result: ActionResult): Error {
  const message = result.error ?? `The "${action}" action was refused and said nothing about why.`;
  return result.rulesError === true ? worldRefusal("rules-error", message) : new Error(message);
}

// Player-facing and game-owned refusals pass through; anything else is worded as a rules error (#1492).
function declaring<T>(game: Game, action: string, read: () => T): T {
  try {
    return game.readingOnly(read);
  } catch (error) {
    // A platform-owned code the game threw itself would charge the platform's park ladder for a game bug.
    if ((isWorldRefusal(error) && error.owner === "game") || error instanceof PlayerFacingError) throw error;
    throw failedResultError(action, gameCodeThrew(action, `A .needs() round of action '${action}'`, error));
  }
}

interface WorldSeatProjection {
  readonly at: number;
  readonly seat: number;
  readonly named: readonly string[];
}

interface JudgedView {
  readonly names: readonly string[] | null;
  readonly undeclared: readonly string[];
}

export class BoardSmithWorldEngine implements WorldEngine {
  private readonly budgets: WorldBudgets;
  private readonly game: Game;
  // Mutable on purpose; see seat().
  private readonly seats: Map<string, number>;
  private readonly store: WorldPartitionSource;
  private readonly actions = new Map<string, ActionDefinition>();
  private readonly view: WorldViewDeclaration;
  private readonly vacate: string | undefined;
  private readonly vacateByClock: string | undefined;
  // What a freed chair resets to, so its next holder starts with nothing of the last one's (ShufflewickPub #813).
  private readonly freshPlayers: ReadonlyMap<number, Readonly<Record<string, unknown>>>;
  private readonly noticesPerSeat: number | undefined;

  private readonly residentIds = new Map<string, number>();
  private readonly residentNames = new Map<number, string>();
  private readonly lastUsed = new Map<string, number>();
  private readonly buildOnFirstUse: ((game: Game, name: string) => GameElement | undefined) | undefined;
  private readonly buildSourceGame: (() => Game) | undefined;
  // A counter, not a clock: two commands in one millisecond must still be ordered for eviction.
  private useClock = 0;
  // True only where a mint is not a guess: after genesis or when handed a durable stamp (#377).
  private allocationDeclared = false;

  constructor(options: BoardSmithWorldEngineOptions) {
    if (!options.game.worldMode) {
      throw worldRefusal(
        "engine-not-world-mode",
        "BoardSmithWorldEngine needs a game in world mode: construct it with " +
          "`new GameClass({ ..., worldMode: true })`. In snapshot mode an element reference serializes " +
          "as a positional branch path, which resolves to the WRONG element once a partition " +
          "is not resident.",
      );
    }
    this.game = options.game;
    this.seats = new Map(options.seats);
    const holders = new Map<number, string>();
    for (const [player, seat] of this.seats) {
      const first = holders.get(seat);
      if (first !== undefined) {
        throw worldRefusal(
          "roster-double-holder",
          `The roster this world was built from has two players holding seat ${seat}: "${first}" ` +
            `and "${player}". Both would command its holdings, so the world will not open. Remove ` +
            `one of them from the stored roster, then open the world again.`,
        );
      }
      holders.set(seat, player);
    }
    this.store = options.store;
    this.view = options.view;
    this.vacate = options.vacate;
    this.vacateByClock = options.vacateByClock;
    // Taken before any command runs: a Player is in no partition, so nothing checkpoints it.
    this.freshPlayers = new Map(this.game.players.map((player) => [player.seat, savedAttributes(player)]));
    this.noticesPerSeat = options.noticesPerSeat;
    this.budgets = options.budgets ?? worldBudgets();
    this.buildOnFirstUse = options.createPartition;
    this.buildSourceGame = options.sourceGame;
    if (options.nextElementId !== undefined) this.adoptAllocation(options.nextElementId);
    // Refused at construction: a wrong declaration is wrong for every player, not just the first to ask.
    for (const action of options.actions) {
      assertWorldAction(action);
      // A box read needs a declared box, refused once here rather than answered empty on every dispatch.
      if (
        this.noticesPerSeat === undefined &&
        action.world!.needs.some((round) => round.kind === "notices")
      ) {
        throw worldRefusal(
          "invalid-world-action",
          `The "${action.name}" action declares a seat's notice box with \`.noticeBox()\`, and ` +
            "this world declares no notice box. Add `world: { notices: { perSeat: <how many a " +
            "seat keeps> } }` to the game definition.",
        );
      }
      // Registered here so the offered actions and the game's actions are one list by construction.
      this.game.registerAction(action);
      this.actions.set(action.name, action);
    }
  }

  /**
   * Record a partition this engine built in the live game (at genesis, or when a
   * partition is created) rather than adopted from the store, and declare its root
   * to the game.
   *
   * Adoption and creation are deliberately separate paths, so a checkpoint can tell
   * a loaded partition from an invented one.
   */
  registerResident(name: string, root: GameElement): void {
    const taken = this.residentNames.get(root.id);
    if (root._t.parent !== this.game || taken !== undefined) {
      throw worldRefusal(
        "invalid-partition-root",
        taken === undefined
          ? `Partition "${name}" is not in the game's own children (it sits inside another ` +
              `element, or was removed), but ${PARTITION_ROOT_RULE} Create it with ` +
              `\`game.create(...)\`, or leave it out of the answer and let it travel inside the ` +
              `partition that holds it.`
          : `Partition "${name}" is the same element as partition "${taken}". One element can ` +
              `be one partition only; answer it under one name.`,
      );
    }
    this.game.definePartition(root.id);
    this.residentIds.set(name, root.id);
    this.residentNames.set(root.id, name);
  }

  // Built per declaration, never held: a kept accessor could reach a tree the platform has since evicted.
  private residentWorld(project: Projecting): WorldResidency {
    return {
      partition: (name) => {
        const id = this.residentIds.get(name);
        if (id === undefined) return undefined;
        // partitionRoot, not a tree walk: it answers undefined once evicted and follows re-adoption (#381).
        const root = this.game.partitionRoot(id);
        // Projected read-only: a declare-time write would land outside the handler's protections (#219).
        return root === undefined ? undefined : project(root);
      },
    };
  }

  // Separate from residentWorld because views have no stamp; a clock there would be the isolate's, the wrong one.
  private declaringWorld(when: WorldDispatchWhen, project: Projecting): WorldDeclarationFacilities {
    return when.kind === "scheduled"
      ?
        { ...this.residentWorld(project), now: when.timing.due, timing: when.timing }
      : { ...this.residentWorld(project), now: when.now, timing: null };
  }

  /**
   * See `WorldEngine.migratePartition`. The partition must already be resident, and
   * the caller serializes it afterwards.
   */
  migratePartition(name: string, transform: (element: GameElement) => void): void {
    this.answeringAllocations("partition", () => transform(this.rootOf(name)));
  }

  // Compares before and after: what this hook added and left unclaimed would never be stored (#246).
  private answeringAllocations<T>(
    hook: "partition" | "derive" | "create" | "finalize",
    run: () => T,
  ): T {
    const { answer, unclaimed } = unclaimedAllocations(this.game, run);
    assertAnsweredAllocations(hook, namedForRefusal(unclaimed));
    return answer;
  }

  /** See `WorldEngine.surveyPartition`. */
  surveyPartition<TDigest>(name: string, fold: (element: GameElement) => TDigest): TDigest {
    return fold(readOnlyScope()(this.rootOf(name)));
  }

  /**
   * See `WorldEngine.migrateSources`. Each source is hydrated when first read and at
   * most once per call, so two roots joining against one original read the same
   * element.
   */
  migrateSources<T>(
    supplied: Readonly<Record<string, StoredPartition>>,
    run: (source: (name: string) => GameElement) => T,
  ): T {
    // Both die with this call, which is what keeps a join's memory bounded.
    let sources: Game | undefined;
    const read = new Map<string, GameElement>();
    const project = readOnlyScope();
    return run((name) => {
      const already = read.get(name);
      if (already !== undefined) return already;
      const stored = supplied[name];
      if (stored === undefined) {
        // The runner checks declared names against what the host sent, so reaching here is an engine fault.
        throw migrationUnavailable(
          `This world's migration asked for the original of "${name}", which this call was ` +
            "not sent. That is a fault in the engine rather than in this world's migration: " +
            "the names a root declares are checked against the bytes the host sent before any " +
            "hook runs. Report it with this world's bundle. The world was not changed.",
        );
      }
      if (this.buildSourceGame === undefined) {
        throw migrationUnavailable(
          "This world's migration declares `join`, and this world was built without the second " +
            "game an original source is hydrated into. That is a fault in the platform rather " +
            "than in this world's migration -- `createWorld` supplies it from the bundle's own " +
            "game class. Report it with this world's bundle. The world was not changed.",
        );
      }
      sources ??= this.buildSourceGame();
      assertMintedUnderThisKey(name, stored.parentId, sources.id);
      const root = project(sources.adoptSubtree(stored.json as ElementJSON));
      read.set(name, root);
      return root;
    });
  }

  /**
   * See `WorldEngine.migrateFinalize`. A name this engine does not hold is refused as
   * `partition-not-resident`.
   */
  migrateFinalize(run: (game: Game, partition: (name: string) => GameElement) => void): void {
    this.answeringAllocations("finalize", () => run(this.game, (name) => this.rootOf(name)));
  }

  /** See `WorldEngine.migrateBaseline`. A name this engine does not hold is refused. */
  migrateBaseline(names: readonly string[]): void {
    this.game.rebaselinePartitions(names.map((name) => this.rootOf(name).id));
  }

  /** See `WorldEngine.nextElementId`. */
  nextElementId(): number {
    return this.game.worldIdAllocation();
  }

  /**
   * Take up an allocation stamp: the counter value this engine mints from next.
   *
   * Called at construction with what the host persisted, and by genesis with the
   * counter genesis left behind. Until it is called, this engine may not create a
   * partition on demand.
   */
  adoptAllocation(nextElementId: number): void {
    this.game.adoptWorldIdAllocation(nextElementId);
    this.allocationDeclared = true;
  }

  /**
   * See `WorldEngine.createPartition`. Refused as `allocation-undeclared` when no
   * allocation stamp was adopted.
   */
  createPartition(name: string): StoredPartition | undefined {
    if (!this.allocationDeclared) {
      throw worldRefusal(
        "allocation-undeclared",
        `Cannot create partition "${name}": this world's id allocation stamp was not supplied, ` +
          `so any id minted here could already belong to a stored partition that is not loaded. ` +
          `Persist the \`nextElementId\` the runner reports after genesis, after every ` +
          `partition it creates, and after EVERY CHECKPOINT (#224) -- an ordinary command ` +
          `that creates an element mints from this same counter -- and pass it as ` +
          `\`nextElementId\` when the world is next built.`,
      );
    }
    const resident = this.residentIds.get(name);
    if (resident !== undefined) {
      const root = this.game.partitionRoot(resident);
      if (root) return { parentId: this.game.id, json: root.toJSON() };
    }
    const { answer: built, unclaimed } = unclaimedAllocations(this.game, () =>
      this.buildOnFirstUse?.(this.game, name),
    );
    const strays = namedForRefusal(unclaimed.filter((element) => element !== built));
    if (strays.length > 0) {
      // Evicted so nothing unstored stays readable and the next ask builds afresh (#1477).
      for (const element of unclaimed) this.game.evictSubtree(element.id);
      const them = strays.length === 1 ? "it" : "them";
      throw worldRefusal(
        "invalid-partition-root",
        `This world's createPartition created ${strays.join(", ")} at the top level of the ` +
          `game while building partition "${name}" and did not return ${them}. Nothing stores ` +
          "an element createPartition does not return, so it would be read while this world " +
          `stays loaded and be gone after a restart. Build ${them} inside the root you return, ` +
          `or do not create ${them}.`,
      );
    }
    if (built === undefined) return undefined;
    // Created, not adopted: registered so a later command never adopts from the store what was invented here.
    this.registerResident(name, built);
    return {
      // The game root is the parent: the subtree's own bytes cannot say where it hangs.
      parentId: this.game.id,
      json: built.toJSON() as StoredPartition["json"],
    };
  }

  /** See `WorldEngine.createMigratedPartitions`. */
  createMigratedPartitions(
    build: (game: Game) => Record<string, GameElement>,
    existing: readonly string[],
  ): Record<string, StoredPartition> {
    return this.answeringAllocations("create", () => this.registerBuilt(build, existing));
  }

  /** See `WorldEngine.migrateDerive`. */
  migrateDerive(
    name: string,
    split: (element: GameElement) => Record<string, GameElement>,
    existing: readonly string[],
  ): Record<string, StoredPartition> {
    return this.answeringAllocations("derive", () =>
      this.registerBuilt(() => split(this.rootOf(name)), existing),
    );
  }

  private registerBuilt(
    build: (game: Game) => Record<string, GameElement>,
    existing: readonly string[],
  ): Record<string, StoredPartition> {
    const built = build(this.game);
    assertCreatedRoots(built, existing);
    // Null prototype: a bundle-named "__proto__" key would replace the prototype and the host would never get it.
    const created: Record<string, StoredPartition> = Object.create(null) as Record<
      string,
      StoredPartition
    >;
    for (const [name, element] of Object.entries(built)) {
      this.registerResident(name, element);
      created[name] = { parentId: this.game.id, json: element.toJSON() as StoredPartition["json"] };
    }
    return created;
  }

  async hydrate(names: readonly string[]): Promise<void> {
    // Adoption only: a second declaration round needs nothing but what is loaded to differ (#122).
    for (const name of names) await this.ensureResident(name);
  }

  async applyCommand(
    player: string,
    command: WorldCommand,
    stamp: WorldCommandStamp,
  ): Promise<WorldCommandResult> {
    const seat = this.seatFor(player);
    // A seat's args are its picks, refused as the caller's before the walk or handler sees them (#665, #1328).
    const definition = this.actionFor(command.name, seat);
    this.refuseArgs(definition, command.args, definition.selections.length);
    // The acting player is the schedule owner, so a bundle can never charge events to someone else.
    return this.dispatch(command, seat, null, { ...stamp, owner: player });
  }

  async onEvent(
    event: WorldCommand,
    timing: { readonly due: number; readonly missedCount: number },
    stamp: WorldEventStamp,
  ): Promise<WorldCommandResult> {
    // A due event takes the seat's dispatch at its due time, billed to the world; the watermark is the owner's (#383).
    return this.dispatch(event, null, timing, { ...stamp, now: timing.due, owner: WORLD_OWNER });
  }

  // The clock's own verbs and the departure are never offered: the host runs vacate when a player leaves.
  private offerable(definition: ActionDefinition): boolean {
    return definition.world?.seatless !== true && definition.name !== this.vacate;
  }

  /** See `WorldEngine.offersFor`. */
  async offersFor(player: string, stamp: WorldOfferStamp): Promise<readonly WorldActionOffer[]> {
    const seat = this.seatFor(player);
    const project = readOnlyScope();
    const acting = project(this.playerFor(seat));
    const offers: WorldActionOffer[] = [];

    for (const definition of this.actions.values()) {
      // One of two sites that read seatless; actionFor enforces it so the rule does not rest on the client (#120).
      if (!this.offerable(definition)) continue;
      const offer = await this.offerOf(definition, seat, acting, stamp, project);
      if (offer !== null) offers.push(offer);
    }
    // Sorted by name so the order is the game's fact, not Map iteration order.
    return offers.sort((left, right) => left.name.localeCompare(right.name));
  }

  /** See `WorldEngine.offerPartitions`. */
  offerPartitions(player: string, now: number): readonly string[] {
    const seat = this.seatFor(player);
    // One scope for the pass (#1516), so every action sees one projection of a root and can memoize on it.
    const project = readOnlyScope();
    const missing: string[] = [];
    for (const definition of this.actions.values()) {
      if (!this.offerable(definition)) continue;
      missing.push(...this.offerPartitionsOf(definition, seat, now, project));
    }
    return declaredOnce(missing);
  }

  // Only partitions rounds: a seat's read never names a chair (#423) and boxes are read only by dispatch (#521).
  private unmetOnASeatsRead(
    round: WorldNeedsRound,
    seat: number,
    args: Readonly<Record<string, unknown>>,
    now: number,
    action: string,
    project: Projecting,
  ): readonly string[] {
    if (round.kind !== "partitions") return [];
    return this.declareRound(round, seat, args, arrivalAt(now), action, project).filter(
      (name) => !this.residentIds.has(name),
    );
  }

  private offerPartitionsOf(
    definition: ActionDefinition,
    seat: number,
    now: number,
    project: Projecting,
  ): readonly string[] {
    // Only the first pick's place: the offer asks nothing past it (#1355).
    for (const round of definition.world!.needs) {
      if (round.before !== 0) continue;
      const unmet = this.unmetOnASeatsRead(round, seat, {}, now, definition.name, project);
      if (unmet.length > 0) return unmet;
    }
    return [];
  }

  private async offerOf(
    definition: ActionDefinition,
    seat: number,
    acting: Player,
    stamp: WorldOfferStamp,
    project: Projecting,
  ): Promise<WorldActionOffer | null> {
    const named: string[] = [];
    const facilities = this.readOnlyFacilities(definition.name, named, stamp, project);
    bindWorldFacilities(this.game, facilities);
    try {
      await this.hydrateRounds(definition, 0, seat, {}, named, arrivalAt(stamp.now), project);

      // Empty args, as a table evaluates availability, so an irrelevant verb costs one predicate.
      if (!this.conditionHolds(definition, acting, project)) return null;

      // Not isActionAvailable: it enumerates every pick against whatever is resident; later picks wait for the re-ask (#1345).
      const selections = definition.selections.map((_, index) =>
        index === 0 ? this.pickOf(definition, 0, acting, named, project) : this.pickShapeOf(definition, index, acting, project),
      );
      const satisfiable = askable(selections[0]);
      // Disabled outranks candidateless: a greyed verb stays visible, while an enabled one with no answers is dropped (#187).
      const disabled = this.game.readingOnly(() =>
        this.game.getActionDisabledReason(definition, acting, project(this.game)),
      );
      if (disabled === null && !satisfiable) return warnDropped(definition, seat);

      return this.game.readingOnly(() =>
        offerOf(definition, selections, disabled, { game: project(this.game), player: acting, args: {} }),
      );
    } finally {
      bindWorldFacilities(this.game, null);
    }
  }

  // Projected, with reach-marking off: a finder marks what it touches, a write the projection refuses (#384).
  private conditionHolds(definition: ActionDefinition, acting: Player, project: Projecting): boolean {
    return (
      !definition.condition ||
      this.game.readingOnly(() =>
        evaluateCondition(
          definition.condition!,
          { game: project(this.game), player: acting, args: {} },
          `action '${definition.name}'`,
        ),
      )
    );
  }

  /** See `WorldEngine.resolvePick`. */
  async resolvePick(
    player: string,
    action: string,
    selection: string,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
  ): Promise<PickMetadata> {
    const definition = this.offerableAction(action);
    const index = this.selectionIndex(definition, selection);
    return this.answeringRead(player, definition, index, index, args, stamp, (acting, named, draft, project) =>
      this.pickOf(definition, index, acting, named, project, draft),
    );
  }

  // One road for picks and quotes, so the two never run under different facilities (#378).
  private async answeringRead<T>(
    player: string,
    definition: ActionDefinition,
    through: number,
    boundBefore: number,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
    answer: (acting: Player, named: readonly string[], draft: Readonly<Record<string, unknown>>, project: Projecting) => T,
  ): Promise<T> {
    this.refuseArgs(definition, args, boundBefore);
    const seat = this.seatFor(player);
    const project = readOnlyScope();
    const acting = project(this.playerFor(seat));
    const named: string[] = [];
    bindWorldFacilities(this.game, this.readOnlyFacilities(definition.name, named, stamp, project));
    try {
      for (const step of positionsThrough(definition, through)) {
        await this.hydrateRounds(definition, step, seat, args, named, arrivalAt(stamp.now), project);
        // After round zero, as offerOf: a read answers only what the offer shows (#798).
        if (step === 0 && !this.conditionHolds(definition, acting, project)) {
          throw worldRefusal(
            "unknown-command",
            `"${definition.name}" is not offered to this seat right now, so there is nothing to ` +
              "pick or price for it. Refresh the offer and choose an action it lists.",
          );
        }
      }
      return answer(acting, named, this.resolveDraft(definition, args, acting, named, through, project), project);
    } finally {
      bindWorldFacilities(this.game, null);
    }
  }

  /** See `WorldEngine.resolveQuote`. */
  async resolveQuote(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
  ): Promise<readonly string[] | null> {
    const definition = this.offerableAction(action);
    const quote = this.quoteOf(definition);
    // The whole walk, execute round included: a price reads the state the purchase writes to.
    return this.answeringRead(player, definition, definition.selections.length, 0, args, stamp,
      (acting, _named, draft, project) =>
        // Read-only for the whole callback, so a quote cannot move the world it describes (#384).
        this.game.readingOnly(() =>
          quote(
            { ...draft },
            { game: project(this.game), player: acting, args: { ...draft } },
          ),
        ),
    );
  }

  // Resolved with dispatch's resolveArgs, through the projection; ids outside the read are refused as stale (#418, #1315).
  private resolveDraft(
    definition: ActionDefinition,
    args: Readonly<Record<string, unknown>>,
    acting: Player,
    named: readonly string[],
    through: number,
    project: Projecting,
  ): Readonly<Record<string, unknown>> {
    const executor = this.game.getActionExecutor();
    const reading = project(this.game);
    // The callbacks it runs read the tree, so it is a read with reach-marking off (#1203).
    return this.game.readingOnly(() =>
      // Each element pick is checked before a later pick is resolved against it (#1223).
      executor.resolveArgs(definition, picksFromSeat(this.game, definition.name, args, acting.seat), acting, reading, (selection, value, before) => {
        if (selection.type !== "element" && selection.type !== "elements") return;
        const judged = definition.selections.indexOf(selection) < through;
        this.assertOfferable(definition.name, selection.name, value, args, named,
          judged ? () => executor.getChoices(selection, acting, before, undefined, reading) : undefined);
      }),
    );
  }

  private assertOfferable(
    action: string,
    selection: string,
    value: unknown,
    answers: Readonly<Record<string, unknown>>,
    named: readonly string[],
    offered: (() => readonly AnnotatedChoice<unknown>[]) | undefined,
  ): void {
    const items = Array.isArray(value) ? value : [value];
    // Residency first, so the pick's own callbacks never run on an element outside the read.
    if (items.every((item) => item instanceof GameElement && named.includes(this.partitionOf(item)))) {
      if (offered === undefined) return;
      const ids = new Set(offered().map((choice) => (choice.value as GameElement).id));
      if (items.every((item: GameElement) => ids.has(item.id))) return;
    }
    throw worldRefusal(
      "stale-draft",
      `The draft of "${action}" answers "${selection}" with ${JSON.stringify(answers[selection])}, ` +
        "which is not one of the elements this action can offer here now. Ask for the " +
        "action's offer again and pick from it.",
    );
  }

  /** See `WorldEngine.quotePartitions`. */
  quotePartitions(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
    now: number,
  ): readonly string[] {
    const definition = this.offerableAction(action);
    this.quoteOf(definition);
    return this.unmetThrough(player, definition, definition.selections.length, 0, args, now);
  }

  // Refused, not answered empty: an empty quote would read on screen as costing nothing.
  private quoteOf(definition: ActionDefinition): NonNullable<WorldActionBlock["quote"]> {
    const quote = definition.world?.quote;
    if (quote === undefined) {
      throw worldRefusal(
        "unknown-command",
        `The "${definition.name}" action does not quote its draft, so there is no price to show ` +
          "before it is submitted. Declare one with `.quote()` on the action if its player " +
          "should see what a draft will cost.",
      );
    }
    return quote;
  }

  /** See `WorldEngine.pickPartitions`. */
  pickPartitions(
    player: string,
    action: string,
    selection: string,
    args: Readonly<Record<string, unknown>>,
    now: number,
  ): readonly string[] {
    const definition = this.offerableAction(action);
    const index = this.selectionIndex(definition, selection);
    return this.unmetThrough(player, definition, index, index, args, now);
  }

  private unmetThrough(
    player: string,
    definition: ActionDefinition,
    through: number,
    boundBefore: number,
    args: Readonly<Record<string, unknown>>,
    now: number,
  ): readonly string[] {
    this.refuseArgs(definition, args, boundBefore);
    const seat = this.seatFor(player);
    const project = readOnlyScope();
    for (const step of positionsThrough(definition, through)) {
      for (const round of definition.world!.needs) {
        if (round.before !== step) continue;
        const unmet = this.unmetOnASeatsRead(round, seat, args, now, definition.name, project);
        if (unmet.length > 0) return declaredOnce(unmet);
      }
    }
    return [];
  }

  private refuseArgs(
    definition: ActionDefinition,
    args: Readonly<Record<string, unknown>>,
    boundBefore: number,
  ): void {
    const refusal = this.game.getActionExecutor().undeclaredArgsRefusal(definition, args);
    if (refusal !== undefined) throw worldRefusal("undeclared-arg", refusal);
    // A function optional is left to the dispatch's own check, which asks it with the picks resolved.
    const missing = definition.selections
      .slice(0, boundBefore)
      .find((pick) => !pick.optional && (args[pick.name] === undefined || args[pick.name] === null));
    if (missing !== undefined) {
      throw worldRefusal("missing-pick", `Missing required selection: ${missing.name}`);
    }
  }

  private offerableAction(name: string): ActionDefinition {
    const definition = this.actions.get(name);
    if (definition === undefined || !this.offerable(definition)) {
      throw worldRefusal(
        "unknown-command",
        `This world does not offer "${name}" to a seat. It offers: ` +
          `${[...this.actions.values()]
            .filter((candidate) => this.offerable(candidate))
            .map((candidate) => `"${candidate.name}"`)
            .join(", ")}.`,
      );
    }
    return definition;
  }

  private selectionIndex(definition: ActionDefinition, selection: string): number {
    const index = definition.selections.findIndex((pick) => pick.name === selection);
    if (index === -1) {
      throw worldRefusal(
        "unknown-command",
        `The action "${definition.name}" has no selection called "${selection}". It asks: ` +
          `${definition.selections.map((pick) => `"${pick.name}"`).join(", ") || "(nothing)"}.`,
      );
    }
    return index;
  }

  // Candidates resolved here because a world's offer answers in one frame; the cap and residency check keep that cheap.
  private pickOf(
    definition: ActionDefinition,
    index: number,
    acting: Player,
    named: readonly string[],
    project: Projecting,
    args: Readonly<Record<string, unknown>> = {},
  ): PickMetadata {
    return this.game.readingOnly(() => {
      const selection = definition.selections[index]!;
      // Projected: an offer has no rollback or checkpoint, so a callback's write would reach every watcher and revert unseen (#384).
      const reading = project(this.game);
      const pick = buildPickMetadata(reading, acting, definition.name, selection, { ...args });
      // The re-ask's args leave out a skipped pick, which the metadata would read as not yet answered.
      if (pick.optionalFollowsAnswers) {
        delete pick.optionalFollowsAnswers;
        pick.optional = resolveOptional(selection, { game: reading, player: acting, args: { ...args } });
      }
      if (selection.type === "number" || selection.type === "text") return pick;

      const candidates = this.game
        .getActionExecutor()
        .getChoices(
          selection,
          acting,
          { ...args },
          definition.name,
          reading,
        ) as AnnotatedCandidate[];

      assertCandidateBudget(definition.name, selection.name, candidates.length, this.budgets, definition.world!.tooMany?.[selection.name]);

      const context = { game: reading, player: acting, args: { ...args } };
      // A world has no frame for display warnings and the console already has them, so they are dropped.
      const warnings: never[] = [];
      if (selection.type === "choice") {
        pick.choices = formatChoiceCandidates(candidates, selection, context, warnings, resolveOrderedList(selection, context));
        return pick;
      }

      // Same predicate as dispatch, so a world never offers a choice its own dispatch refuses.
      for (const candidate of candidates) {
        assertDeclared(definition.name, this.partitionOf(candidate.value as GameElement), named);
      }
      pick.validElements = formatElementCandidates(candidates, selection, context, warnings);
      return pick;
    });
  }

  // A later pick's function prompt, multiSelect and orderedList may read earlier picks, so the re-ask fills them (#1350).
  private pickShapeOf(definition: ActionDefinition, index: number, acting: Player, project: Projecting): PickMetadata {
    const selection = { ...definition.selections[index]! };
    for (const key of ["prompt", "multiSelect", "orderedList"]) {
      if (typeof Reflect.get(selection, key) === "function") Reflect.deleteProperty(selection, key);
    }
    return this.game.readingOnly(() =>
      buildPickMetadata(project(this.game), acting, definition.name, selection),
    );
  }

  // Nothing checkpoints an element outside every partition, so it can never be a candidate.
  private partitionOf(element: GameElement): string {
    // The tree's own parent link: the `parent` getter marks the partition reached, a write a read may not make (#1221).
    for (let node: GameElement | undefined = element; node; node = node._t.parent as GameElement | undefined) {
      const name = this.residentNames.get(node.id);
      if (name !== undefined) return name;
    }
    return "(no partition)";
  }

  /** See `WorldEngine.commandNeeds`. */
  commandNeeds(
    player: string | null,
    command: WorldCommand,
    when: WorldDispatchWhen,
    answered: WorldWalkAnswers,
  ): WorldDispatchNeeds {
    const seat = player === null ? null : this.seatFor(player);
    const definition = this.actionFor(command.name, seat);
    // The clock's args are the bundle's own data; only a seat's args are checked as picks (#665).
    if (seat !== null) this.refuseArgs(definition, command.args, definition.selections.length);
    assertClockIsTimed(command.name, seat, when);
    const cursor = { activity: 0, notices: 0 };
    const project = readOnlyScope();
    for (const round of definition.world!.needs) {
      if (round.kind !== "partitions") {
        const asked = this.namedSeatOf(round, seat, command.args, when, definition.name);
        if (asked === null) continue;
        const outstanding = matchAnswered(round.kind, asked, answered, cursor, definition.name);
        if (outstanding !== null) return outstanding;
        continue;
      }
      const missing = this.declareRound(round, seat, command.args, when, definition.name, project).filter(
        (name) => !this.residentIds.has(name),
      );
      if (missing.length > 0) {
        return { partitions: declaredOnce(missing), seats: [], noticeBoxes: [] };
      }
    }
    return { partitions: [], seats: [], noticeBoxes: [] };
  }

  private noteNamedSeat(
    round: WorldActivityRound | WorldNoticeBoxRound,
    seat: number | null,
    args: Readonly<Record<string, unknown>>,
    when: WorldDispatchWhen,
    action: string,
    write: WriteWalk | undefined,
  ): void {
    if (write === undefined) return;
    const into = round.kind === "activity" ? write.namedSeats : write.namedBoxes;
    const asked = this.namedSeatOf(round, seat, args, when, action);
    if (asked !== null && !into.includes(asked)) into.push(asked);
  }

  private namedSeatOf(
    round: WorldActivityRound | WorldNoticeBoxRound,
    seat: number | null,
    args: Readonly<Record<string, unknown>>,
    when: WorldDispatchWhen,
    action: string,
  ): number | null {
    return round.kind === "activity"
      ? this.declareSeatRound(round, args, when, action)
      : this.declareNoticeRound(round, seat, args, when, action);
  }

  // A seat outside this world is refused here; the host would answer an empty box for it.
  private declareNoticeRound(
    round: WorldNoticeBoxRound,
    seat: number | null,
    args: Readonly<Record<string, unknown>>,
    when: WorldDispatchWhen,
    action: string,
  ): number | null {
    const player = seat === null ? null : this.playerFor(seat);
    const project = readOnlyScope();
    const box = declaring(this.game, action, () =>
      round.box({
        game: project(this.game),
        player: player === null ? null : project(player),
        seat,
        args: args as Record<string, unknown>,
        world: this.declaringWorld(when, project),
      }),
    );
    if (box === null) return null;
    return this.declaredSeat(box, "declared the notice box of", "`.noticeBox()`", action);
  }

  private declaredSeat(seat: number, said: string, round: string, action: string): number {
    if (!Number.isInteger(seat) || seat < 1 || seat > this.game.players.length) {
      throw worldRefusal(
        "invalid-seat-declaration",
        `Action "${action}" ${said} "${String(seat)}", which is not a seat in this world. ` +
          `A ${round} round names one seat from 1 to ${this.game.players.length}, or \`null\` ` +
          "for nobody.",
      );
    }
    return seat;
  }

  // Read-only twice: the projection refuses writes, and readingOnly keeps what it looked at out of the dirty set (#219).
  private declareRound(
    round: WorldPartitionsRound,
    seat: number | null,
    args: Readonly<Record<string, unknown>>,
    when: WorldDispatchWhen,
    action: string,
    project: Projecting,
  ): readonly string[] {
    const player = seat === null ? null : this.playerFor(seat);
    return declaredOnce(
      declaring(this.game, action, () =>
        round.declare({
          game: project(this.game),
          player: player === null ? null : project(player),
          seat,
          args: args as Record<string, unknown>,
          // Indexed by name, so a declaration need not walk the tree to rediscover an id (#374).
          world: this.declaringWorld(when, project),
        }),
      ),
    );
  }

  // Refused here: the host would answer an empty row for seat 1.5, which reads as an empty chair (#423).
  private declareSeatRound(
    round: WorldActivityRound,
    args: Readonly<Record<string, unknown>>,
    when: WorldDispatchWhen,
    action: string,
  ): number | null {
    const project = readOnlyScope();
    const about = declaring(this.game, action, () =>
      round.about({
        game: project(this.game),
        seat: null,
        args: args as Record<string, unknown>,
        world: this.declaringWorld(when, project),
      }),
    );
    if (about === null) return null;
    return this.declaredSeat(about, "says it is about", "`.about()`", action);
  }

  // In order, one at a time: a later round may read what an earlier one loaded.
  private async hydrateRounds(
    definition: ActionDefinition,
    step: WorldRoundPosition,
    seat: number | null,
    args: Readonly<Record<string, unknown>>,
    named: string[],
    when: WorldDispatchWhen,
    project: Projecting,
    write?: WriteWalk,
  ): Promise<void> {
    for (const round of definition.world!.needs) {
      if (round.before !== step) continue;
      // Chair and box rounds hydrate nothing: their answers came with the stamp; this admits only what the host was asked for.
      if (round.kind !== "partitions") {
        this.noteNamedSeat(round, seat, args, when, definition.name, write);
        continue;
      }
      for (const name of this.declareRound(round, seat, args, when, definition.name, project)) {
        if (!named.includes(name)) named.push(name);
        if (!round.readOnly) write?.writable.add(name);
        await this.ensureResident(name);
      }
    }
  }

  // Both refusals live here: declaration and apply are separate calls, so a rule in only one could be skipped.
  private actionFor(name: string, seat: number | null): ActionDefinition {
    const definition = this.actions.get(name);
    if (!definition) {
      const known = [...this.actions.keys()];
      throw worldRefusal(
        "unknown-command",
        `This world has no action named "${name}". It answers to: ` +
          `${known.length > 0 ? known.join(", ") : "no actions at all"}.`,
      );
    }
    // The second of the two sites that read seatless; seat === null is the clock (#120).
    if (definition.world?.seatless === true && seat !== null) {
      throw worldRefusal(
        "clock-only-command",
        `"${name}" is this world's own clock at work, not an action you take. It runs when the ` +
          "event that was scheduled for it comes due, whether or not anybody is here to watch " +
          "it, and no player may issue it.",
      );
    }
    // Reached only by events queued before schedule() refused seated actions (#608); a due event has nobody to ask.
    if (definition.world?.seatless !== true && seat === null) {
      throw worldRefusal(
        "clock-only-command",
        `A scheduled event named "${name}", which is something a seat does rather than something ` +
          "the clock does: it acts for a player, and a due event has no player. Build the verb " +
          "the clock runs with `worldClockAction()`, or schedule one that is already seatless.",
      );
    }
    return definition;
  }

  // A real player: the game is built with playerCount = maxPlayers, so every seat has a chair in the tree.
  private playerFor(seat: number): Player {
    const player = this.game.getPlayer(seat);
    if (!player) {
      throw worldRefusal(
        "world-full",
        `This world's game holds ${this.game.players.length} seats and nothing sits at seat ` +
          `${seat}. A seat is minted by the bundle's own maxPlayers; nothing else may mint one.`,
      );
    }
    return player;
  }

  // Offers cannot schedule, complete or emit: they run per watcher per frame, and MCTS rollbacks cannot undo those.
  private readOnlyFacilities(
    action: string,
    named: readonly string[],
    stamp: WorldOfferStamp,
    project: Projecting,
  ): WorldClockFacilities {
    const refuse = (what: string): never => {
      throw worldRefusal(
        "not-in-a-world",
        `The "${action}" action called ctx.world.${what}() while the world was deciding what to ` +
          "OFFER this seat, which is a question rather than a moment. Nothing an offer does can " +
          "be checkpointed or rolled back, so a timer armed here would be armed once per " +
          `watcher. Move the ${what}() into the action's execute().`,
      );
    };
    const partition = (name: string): GameElement => {
      assertDeclared(action, name, named);
      // Projected: an offer has no rollback or checkpoint, so a write would revert at hibernation unseen (#384).
      return project(this.rootOf(name));
    };
    return {
      now: stamp.now,
      timing: null,
      presence: new Set(stamp.presence),
      activity: seatActivity(stamp.activity),
      partition,
      passMemo: <T>(name: string, key: string, compute: (root: GameElement) => T): T => {
        const root = partition(name);
        let memos = passMemos.get(root);
        if (memos === undefined) passMemos.set(root, (memos = new Map()));
        if (!memos.has(key)) memos.set(key, compute(root));
        return memos.get(key) as T;
      },
      // Refused, not absent: a rule the type merely omits is one a cast steps around.
      activityOf: (seat: number): never => {
        throw worldRefusal(
          "undeclared-activity",
          `The "${action}" action asked for seat ${seat}'s activity while the world was ` +
            "deciding what to OFFER a seat. An offer is one seat's own question and declares no " +
            "chair, so no watermark was read for it. A chair is declared with `.about()` on a " +
            "world-owned phase, and read inside that phase's execute().",
        );
      },
      convertCredits: (): never => {
        throw creditsUnavailable(action);
      },
      creditConversionAvailable: CREDIT_CONVERSION_AVAILABLE,
      // An offer frees no chair: with no checkpoint or rollback, a release here would go unrecorded (#475).
      vacate: () => refuse("vacate"),
      schedule: () => refuse("schedule"),
      cancel: () => refuse("cancel"),
      complete: () => refuse("complete"),
      emit: () => refuse("emit"),
      notify: () => refuse("notify"),
      notices: () => refuse("notices"),
      takeNotices: () => refuse("takeNotices"),
    };
  }

  viewPartitions(player: string): readonly string[] {
    return this.viewDeclaredFor(this.seatFor(player));
  }

  // Deduped: a view naming one partition twice would make the parent read and ship it twice (#263).
  private viewDeclaredFor(seat: number): readonly string[] {
    // Read-only: a view decides what to load and may not write (#295).
    return declaredOnce(this.game.readingOnly(() => this.view(seat, this.residentWorld(readOnlyScope()))));
  }

  /** See `WorldEngine.viewsFor`. */
  async viewsFor(players: readonly string[]): Promise<WorldAudienceViews> {
    const seats: WorldAudienceSeat[] = [];
    const asking: WorldSeatProjection[] = [];

    for (const player of players) {
      try {
        const seat = this.seatFor(player);
        asking.push({ at: seats.length, seat, named: await this.settleView(seat) });
        // Overwritten below, once the projections have run.
        seats.push({ player, refused: true, failure: undefined });
      } catch (error) {
        seats.push({ player, refused: true, failure: error });
      }
    }

    const sharing = shareGroups(
      this.game.projectionSignaturesFor(asking.map((asked) => asked.seat)),
      asking,
    );
    const keys = [...sharing.groups.keys()];
    const shownAs = keys.map(() => new Map<number, number>());
    const answered = projectGroups(
      keys,
      sharing.groups,
      this.game.toJSONForPlayers(keys.map((key) => sharing.groups.get(key)!.seat), shownAs),
      (state, named, group) => {
        const { state: seen, phase } = this.projectView(state, named);
        // After the prune, so a seat is given ids only for what its body holds.
        const shared = sharePlaceholders(seen, shownAs[group]!, this.game);
        return { body: { state: shared.view, phase }, cards: shared.cards };
      },
    );

    for (const [index, { at, seat }] of asking.entries()) {
      const player = seats[at]!.player;
      const answer = answered.answerOf.get(sharing.keyOf[index]!)!;
      seats[at] =
        "at" in answer
          ? { player, refused: false, at: answer.at, placeholders: answer.cards.map((card) => placeholderIdOf(card, seat)) }
          : { player, refused: true, failure: answer.failure };
    }
    return { bodies: answered.bodies, seats };
  }

  // The platform already read these bytes via viewPartitions, so this adopts from memory, never fetches.
  private async settleView(seat: number): Promise<readonly string[]> {
    const named = this.viewDeclaredFor(seat);
    for (const name of named) await this.ensureResident(name);

    // Reads count as use: a room many people watch is the last one a world should evict.
    this.useClock += 1;
    for (const name of named) this.lastUsed.set(name, this.useClock);
    return named;
  }

  // No seat argument on purpose: equal declarations give equal bytes, so a host encodes them once (#408).
  private projectView(
    state: ElementJSON,
    named: readonly string[],
  ): { state: ElementJSON; phase: Game["phase"] } {
    // Pruned to the declaration, roster dropped (#183, #181); it writes into state, so each group gets its own copy.
    const namedNames = new Set(named);
    const dropped = new Set(this.game.players.map((player) => player.id));
    for (const [name, id] of this.residentIds) {
      if (!namedNames.has(name)) dropped.add(id);
    }
    return { state: pruneRootChildren(state, dropped), phase: this.game.phase };
  }

  async serializePartitions(
    dirty: readonly string[],
  ): Promise<Record<string, string>> {
    // Null prototype: a partition named __proto__ on a plain {} hits the setter and silently drops out of the checkpoint (#190).
    const written: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const name of dirty) {
      written[name] = JSON.stringify(this.rootOf(name).toJSON());
    }
    return written;
  }

  residency(): readonly { readonly name: string; readonly lastUsed: number }[] {
    return [...this.residentIds.keys()].map((name) => ({
      name,
      // Never named since adoption: 0 makes it the coldest partition.
      lastUsed: this.lastUsed.get(name) ?? 0,
    }));
  }

  evict(names: readonly string[]): void {
    for (const name of names) {
      const id = this.residentIds.get(name);
      // Silent on a name this engine does not hold, as the interface says.
      if (id === undefined) continue;
      // Evict the tree first: dropping only the ids would leave it resident and unreachable.
      this.game.evictSubtree(id);
      this.residentIds.delete(name);
      this.residentNames.delete(id);
      this.lastUsed.delete(name);
      // The source forgets too, so the next declare asks the parent again.
      this.store.forget(name);
    }
  }

  private async dispatch(
    command: WorldCommand,
    seat: number | null,
    timing: { readonly due: number; readonly missedCount: number } | null,
    charge: WorldCommandStamp & { readonly owner: string },
  ): Promise<WorldCommandResult> {
    const definition = this.actionFor(command.name, seat);

    // Hydrated before the rollback snapshot: adopting a partition is not a change this dispatch can undo (#169).
    const named: string[] = [];
    const when = whenOf(timing, charge.now);
    // activityOf admits only the chairs this walk named, in the order the host was asked (#423).
    const namedSeats: number[] = [];
    const namedBoxes: number[] = [];
    // Only the partitions a declaration step named may be written; the rest came only from .reads() (#1334).
    const writable = new Set<string>();
    const project = readOnlyScope();
    for (const step of positionsThrough(definition, definition.selections.length)) {
      await this.hydrateRounds(
        definition,
        step,
        seat,
        command.args,
        named,
        when,
        project,
        { namedSeats, namedBoxes, writable },
      );
    }

    // One stamp per command, so ties fall to planEviction's by-name order, not argument order.
    this.useClock += 1;
    for (const name of named) this.lastUsed.set(name, this.useClock);

    // Nothing reads the message log in a world, so clearing it each dispatch stops it growing for the isolate's life (#163).
    this.game.pruneMessages({ keepLast: 0 });

    // Requests are not durable until the host writes them, so the budget counts this dispatch's own as they go.
    const budget = scheduleBudget(charge.owner, charge.allowance, this.budgets, (name) =>
      this.unschedulableAction(name),
    );

    const before = this.snapshotResident();

    // Taken once and memoised: a second take reports empty, which left minted partitions nameless (#316).
    let taken: ReadonlySet<number> | null = null;
    const touchedOnce = (): ReadonlySet<number> => {
      taken ??= this.game.takeTouchedPartitions();
      return taken;
    };

    // Per dispatch, not a field: a leaked ending, schedule or event would apply to the next move.
    const ledger: DispatchLedger = {
      completed: false,
      schedules: [],
      events: [],
      refused: null,
      vacated: null,
      notices: [],
    };
    const facilities = this.dispatchFacilities(
      command.name,
      named,
      namedSeats,
      namedBoxes,
      timing,
      charge,
      budget,
      ledger,
    );

    // Everything until the return is under the rollback, including refusals thrown after the handler (#68, #151).
    this.reachReadOnly(named, writable);
    bindWorldFacilities(this.game, facilities);
    try {
      const result =
        seat === null
          ? this.executeSeatless(definition, command.args)
          :
            // Through the engine's executor so validate and disabled apply; a direct execute would bypass them.
            this.performSeated(command.name, seat, command.args);
      if (!result.success) {
        // Rethrown so the rollback runs: a refusal must mean the world is unchanged.
        throw ledger.refused ?? failedResultError(command.name, result);
      }
      // A facility refusal the rules caught still refuses: a try/catch must not turn a platform constraint into control flow (#288).
      if (ledger.refused !== null) throw ledger.refused;
      this.claimDeparture(command.name, seat, charge.owner, ledger);

      // Each seat's view runs at most once per command, however many events it emitted.
      const views = new Map<number, JudgedView>();
      const outcome: WorldCommandResult = {
        events: [
          ...ledger.events.map((event) => ({
            ...event,
            seats: this.audienceOf(command.name, event.scope, named, views),
          })),
          ...noticeEvents(ledger.notices),
        ],
        // Taken, not read: one pass reports and re-baselines over only what this command reached (#316, #295).
        dirty: this.dirtySet(command.name, named, writable, touchedOnce()),
        schedules: ledger.schedules,
        ...outcomeOf(ledger, this.noticesPerSeat),
      };
      // Last, once nothing below can refuse: a refused dispatch frees nothing.
      this.release(ledger.vacated);
      return outcome;
    } catch (error) {
      // A refused action leaves the world unchanged, including refusals thrown after the rules succeeded (#68).
      this.rollback(before, named, touchedOnce());
      throw error;
    } finally {
      // Facilities do not outlive the dispatch, or a kept ctx.world could reach evicted trees.
      bindWorldFacilities(this.game, null);
    }
  }

  // Nothing saves a partition only .reads() named, so its bytes are always compared (#1334).
  private reachReadOnly(named: readonly string[], writable: ReadonlySet<string>): void {
    for (const name of named) {
      if (!writable.has(name)) this.game.reachPartition(this.residentIds.get(name)!);
    }
  }

  // Dirty is loaded-or-touched; a partition only .reads() named is dirty only if touched, which refuses (#1334).
  private dirtySet(
    action: string,
    named: readonly string[],
    writable: ReadonlySet<string>,
    touched: ReadonlySet<number>,
  ): string[] {
    const dirty = new Set<string>(writable);
    const readOnly = new Set(named.filter((name) => !writable.has(name)));
    for (const id of touched) {
      const name = this.residentNames.get(id);
      if (name === undefined) {
        throw worldRefusal(
          "partition-not-resident",
          `Action "${action}" moved something into or out of partition root ${id}, which this ` +
            `engine never loaded and cannot name. Every partition must reach the tree through ` +
            `the partition store, or its changes cannot be checkpointed.`,
        );
      }
      if (readOnly.has(name)) {
        throw worldRefusal(
          "read-only-write",
          `Action "${action}" changed partition "${name}", which it loads with .reads() and so ` +
            `may only read. Load it with .needs() if the action writes to it, or move the write ` +
            `to a partition it loads with .needs().`,
        );
      }
      dirty.add(name);
    }
    return [...dirty];
  }

  // Only the engine holds the bundle's actions; the parent re-plans without them (#603, #608).
  private unschedulableAction(action: string): WorldRefusal | null {
    const definition = this.actions.get(action);
    if (definition?.world?.seatless === true) return null;
    const clock = [...this.actions.values()]
      .filter((candidate) => candidate.world?.seatless === true)
      .map((candidate) => candidate.name);
    const schedulable =
      `The clock actions it can schedule are: ` +
      `${clock.length > 0 ? clock.join(", ") : "none -- build one with `worldClockAction()`"}.`;
    if (definition === undefined) {
      return worldRefusal(
        "schedule-unknown-action",
        `A schedule named the action ${JSON.stringify(action)}, and this world registers no ` +
          `action by that name. ${schedulable}`,
      );
    }
    return worldRefusal(
      "schedule-seated-action",
      `A schedule named the action ${JSON.stringify(action)}, which acts for a player, and a due ` +
        `event has no player to act for. ${schedulable}`,
    );
  }

  // Refusals are recorded before they propagate: executeAction flattens them to a string, and hosts read the code.
  private dispatchFacilities(
    action: string,
    named: readonly string[],
    namedSeats: readonly number[],
    namedBoxes: readonly number[],
    timing: { readonly due: number; readonly missedCount: number } | null,
    charge: WorldCommandStamp,
    budget: ReturnType<typeof scheduleBudget>,
    ledger: DispatchLedger,
  ): WorldClockFacilities {
    const raise = (refusal: WorldRefusal): never => {
      ledger.refused = refusal;
      throw refusal;
    };
    // Moved by applyNoticeWrite, the host's own rule, so a refuse send fails here exactly when the host's would (#521).
    const boxes = new Map<number, WorldNoticeBox>();
    const declaredBox = (seat: number): WorldNoticeBox | null => {
      if (!namedBoxes.includes(seat)) return null;
      const held = boxes.get(seat);
      if (held !== undefined) return held;
      const answered = charge.declaredNotices.find((one) => one.seat === seat);
      if (answered === undefined) return raise(noticeBoxAnsweredWrong(action, seat, null));
      boxes.set(seat, answered.box);
      return answered.box;
    };
    const readBox = (seat: number, verb: string): WorldNoticeBox =>
      declaredBox(seat) ??
      raise(
        worldRefusal(
          "undeclared-notice-box",
          `Action "${action}" called ctx.world.${verb}(${seat}), and it did not declare seat ` +
            `${seat}'s notice box. Declare it with \`.noticeBox(() => ${seat})\` (or whatever ` +
            "names that seat) before execute, and the host answers that one box -- never the " +
            "seat's partition.",
        ),
      );
    const perSeat = (): number =>
      this.noticesPerSeat ??
      raise(
        worldRefusal(
          "invalid-notice",
          `Action "${action}" sent a notice, and this world declares no notice box. Add ` +
            "`world: { notices: { perSeat: <how many a seat keeps> } }` to the game definition.",
        ),
      );
    // Two refusals: an undeclared chair is a bundle bug, an unanswered one a host bug; vacate shares this rule (#475).
    const answeredSeat = (seat: number): DeclaredSeatActivityStamp => {
      if (!namedSeats.includes(seat)) {
        return raise(
          worldRefusal(
            "undeclared-activity",
            `Action "${action}" asked for seat ${seat}'s activity, which it did not declare. ` +
              "A phase says which chair it is about with `.about()`, before it runs, and the " +
              "host answers one point read for it -- so a chair nobody named has no answer to " +
              "give.",
          ),
        );
      }
      const answered = charge.declaredActivity.find((stamp) => stamp.seat === seat);
      if (answered === undefined) {
        return raise(
          worldRefusal(
            "activity-unanswered",
            `Action "${action}" declared it was about seat ${seat}, and this host answered no ` +
              "watermark for it. The declaration walk asks for a chair and the host supplies " +
              "it before the handler runs; a handler reaching an unanswered chair means the " +
              "walk was not driven to the end.",
          ),
        );
      }
      return answered;
    };
    const partition = (name: string): GameElement => {
      const undeclared = declaredRefusal(action, name, named);
      if (undeclared !== null) raise(undeclared);
      const root = this.rootOf(name);
      // The world looked this root up, so no accessor marked it; without this the dirty comparison skips it (#295).
      this.game.reachPartition(root.id);
      return root;
    };
    return {
      now: charge.now,
      timing,
      // Built per dispatch, so nothing an action does to it outlives this dispatch (#144).
      presence: new Set(charge.presence),
      activity: seatActivity(charge.activity),
      activityOf: (seat: number): DeclaredSeatActivity => {
        const answered = answeredSeat(seat);
        return { ...answered, inactiveSince: answered.at ?? answered.since };
      },
      // The bundle names a seat, never a player: the identity comes from this roster, so it cannot free another's chair (#475).
      vacate: (seat: number): void => {
        if (this.vacateByClock === undefined) {
          raise(
            worldRefusal(
              "not-the-vacancy-verb",
              `Action "${action}" called ctx.world.vacate(), and this world declares no ` +
                "`world.vacateByClock`. A world that names no clock verb never hands a chair " +
                "on from the clock, which is an answer and not a gap -- declare " +
                "`world: { vacateByClock: \"<verb>\" }` naming the seatless verb that finishes " +
                "a teardown, or leave every chair held for as long as this world lasts.",
            ),
          );
        }
        if (action !== this.vacateByClock) {
          raise(
            worldRefusal(
              "not-the-vacancy-verb",
              `Action "${action}" called ctx.world.vacate(), and this world's vacancy verb is ` +
                `"${this.vacateByClock}". One verb frees a chair here, declared as ` +
                "`world.vacateByClock`, so that the line which hands a seat on is findable in " +
                "the bundle. Move the release into that verb and schedule it as the last rung " +
                "of this teardown.",
            ),
          );
        }
        const answered = answeredSeat(seat);
        // Already empty means a retried completion after a cold wake: the same release, not a second one.
        if (answered.tenancy === "empty") return;
        if (ledger.vacated !== null) {
          if (ledger.vacated.seat === seat) return;
          raise(
            worldRefusal(
              "vacancy-already-claimed",
              `Action "${action}" finalized seat ${ledger.vacated.seat}'s vacancy and then seat ` +
                `${seat}'s in the same dispatch. A release is one chair's own committed step: ` +
                "the host writes it beside the checkpoint that proves THAT estate is down, so a " +
                "second chair here is a teardown nothing proved. Schedule one occurrence per " +
                "chair.",
            ),
          );
        }
        const holder =
          this.holderOf(seat) ??
          raise(
            worldRefusal(
              "vacancy-unheld",
              `Action "${action}" finalized seat ${seat}'s vacancy, the host answered that the ` +
                `chair is "${answered.tenancy}", and this world seats nobody there. The roster ` +
                "comes down from the host, so the two layers disagree about who holds this " +
                "chair -- and a chair they disagree about is exactly the one that must not be " +
                "handed on.",
            ),
          );
        ledger.vacated = { seat, player: holder };
      },
      convertCredits: (): never => raise(creditsUnavailable(action)),
      creditConversionAvailable: CREDIT_CONVERSION_AVAILABLE,
      partition,
      // A dispatch never memoizes (#1584): execute changes the live root in place, so a held answer would go stale.
      passMemo: <T>(name: string, _key: string, compute: (root: GameElement) => T): T =>
        compute(partition(name)),
      emit: (scope: string, payload: unknown, narration?: WorldNarrationLine) => {
        // Held to the declaration, not residency, so what was left loaded cannot decide a refusal (#933).
        const undeclared =
          scope === WORLD_SCOPE ? null : declaredRefusal(action, scope, named, emittedIn);
        if (undeclared !== null) raise(undeclared);
        // Normalized here, with narration absent rather than undefined, since undefined keys vanish in JSON (#186).
        const line = typeof narration === "string" ? { text: narration } : narration;
        ledger.events.push({
          scope,
          payload,
          ...(line === undefined ? {} : { text: line.text }),
          ...(line?.type === undefined ? {} : { type: line.type }),
        });
      },
      schedule: (request: ScheduleArm) => {
        // Refused inside the action so the whole thing unwinds; the host still re-plans before it writes.
        const refusal = budget.admit(request);
        if (refusal !== null) raise(refusal);
        ledger.schedules.push(request);
      },
      // One ordered list: cancel-then-arm and arm-then-cancel under one key differ.
      cancel: (key: string) => {
        const request: ScheduleCancel = { cancel: key };
        const refusal = budget.admit(request);
        if (refusal !== null) raise(refusal);
        ledger.schedules.push(request);
      },
      complete: () => {
        ledger.completed = true;
      },
      notify: (seat: number, request) => {
        const limit = perSeat();
        let stamped: ReturnType<typeof stampNotice>;
        try {
          stamped = stampNotice(action, seat, request, {
            now: charge.now,
            seatCount: this.game.players.length,
            budgets: this.budgets,
          });
        } catch (error) {
          return raise(error as WorldRefusal);
        }
        const sends = ledger.notices.filter((write) => write.kind === "send").length;
        if (sends >= this.budgets.maxNoticesPerCommand) {
          raise(
            worldRefusal(
              "notice-batch-cap",
              `Action "${action}" sent more than ${this.budgets.maxNoticesPerCommand} notices, the ` +
                "most one command may send. A line for everybody who is here is " +
                '`ctx.world.emit("world", ...)`; a notice is for the seats a line must still ' +
                "reach when they come back.",
            ),
          );
        }
        const write: WorldNoticeWrite = { kind: "send", ...stamped };
        const box = declaredBox(stamped.seat);
        if (box === null) {
          // Only refuse needs the box's fill; dropOldest is evicted by the host at its write.
          if (stamped.whenFull === "refuse") {
            raise(
              worldRefusal(
                "undeclared-notice-box",
                `Action "${action}" sent seat ${stamped.seat} a notice that refuses when the box ` +
                  "is full, and did not declare that seat's notice box, so there is no way to " +
                  `know whether it is full. Declare it with \`.noticeBox(...)\` naming seat ` +
                  `${stamped.seat}, or send with \`whenFull: "dropOldest"\`.`,
              ),
            );
          }
        } else {
          try {
            boxes.set(stamped.seat, applyNoticeWrite(box, write, limit));
          } catch (error) {
            return raise(error as WorldRefusal);
          }
        }
        ledger.notices.push(write);
      },
      notices: (seat: number): WorldNoticeBox => readBox(seat, "notices"),
      takeNotices: (seat: number): WorldNoticeBox => {
        const box = readBox(seat, "takeNotices");
        const write: WorldNoticeWrite = { kind: "take", seat };
        boxes.set(seat, applyNoticeWrite(box, write, perSeat()));
        ledger.notices.push(write);
        return box;
      },
    };
  }

  // Throws from a condition, validate or choices escape performAction, so they are coded as an execute crash (#1015).
  private performSeated(
    name: string,
    seat: number,
    args: Readonly<Record<string, unknown>>,
  ): ActionResult {
    try {
      // The seat's placeholder ids read into real ones where its command enters (#715).
      return this.game.performAction(name, this.playerFor(seat), picksFromSeat(this.game, name, args, seat));
    } catch (error) {
      return failedExecute(name, error, `A rule of action '${name}' outside execute()`);
    }
  }

  // Seatless actions have no selections, and inventing a player would mask a real problem, so execute is called directly.
  private executeSeatless(
    definition: ActionDefinition,
    args: Readonly<Record<string, unknown>>,
  ): ActionResult {
    try {
      const result = executing(() =>
        definition.execute({ ...args }, {
          game: this.game,
          args: { ...args },
        } as unknown as ActionContext),
      );
      return result ? acceptExecuteResult(definition.name, result) : { success: true };
    } catch (error) {
      // The seated road's crash handling, so a clock crash is coded and worded the same (#1045).
      return failedExecute(definition.name, error);
    }
  }

  // World scope is every seat; any other scope uses the tree's own visibility, then the seat's view (#58, #717).
  private audienceOf(
    commandName: string,
    scope: string,
    declared: readonly string[],
    views: Map<number, JudgedView>,
  ): readonly number[] {
    const all = [...this.seats.values()];
    if (scope === WORLD_SCOPE) return all;

    const root = this.rootOf(scope);
    const owner = root.getEffectiveOwner();
    const sees =
      owner !== undefined
        ? (seat: number) => seat === owner.seat
        : (seat: number) => root.isVisibleTo(seat);
    return all.filter(
      (seat) => sees(seat) && this.viewTells(seat, scope, commandName, declared, views),
    );
  }

  // Judged against the declaration, not residency, so a wake or eviction cannot decide who hears (#717).
  private viewTells(
    seat: number,
    scope: string,
    commandName: string,
    declared: readonly string[],
    views: Map<number, JudgedView>,
  ): boolean {
    let view = views.get(seat);
    if (view === undefined) {
      view = this.judgeView(seat, declared);
      views.set(seat, view);
    }
    if (view.names?.includes(scope)) return true;
    if (view.undeclared.length === 0) return false;
    const reached = view.undeclared.map((name) => `"${name}"`).join(", ");
    throw worldRefusal(
      "undecided-audience",
      `Command "${commandName}" emitted an event in "${scope}", and seat ${seat}'s \`world.view\` ` +
        `could only say whether it names "${scope}" by reading ${reached}, which "${commandName}" ` +
        `did not declare. Who hears an event is judged against what the command declared, never ` +
        `against whatever else happens to be loaded. Declare ${reached} in "${commandName}", or ` +
        `narrow who can see "${scope}" in the tree (an owner, or \`addVisibleTo\`).`,
    );
  }

  private judgeView(seat: number, declared: readonly string[]): JudgedView {
    const resident = this.residentWorld(readOnlyScope());
    const undeclared: string[] = [];
    const world: WorldResidency = {
      partition: (name) => {
        if (declared.includes(name)) return resident.partition(name);
        if (!undeclared.includes(name)) undeclared.push(name);
        return undefined;
      },
    };
    try {
      return { names: this.game.readingOnly(() => this.view(seat, world)), undeclared };
    } catch {
      return { names: null, undeclared };
    }
  }

  // Snapshots every resident partition, since a handler can reach undeclared ones; the baseline strings cost nothing (#294).
  private snapshotResident(): RestorePoint {
    const before = new Map<string, RestoreEntry>();
    for (const [name, id] of this.residentIds) {
      const bytes = this.game.partitionBaseline(id);
      if (bytes === undefined) {
        throw worldRefusal(
          "partition-vanished",
          `Partition "${name}" is in this engine's residency but the engine holds no restorable ` +
            `copy of it -- it is no longer a partition root, or nothing has baselined it -- so ` +
            `there is nothing to restore it from if this command fails.`,
        );
      }
      before.set(name, { id, bytes });
    }
    return before;
  }

  // Collateral partitions are restored, not dropped, and every root leaves the tree before any returns (#294, #189).
  private rollback(
    before: RestorePoint,
    declared: readonly string[],
    touched: ReadonlySet<number>,
  ): void {
    const changed = new Set<string>(declared);
    for (const id of touched) {
      const name = this.residentNames.get(id);
      if (name !== undefined) {
        changed.add(name);
        continue;
      }
      // A root the handler minted mid-command has no name or checkpoint, so its subtree is evicted directly (#151).
      if (this.game.getElementById(id)) this.game.evictSubtree(id);
    }

    // Read off the snapshot so each name has bytes and a twice-named partition restores once (#263).
    const restoring = [...before]
      .filter(([name]) => changed.has(name))
      .map(([name, point]) => ({
        name,
        id: point.id,
        json: JSON.parse(point.bytes) as ElementJSON,
      }));

    for (const point of restoring) {
      this.game.evictSubtree(point.id);
      this.residentIds.delete(point.name);
      this.residentNames.delete(point.id);
    }

    // An element removed to the pile still clashes in adoptSubtree, so every id the restore claims is freed first (#294).
    for (const point of restoring) {
      for (const id of idsIn(point.json)) {
        if (this.game.getElementById(id)) this.game.evictSubtree(id);
      }
    }

    for (const point of restoring) {
      const root = this.game.adoptSubtree(point.json);
      this.residentIds.set(point.name, root.id);
      this.residentNames.set(root.id, point.name);
    }
  }

  private async ensureResident(name: string): Promise<void> {
    if (this.residentIds.has(name)) return;

    const stored = await this.store.read(name);
    if (!stored) {
      throw worldRefusal(
        "partition-missing",
        `This world has no partition named "${name}" in its store, so the command that needs it ` +
          `cannot run. Check the name, or write the partition before a command names it. A world ` +
          `that builds a root the first time somebody reaches for it declares ` +
          `\`world.createPartition(game, name)\` and answers an element for the names it creates.`,
      );
    }

    // Bytes minted under another key are the platform's fault, and adoptSubtree reads no parent id to catch them (#482).
    assertMintedUnderThisKey(name, stored.parentId, this.game.id);
    let root: GameElement;
    try {
      root = this.game.adoptSubtree(stored.json as ElementJSON);
    } catch (error) {
      // Coded as the platform's: an uncoded throw is charged to the game (#224).
      if (error instanceof StaleAllocationStampError) {
        throw worldRefusal("allocation-stale", error.message);
      }
      throw error;
    }
    this.residentIds.set(name, root.id);
    this.residentNames.set(root.id, name);
  }

  private rootOf(name: string): GameElement {
    const id = this.residentIds.get(name);
    if (id === undefined) {
      throw worldRefusal(
        "partition-not-resident",
        `Partition "${name}" is not resident, so there is nothing to read from it. A partition ` +
          `becomes resident when a command declares it in partitions().`,
      );
    }
    // partitionRoot, not getElementById, so per-partition lookups stay cheap (#316).
    const root = this.game.partitionRoot(id);
    if (!root) {
      throw worldRefusal(
        "partition-vanished",
        `Partition "${name}" was adopted as element ${id} but is no longer a partition root in ` +
          `this engine. Something evicted it behind this engine's back, and its changes since the ` +
          `last checkpoint are lost.`,
      );
    }
    return root;
  }

  /** See `WorldEngine.seat`. */
  seat(player: string, seat: number): void {
    const held = this.seats.get(player);
    if (held !== undefined && held !== seat) {
      // seat-conflict, not unknown-player: the player is known, and code readers must not see a move as absence (#150).
      throw worldRefusal(
        "seat-conflict",
        `"${player}" already plays seat ${held} in this world and cannot be moved to seat ` +
          `${seat}. A seat is where a player's holdings are; moving one would hand them ` +
          `somebody else's.`,
      );
    }
    const holder = this.holderOf(seat);
    if (holder !== null && holder !== player) {
      throw worldRefusal(
        "seat-conflict",
        `"${player}" cannot take seat ${seat}: "${holder}" holds seat ${seat} in this world. ` +
          `Two holders would both command its holdings, so "${holder}" must leave it first.`,
      );
    }
    this.seats.set(player, seat);
  }

  private claimDeparture(action: string, seat: number | null, owner: string, ledger: DispatchLedger): void {
    if (seat !== null && action === this.vacate) ledger.vacated = { seat, player: owner };
  }

  // Reset in place so references still resolve; forgetting the holder stops seatFor and audienceOf reaching them (#813).
  private release(vacated: { readonly seat: number; readonly player: string } | null): void {
    if (vacated === null) return;
    resetPlayer(this.playerFor(vacated.seat), this.freshPlayers.get(vacated.seat)!, this.game);
    this.seats.delete(vacated.player);
  }

  // Resolved here, not by the bundle: a game that could name a roster key could name anybody's (#475).
  private holderOf(seat: number): string | null {
    for (const [player, held] of this.seats) if (held === seat) return player;
    return null;
  }

  private seatFor(player: string): number {
    const seat = this.seats.get(player);
    if (seat === undefined) {
      // Never list the roster: the message reaches the caller, who may be anyone (#797).
      throw worldRefusal(
        "unknown-player",
        `"${player}" is not in this world. Seat the player before sending their commands.`,
      );
    }
    return seat;
  }
}

// Encoded so a later write to the player cannot reach the saved copy.
function savedAttributes(player: Player): Record<string, unknown> {
  const className = player.constructor.name;
  return Object.fromEntries(
    savedAttributeKeys(player).map((key) => [
      key,
      encodeValue(readDynamicAttribute(player, key), player._ctx, className, key),
    ]),
  );
}

// In place, so every reference to the player still resolves to the same element (#813).
function resetPlayer(player: Player, fresh: Readonly<Record<string, unknown>>, game: Game): void {
  for (const key of savedAttributeKeys(player)) {
    if (!Object.hasOwn(fresh, key)) Reflect.deleteProperty(player, key);
  }
  for (const [key, value] of Object.entries(fresh)) {
    Object.assign(player, { [key]: decodeValue(value, game) });
  }
}

// Residency is an accident of what else ran; a write outside the declaration would reach no checkpoint (#169).
function assertDeclared(command: string, name: string, declared: readonly string[]): void {
  const refusal = declaredRefusal(command, name, declared);
  if (refusal !== null) throw refusal;
}

const askedFor = (command: string, name: string): string =>
  `Action "${command}" asked for partition "${name}", which it did not declare. ` +
  `Name it in the needs() of the step that reaches it, so the host loads it before that step ` +
  `runs; an undeclared partition is not resident and would not be reported dirty either.`;

const emittedIn = (command: string, name: string): string =>
  `Action "${command}" emitted an event in "${name}", which it did not declare. An ` +
  `event's scope is "${WORLD_SCOPE}" (everybody seated here) or a partition the ` +
  "action names in needs(). Declare it there, or fix the name if it is a typo.";

function declaredRefusal(
  command: string,
  name: string,
  declared: readonly string[],
  wording: (command: string, name: string) => string = askedFor,
): WorldRefusal | null {
  if (declared.includes(name)) return null;
  return worldRefusal("undeclared-partition", wording(command, name));
}

// A null signature keys on the seat number, so a seat the engine cannot summarise shares nothing (#408).
function shareGroups(
  signatures: readonly string[] | null,
  asking: readonly WorldSeatProjection[],
): {
  readonly groups: ReadonlyMap<string, WorldSeatProjection>;
  readonly keyOf: readonly string[];
} {
  const groups = new Map<string, WorldSeatProjection>();
  const keyOf: string[] = [];
  for (const [index, asked] of asking.entries()) {
    // NUL separates the parts: partition names exclude it (partition-store.ts), so two lists cannot join into one key.
    const shows = signatures === null ? `${asked.seat}` : signatures[index]!;
    const key = `${shows}\u0000${asked.named.join("\u0000")}`;
    if (!groups.has(key)) groups.set(key, asked);
    keyOf.push(key);
  }
  return { groups, keyOf };
}

// A group shares one answer, so a body that fails fails for all its seats; the rest are still answered (#310).
function projectGroups(
  keys: readonly string[],
  groups: ReadonlyMap<string, WorldSeatProjection>,
  states: readonly ElementJSON[],
  project: (state: ElementJSON, named: readonly string[], group: number) => { body: unknown; cards: readonly GameElement[] },
): {
  readonly bodies: readonly unknown[];
  readonly answerOf: ReadonlyMap<string, { at: number; cards: readonly GameElement[] } | { failure: unknown }>;
} {
  const bodies: unknown[] = [];
  const answerOf = new Map<string, { at: number; cards: readonly GameElement[] } | { failure: unknown }>();
  for (const [index, key] of keys.entries()) {
    try {
      const { body, cards } = project(states[index]!, groups.get(key)!.named, index);
      answerOf.set(key, { at: bodies.length, cards });
      bodies.push(body);
    } catch (error) {
      answerOf.set(key, { failure: error });
    }
  }
  return { bodies, answerOf };
}

// One level suffices: every partition root and player is a direct child of the game (#795, #1170).
function pruneRootChildren(json: ElementJSON, dropped: ReadonlySet<number>): ElementJSON {
  if (dropped.size > 0) json.children = json.children?.filter((child) => !dropped.has(child.id));
  return json;
}

// Only the first pick decides: later picks are re-asked with args bound, so judging them with {} wrongly drops verbs (#270).
function askable(first: PickMetadata | undefined): boolean {
  if (first === undefined) return true;
  return Boolean(first.optional) || !candidateless(first);
}

function warnDropped(definition: ActionDefinition, seat: number): null {
  // Only multi-pick verbs warn: a one-pick verb with no candidates is ordinary, and noisy warnings get ignored.
  const first = definition.selections[0];
  if (first === undefined || definition.selections.length < 2) return null;
  devWarn(
    `world-offer-pruned:${definition.name}:${first.name}`,
    `World action '${definition.name}' was dropped from seat ${seat}'s offer: its FIRST ` +
    `question '${first.name}' has no selectable candidate (every candidate is either absent ` +
    `or disabled).\n` +
    `  A later selection is never the reason -- it is asked only once the seat reaches it, ` +
    `with the answers so far (#270, #1355).\n` +
    `  If the verb should be there, give '${first.name}' a candidate. If it should not, prefer ` +
    `.condition() / .disabled(), so the seat reads a reason instead of a missing verb.`,
  );
  return null;
}

// All candidates greyed counts as none: such an action is a button every press refuses, which disabled exists to say.
function candidateless(pick: PickMetadata): boolean {
  const candidates = pick.validElements ?? pick.choices;
  if (candidates === undefined) return false;
  return cappedListCannotBeFilled(pick.orderedList, pick.choices)
    || !candidates.some((candidate) => candidate.disabled === undefined);
}

function offerOf(
  definition: ActionDefinition,
  selections: PickMetadata[],
  disabled: string | null,
  ctx: ActionContext,
): WorldActionOffer {
  return {
    name: definition.name,
    selections,
    // Absent rather than undefined, since undefined keys vanish in JSON; quote is a flag because its lines depend on the draft (#248).
    ...sent({
      prompt: evaluatePrompt(definition.name, definition, ctx),
      help: definition.help,
      manual: definition.manual === true ? true : undefined,
      destructive: definition.destructive === true ? true : undefined,
      group: definition.group,
      order: definition.order,
      disabled: disabled ?? undefined,
      quote: definition.world?.quote === undefined ? undefined : true,
    }),
  };
}

function sent(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

// The chair rides the result so it shares the teardown's checkpoint; a release without the bytes leaves the estate standing (#475).
function outcomeOf(
  ledger: DispatchLedger,
  noticesPerSeat: number | undefined,
): Pick<WorldCommandResult, "ending" | "vacated" | "notices"> {
  return {
    ...(ledger.completed ? { ending: "completed" as const } : {}),
    ...(ledger.vacated === null ? {} : { vacated: ledger.vacated }),
    ...(ledger.notices.length === 0 || noticesPerSeat === undefined
      ? {}
      : { notices: { perSeat: noticesPerSeat, writes: [...ledger.notices] } }),
  };
}

// The nth round of a kind takes the nth answer, so a mismatched seat is refused instead of looping forever (#423, #521).
function matchAnswered(
  kind: "activity" | "notices",
  asked: number,
  answered: WorldWalkAnswers,
  cursor: { activity: number; notices: number },
  action: string,
): WorldDispatchNeeds | null {
  const already =
    kind === "activity"
      ? answered.declaredActivity[cursor.activity]
      : answered.declaredNotices[cursor.notices];
  if (already === undefined) {
    return kind === "activity"
      ? { partitions: [], seats: [asked], noticeBoxes: [] }
      : { partitions: [], seats: [], noticeBoxes: [asked] };
  }
  if (already.seat !== asked) {
    if (kind === "notices") throw noticeBoxAnsweredWrong(action, asked, already.seat);
    throw worldRefusal(
      "activity-answered-wrong",
      `Action "${action}" declared it was about seat ${asked}, and the host answered about ` +
        `seat ${already.seat}. A declared activity read is answered in the order it was asked, ` +
        "so this host and this world disagree about which chair the phase names.",
    );
  }
  cursor[kind] += 1;
  return null;
}

// Delivered like any routed event, so a connected seat hears it now and an absent one finds it in the box (#521).
function noticeEvents(writes: readonly WorldNoticeWrite[]): RoutedEvent[] {
  const events: RoutedEvent[] = [];
  for (const write of writes) {
    if (write.kind !== "send") continue;
    const { payload, text, type } = write.notice;
    events.push({
      scope: NOTICE_SCOPE,
      payload,
      ...(text === undefined ? {} : { text }),
      ...(type === undefined ? {} : { type }),
      seats: [write.seat],
    });
  }
  return events;
}

function noticeBoxAnsweredWrong(action: string, asked: number, answered: number | null) {
  return worldRefusal(
    "notice-box-answered-wrong",
    answered === null
      ? `Action "${action}" declared seat ${asked}'s notice box, and this host answered no box ` +
          "for it. The declaration walk asks for a box and the host supplies it before the " +
          "handler runs; a handler reaching an unanswered box means the walk was not driven " +
          "to the end."
      : `Action "${action}" declared seat ${asked}'s notice box, and the host answered seat ` +
          `${answered}'s. A declared box is answered in the order it was asked, so this host and ` +
          "this world disagree about which box the action names.",
  );
}

interface WriteWalk {
  readonly namedSeats: number[];
  readonly namedBoxes: number[];
  readonly writable: Set<string>;
}

interface DispatchLedger {
  completed: boolean;
  readonly schedules: ScheduleRequest[];
  // Typed off RoutedEvent so a field added to one is carried by the other.
  readonly events: Omit<RoutedEvent, "seats">[];
  // Kept so the failure path rethrows the classified refusal, not a fresh Error with only its message.
  refused: WorldRefusal | null;
  // Per dispatch: a leaked vacancy would free a chair nothing proved empty (#475).
  vacated: { readonly seat: number; readonly player: string } | null;
  readonly notices: WorldNoticeWrite[];
}
