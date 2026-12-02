// Checked when the world is read: the first moment anything can see inside a bundle's compiled rules.
import { DEFAULT_COLOR_PALETTE, Game, WORLD_PARTITION_ID_FLOOR } from "../engine/index.js";
import type { ElementJSON, GameElement } from "../engine/index.js";
import { constructGame } from "../engine/element/game.js";
import { worldElementIds, type WorldElementIds } from "../engine/element/element-ids.js";
import { BoardSmithWorldEngine, namedForRefusal, unclaimedAllocations } from "./engine.js";
import type { WorldViewDeclaration } from "./engine.js";
import type { ActionDefinition } from "../engine/index.js";
import { createInlinedPartitionStore, createWorldRunner } from "./runner.js";
import type { InlinedPartitionStore, WorldRunnerHandle } from "./runner.js";
import type { StoredPartition } from "./contract.js";
import { unknownWorldFixture, worldRefusal } from "./refusals.js";
import { assertMintedUnderThisKey } from "./key-check.js";
import { assertWorldMigration, type WorldMigration } from "./migration.js";
import { worldBudgets, type WorldBudgets } from "./budgets.js";

// Called once when a host creates a world; the host stores the key and passes it on every wake (#482).
export { mintWorldElementIdKey } from "../engine/element/element-ids.js";

/** What a world bundle exports alongside its game class. */
export interface WorldDefinition {
  /**
   * How many seats this world has at once.
   *
   * A world's only seat count: a world does not start, so there is no minimum. A seat is handed on
   * only after this world's `vacate` verb has given the departed player's ground back and the
   * engine has cleared the seat. A world game does not declare
   * `gameDefinition.minPlayers/maxPlayers`.
   *
   * `boardsmith build` derives the manifest's `world.maxPlayers` from this number. A host refuses a
   * world above its own `budgets.maxPlayers`.
   */
  readonly maxPlayers: number;
  /**
   * What this world's stored state means, as a whole number. Absent means 0.
   *
   * Bump it when new rules read existing stored state (an attribute, a queued schedule row's
   * arguments) to mean something new. The platform then refuses to upgrade a running world onto
   * this version unless a `migration` says how, and its season plays out on the rules it started
   * under. Leave it alone and an upgrade is judged on what the platform can check: element classes,
   * clock actions and seat count.
   */
  readonly stateVersion?: number;
  /**
   * How a world written under an older `stateVersion` becomes this one.
   *
   * Without it a `stateVersion` bump is a veto: a host refuses to move a running world onto these
   * rules. See `migration.ts` for what a migration may do, and why it is one step rather than a
   * chain.
   */
  readonly migration?: WorldMigration;
  /**
   * This world's verbs, built with `worldAction()`.
   *
   * The same `ActionDefinition`s a table registers, enumerated by the same `getAvailableActions`.
   * Named here rather than read off the game, because a game class may register a table's actions
   * in its constructor and those are not this world's verbs.
   */
  readonly actions: readonly ActionDefinition[];
  /**
   * What a look is about. Required.
   *
   * Answers the partitions a seat's view needs loaded. Partitions are absent until something names
   * them, so there is no default. A world whose view needs no partition writes `view: () => []`.
   */
  readonly view: WorldViewDeclaration;
  /**
   * The partitions a brand-new world starts with. Optional.
   *
   * Returns the elements it created, by partition name. The host records where each one hangs,
   * because `parentId` is not in the serialized bytes.
   */
  readonly genesis?: (game: Game) => Record<string, GameElement>;
  /**
   * Named starting states a host may start a new world from instead of `genesis`, so a check that
   * needs an established world (two empires already allied) does not have to play into it on the
   * world's clock.
   *
   * Each has `genesis`'s shape and runs on the same game, registration and id allocation: build the
   * state with your own rules and return its roots. A host starts one through
   * `WorldRunnerHandle.fixture(name)`, a test through `createTestWorld({ fixture })`, and
   * `boardsmith validate` refuses a fixture no test starts a world from. Their names are in the
   * manifest's `world.fixtures`. Which worlds a host lets start from one is its own policy.
   */
  readonly fixtures?: Readonly<Record<string, (game: Game) => Record<string, GameElement>>>;
  /**
   * A partition root built the first time somebody reaches for it. Optional.
   *
   * A host that finds no stored row for a declared partition asks this before refusing. Answer the
   * element for a name this world creates on demand, built on the game as `genesis` builds one, and
   * `undefined` for anything else, which keeps a mistyped name a loud refusal. It is reached only
   * when the store holds nothing for that name, so a second reach finds the first one's work.
   */
  readonly createPartition?: (game: Game, name: string) => GameElement | undefined;
  /**
   * Whether a player's command may overtake an overdue event.
   *
   * `"arrival"` (the default): a host drains what it can within a budget on the way in, then
   * applies the command whether or not the queue emptied.
   *
   * `"chronological"`: for a world whose clock is part of its rules. Before a player's command
   * runs, every event already due at that player's arrival instant is drained in nominal order, in
   * bounded batches. If the catch-up runs out of the host's budget or meets an event that refuses,
   * the command is not applied: it is refused `world-catching-up` and the world is left as it was.
   * Sending it again is safe, since an order carries a durable identity and receipt and the host
   * has already re-armed the catch-up.
   *
   * The player's own arrival instant, order identity and receipt are untouched either way.
   */
  readonly ordering?: WorldOrdering;
  /**
   * What happens when a seat arrives or leaves.
   *
   * Each hook names a seatless action from this world's own list, so a player cannot forge a
   * transition. What a host does with it (a departure's grace, whether a dropped socket is a
   * departure, whether presence is observable at all) is that host's policy.
   */
  readonly presence?: WorldPresenceDeclaration;
  /**
   * Which verb hands a departed seat's ground back. Required.
   *
   * The name of one of this world's own seated actions that asks no questions. A host dispatches it
   * as the player who is leaving or was ejected (an idle player keeps their seat), and it decides
   * what becomes of that seat's holdings.
   *
   * When it succeeds, the engine resets the seat's Player element, frees the chair and reports
   * `vacated`, all in that one dispatch. When it refuses, the seat stays held. A reference to the
   * seat inside a partition (an element's `player`) points at the chair, so it becomes the next
   * holder's unless this verb clears it.
   *
   * `readWorldDefinition` refuses a world that names none or names an unusable verb. Which
   * departures reach it is the host's policy.
   */
  readonly vacate: string;
  /**
   * Which of the clock's own verbs may finalize a vacancy, or nothing.
   *
   * For a seat that never comes back: its estate is taken down by the world's own scheduled events,
   * and the last one calls `ctx.world.vacate(seat)` to free the chair. That seat must be one an
   * `.about()` round declared and the host answered on this dispatch's own walk.
   *
   * The world is refused when it is read unless this names one of this world's verbs, that verb is
   * seatless (built with `worldClockAction()`), and it declares at least one chair with `.about()`.
   * Absent means `ctx.world.vacate()` is refused everywhere. On success the engine clears and frees
   * the chair as it does after `vacate`.
   */
  readonly vacateByClock?: string;
  /**
   * A notice box per seat, and how many notices it keeps.
   *
   * Declaring it is what lets `ctx.world.notify(seat, ...)` leave a lasting notice for a seat
   * without loading that seat's partition, and what lets a `.noticeBox()` round read one. `perSeat`
   * is a whole number from 1 to the host's `maxNoticesPerSeat`; a world declaring more is refused
   * when it is built, as `maxPlayers` is. Absent means this world keeps no notice boxes, and
   * `notify` is refused by name.
   *
   * A full box is not decided here. Every `notify` says what a full box means for that notice,
   * because an alert and a letter want opposite answers.
   */
  readonly notices?: { readonly perSeat: number };
  /**
   * Which verbs a referral is attributed through.
   *
   * `founding` is the seated verb a player founds with; its commit is what a host reports as the
   * founding moment. `onGrant` is the seatless verb a reward is delivered as, so a reward arrives
   * as one of this world's own moves. `onJoin`, if declared, is the seatless verb a seat assignment
   * is delivered as, with the trusted inviter seat, so a game can place a referred player before
   * they see the world.
   *
   * Not validated here and not read by this engine: whether a founding earns a reward and which
   * verbs a host will issue is that host's policy, so the host checks it.
   */
  readonly referral?: WorldReferralDeclaration;
}

/** Each hook names a SEATLESS action from the world's own list. */
export interface WorldPresenceDeclaration {
  readonly onArrive?: string;
  readonly onDepart?: string;
  /**
   * How long a seat's last socket may be gone before `onDepart` runs.
   * Defaulted and bounded by `presenceDepartGraceMs`.
   */
  readonly departGraceMs?: number;
}

/** The verbs a referral is attributed through. */
export interface WorldReferralDeclaration {
  /** A SEATED action's name -- the verb a player founds with. Its COMMIT is what the host reports. */
  readonly founding: string;
  /** A SEATLESS (worldClockAction) action's name -- the verb a referral reward is delivered as. */
  readonly onGrant: string;
  /**
   * A SEATLESS (worldClockAction) action's name, run once when a seat is
   * assigned, with `{ seat, inviterSeat: number | null }`. A host runs it before
   * that seat's first view, and reads `inviterSeat` from its own evidence,
   * never from the client.
   */
  readonly onJoin?: string;
}

/**
 * Read and validate the world half of a bundle's definition.
 *
 * Throws a refusal naming what is wrong or missing. `presence` and `referral` are returned as the
 * bundle wrote them: checking their hooks is the host's policy. `vacate` is required and validated
 * here.
 */
export function readWorldDefinition(definition: {
  world?: WorldDefinition;
}): WorldDefinition {
  const world = definition.world;
  if (!world || !Array.isArray(world.actions)) {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's gameDefinition has no `world.actions`, so it cannot run as a resident " +
        "world. A world game exports `world: { actions, view }` alongside `gameClass`, where " +
        "each action is built with `worldAction()` from `boardsmith/world` -- the manifest's " +
        '`"backend": "world"` declares the intent, and this is what implements it.',
    );
  }
  if (!Number.isInteger(world.maxPlayers) || world.maxPlayers < 1) {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's `gameDefinition.world` declares no usable `world.maxPlayers`, so its world " +
        "has no seats for anybody to play. Declare the largest roster this world holds, e.g. " +
        "`world: { maxPlayers: 40, actions, view }`. It is the ONE seat count a world has at " +
        "once -- a world does not start, so it has no minimum to reach, and a seat is handed on " +
        "only once this world's own `vacate` verb has given the departed player's ground back.",
    );
  }
  if (world.stateVersion !== undefined && (!Number.isInteger(world.stateVersion) || world.stateVersion < 0)) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`gameDefinition.world\` declares stateVersion ${String(world.stateVersion)}, ` +
        "which is not a version a world can have. A stateVersion is a whole number from 0 up, " +
        "and it means \"what this world's stored partitions and queued events MEAN to these " +
        "rules\" -- bump it when a new version reads existing stored state differently, and the " +
        "platform will refuse to move a running world onto it. Leave it out entirely and this " +
        "world is version 0.",
    );
  }
  if (world.migration !== undefined) {
    assertWorldMigration(world.migration, world.stateVersion ?? 0);
  }
  assertWorldVacate(world);
  assertWorldVacateByClock(world);
  assertWorldFixtures(world.fixtures);
  if (world.ordering !== undefined && !WORLD_ORDERINGS.includes(world.ordering)) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`gameDefinition.world\` declares \`world.ordering: ` +
        `${JSON.stringify(world.ordering)}\`, which is not an ordering a host runs. It is ` +
        `${WORLD_ORDERINGS.map((one) => `"${one}"`).join(" or ")}: "arrival" lets a player's ` +
        `command apply over whatever the host's budgeted drain reached, which is the default and ` +
        `what every world did before this existed; "chronological" drains every event already ` +
        `due at that player's arrival instant before their command runs. Leave it out for ` +
        `"arrival".`,
    );
  }
  if (typeof world.view !== "function") {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's `gameDefinition.world` declares no `view`, so nothing can say what a player " +
        "who is merely LOOKING should be shown. A resident world's partitions are absent until " +
        "something names them, and a look that names nothing projects an empty world. Export " +
        "`world: { actions, genesis, view }`, where `view(seat, world)` answers the partition " +
        "names that seat's view is about -- `() => []` if it genuinely needs none. `world` is " +
        "what an earlier round already loaded, so a view about the room a player is standing in " +
        "names its index first and reads the room from it on the next round.",
    );
  }
  return world;
}

function assertWorldFixtures(fixtures: unknown): void {
  if (fixtures === undefined) return;
  const entries =
    typeof fixtures === "object" && fixtures !== null && !Array.isArray(fixtures) ? Object.entries(fixtures) : undefined;
  if (entries !== undefined && entries.every(([name, build]) => name !== "" && typeof build === "function")) return;
  throw worldRefusal(
    "bundle-not-a-world",
    "This bundle's `world.fixtures` is not a record of named fixtures. Write " +
      "`fixtures: { allied: (game) => ({ ... }) }`: each key is the name a host asks for, and each " +
      "value builds a new world's partitions the way `genesis` does.",
  );
}

/** The bundle's `world.vacate`, which `assertWorldVacate` checked when the world was read. */
export function worldVacateAction(world: WorldDefinition): string {
  return world.vacate;
}

// Each rule refuses a failure with no symptom: chairs held forever, a typo that runs nothing, a verb nobody can answer.
function assertWorldVacate(world: WorldDefinition): void {
  if (world.vacate === undefined) {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's `gameDefinition.world` declares no `vacate`, so nothing says what becomes " +
        "of a departed player's holdings and their seat could never be handed on. Add " +
        '`vacate: "<verb>"` to `world`, naming one of this world\'s seated `worldAction()` verbs ' +
        "that asks no questions. A host runs it for a player who leaves or is ejected; inside it, " +
        "your rules decide what happens to that seat's holdings (wipe them, hand them on, leave " +
        "ruins), and the engine then clears the seat for the next player.",
    );
  }

  const action = typeof world.vacate === "string"
    ? world.actions.find((one) => one.name === world.vacate)
    : undefined;
  if (action === undefined) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.vacate\` names ${JSON.stringify(world.vacate)}, which is not an ` +
        "action in `world.actions`. It is the verb a host runs for a seat that is leaving, so it " +
        "has to name one of this world's own verbs -- the one that gives that player's ground " +
        "back to the world. A name nothing answers to would mean every chair stayed held with " +
        "nothing anywhere saying why.",
    );
  }
  if (action.world?.seatless === true) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.vacate\` names "${action.name}", which is a seatless action. A ` +
        "vacating is about ONE seat's own ground, and a seatless action is the world's clock " +
        "acting with nobody to be about -- it could not name the holding it is meant to return. " +
        "Build it with `worldAction()` and read the seat from `ctx.player.seat`.",
    );
  }
  if (action.selections.length > 0) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.vacate\` names "${action.name}", which asks ` +
        `${action.selections.length} question(s). This verb is run for a player who has already ` +
        "gone, so there is nobody left to answer one. Take everything it needs from the seat it " +
        "runs for.",
    );
  }
}

function assertWorldVacateByClock(world: WorldDefinition): void {
  if (world.vacateByClock === undefined) return;

  const action = typeof world.vacateByClock === "string"
    ? world.actions.find((one) => one.name === world.vacateByClock)
    : undefined;
  if (action === undefined) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.vacateByClock\` names ${JSON.stringify(world.vacateByClock)}, ` +
        "which is not an action in `world.actions`. It is the verb this world's clock runs to " +
        "finish a teardown and give the chair back, so it has to name one of this world's own " +
        "verbs. A name nothing answers to would mean every abandoned chair stayed held with " +
        "nothing anywhere saying why.",
    );
  }
  if (action.world?.seatless !== true) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.vacateByClock\` names "${action.name}", which is a seated action. ` +
        "This is the road for a player who never came back, so there is nobody to run it FOR: " +
        "it is dispatched by the clock when the event the teardown armed comes due. Build it " +
        "with `worldClockAction()`, and name the chair with `.about()`. A seat's own departure " +
        "is `world.vacate`, which is the other road and is unchanged.",
    );
  }
  if (!action.world.needs.some((round) => round.kind === "activity")) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.vacateByClock\` names "${action.name}", which declares no chair ` +
        "with `.about()`. The only chair this verb may finalize is one its own declaration " +
        "asked the host about and the host answered -- that answer is what makes the release " +
        "the host's fact rather than the bundle's claim -- so a verb that declares none could " +
        "never name a chair at all. Add `.about(({ args }) => Number(args.seat))`, or whatever " +
        "says which chair this occurrence is for.",
    );
  }
}

/**
 * How many seats this world has, from the bundle that declared it.
 *
 * Throws `bundle-not-a-world` unless `maxPlayers` is a whole number from 1 to the host's
 * `budgets.maxPlayers`. This is the check that holds the host's ceiling; the manifest's
 * `world.maxPlayers` is derived from the same compiled number.
 */
export function worldSeatCount(
  declaration: { maxPlayers?: unknown },
  budgets: WorldBudgets,
): number {
  const declared = declaration.maxPlayers;
  if (typeof declared !== "number" || !Number.isInteger(declared) || declared < 1) {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle declares no maxPlayers, so its world has no seats for anybody to play. " +
        "A resident world must say how many players it holds.",
    );
  }
  if (declared > budgets.maxPlayers) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's compiled rules declare world.maxPlayers: ${declared}, and the largest resident ` +
        `world this host runs holds ${budgets.maxPlayers} players. A manifest's own ` +
        `world.maxPlayers is checked at build; this is the number inside the rules, which build ` +
        `validation cannot see. Lower it to ${budgets.maxPlayers} or fewer and rebuild, or raise ` +
        `the host's maxPlayers budget.`,
    );
  }
  return declared;
}

// Past the host's cap is refused, not clamped: a smaller box would drop notices nobody chose to drop.
function worldNoticesPerSeat(
  declaration: { notices?: { perSeat?: unknown } },
  budgets: WorldBudgets,
): number | undefined {
  if (declaration.notices === undefined) return undefined;
  const declared = declaration.notices.perSeat;
  if (
    typeof declared !== "number" ||
    !Number.isInteger(declared) ||
    declared < 1 ||
    declared > budgets.maxNoticesPerSeat
  ) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's compiled rules declare world.notices.perSeat: ${JSON.stringify(declared)}, ` +
        `and a seat's notice box keeps a whole number of notices from 1 to ` +
        `${budgets.maxNoticesPerSeat} on this host. Set it within that range and rebuild, or ` +
        "remove `world.notices` if this world leaves no notices.",
    );
  }
  return declared;
}

/**
 * Refuse (`world-full`) a seat this world does not have.
 *
 * The engine is built with exactly `seatCount` players, so a seat outside 1 to `seatCount` is a
 * chair that does not exist. Call this before writing a seating durably, so a refusal burns
 * nothing.
 */
export function assertSeatWithinWorld(player: string, seat: number, seatCount: number): void {
  if (Number.isInteger(seat) && seat >= 1 && seat <= seatCount) return;
  throw worldRefusal(
    "world-full",
    `Cannot seat "${player}" at seat ${seat}: this world's game declares maxPlayers: ` +
      `${seatCount}, so it holds seats 1 through ${seatCount} and no layer may mint another. ` +
      "These are all the seats this world will ever have at once: a departed player's chair " +
      "comes back once this world's own `vacate` verb has given their ground back. A host that " +
      "admits players before seating them counts the same chairs, so a joiner should have been " +
      "refused at that door: " +
      "what puts the two out of step is a stored player count declaring more players than the " +
      "compiled rules build. Rebuild so the declared player count matches " +
      "gameDefinition.world.maxPlayers, or raise gameDefinition.world.maxPlayers and rebuild.",
  );
}

/**
 * A distinct colour per seat, for a world with more seats than the default palette holds;
 * `undefined` otherwise, so a small world gets the real palette.
 *
 * Hues are spread evenly around the wheel over two alternating lightnesses, deterministically, so
 * the same seat gets the same colour on every wake (the colour is written into every checkpoint).
 * Hues round to whole degrees, so above 720 seats two seats share a colour.
 */
export function worldColorPalette(seatCount: number): string[] | undefined {
  if (seatCount <= DEFAULT_COLOR_PALETTE.length) return undefined;
  return Array.from({ length: seatCount }, (_unused, index) => {
    const hue = Math.round((index * 360) / seatCount);
    // Two lightnesses alternate so adjacent hues stay distinguishable at a large world's small angles.
    return hslToHex(hue, 65, index % 2 === 0 ? 50 : 38);
  });
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const s = saturation / 100;
  const l = lightness / 100;
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const secondary = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const base = l - chroma / 2;
  const sector = Math.floor(hue / 60) % 6;
  const [r, g, b] = (
    [
      [chroma, secondary, 0],
      [secondary, chroma, 0],
      [0, chroma, secondary],
      [0, secondary, chroma],
      [secondary, 0, chroma],
      [chroma, 0, secondary],
    ] as const
  )[sector]!;
  const channel = (value: number) =>
    Math.round((value + base) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

// parentId is the host's to record: it sits outside the subtree and is not in the serialized bytes.
function buildGenesis(
  game: Game,
  engine: BoardSmithWorldEngine,
  build: (game: Game) => Record<string, GameElement>,
  source: string,
): Record<string, StoredPartition> {
  const { answer: partitions, unclaimed: added } = unclaimedAllocations(game, () =>
    registerGenesis(game, build(game), engine),
  );
  const unclaimed = namedForRefusal(added);
  // An unreturned top-level element stays resident and is never stored, so a warm world would read what a cold one never has (#1474).
  if (unclaimed.length > 0) {
    throw worldRefusal(
      "invalid-partition-root",
      `This world's ${source} created ${unclaimed.join(", ")} at the top level of the game and did ` +
        `not return ${unclaimed.length === 1 ? "it" : "them"}. Nothing stores an element it ` +
        "does not return, so it would be read while this world stays loaded and be gone after a " +
        "restart. Return it as a partition (`name -> element`), build it inside an element you " +
        "return, or do not create it.",
    );
  }
  return partitions;
}

function rootBuilders(game: Game, engine: BoardSmithWorldEngine, world: WorldDefinition) {
  const fixtures = world.fixtures ?? {};
  return {
    genesis: () => (world.genesis === undefined ? {} : buildGenesis(game, engine, world.genesis, "genesis")),
    fixture: (name: string) => {
      // Own names only: a host's requested name must not reach `toString`.
      if (!Object.hasOwn(fixtures, name)) throw unknownWorldFixture(name, Object.keys(fixtures));
      return buildGenesis(game, engine, fixtures[name]!, `fixture ${JSON.stringify(name)}`);
    },
  };
}

function registerGenesis(
  game: Game,
  built: Record<string, GameElement>,
  engine: BoardSmithWorldEngine,
): Record<string, StoredPartition> {
  // Null prototype: a bundle's `__proto__` name would replace the prototype, and the host would never receive that partition.
  const partitions: Record<string, StoredPartition> = Object.create(null) as Record<
    string,
    StoredPartition
  >;
  // Genesis owns the counter, so a new world can create an on-demand root before any host persists a stamp (#377).
  engine.adoptAllocation(game.worldIdAllocation());
  for (const [name, element] of Object.entries(built)) {
    // Registered as created, not adopted, or the first command would try to adopt them from the store and be refused.
    engine.registerResident(name, element);
    partitions[name] = {
      // The root is the parent: a subtree's own bytes cannot say where it hangs.
      parentId: game.id,
      json: element.toJSON() as StoredPartition["json"],
    };
  }
  return partitions;
}

/**
 * The allocation stamp a world's stored bytes call for: one above the highest
 * counter value any stored element id decodes to under the world's `elementIdKey`.
 *
 * O(stored), so it is a check for a test or an audit, never a step a host runs
 * on a live world. A stale stamp is a host defect that stops the world
 * (`allocation-stale`), not something to rewrite. It reads bytes, so a host can
 * answer it from storage without hydrating anything.
 */
export function worldIdAllocationOf(
  stored: Iterable<StoredPartition>,
  elementIdKey: string,
): number {
  // Ids decode to counter values only under this world's key, so each parent is checked against the root first (#482).
  const ids = worldElementIds(elementIdKey);
  const rootId = ids.mint(0);
  let highest = WORLD_PARTITION_ID_FLOOR - 1;
  for (const record of stored) {
    assertMintedUnderThisKey(undefined, record.parentId, rootId);
    // The one place that reads inside partition bytes; a host never parses them.
    highest = Math.max(highest, highestElementCursor(record.json as ElementJSON, ids));
  }
  return highest + 1;
}

function highestElementCursor(json: ElementJSON, ids: WorldElementIds): number {
  let highest = typeof json.id === "number" ? ids.cursorOf(json.id) : WORLD_PARTITION_ID_FLOOR - 1;
  if (json.placeholderToken !== undefined) highest = Math.max(highest, ids.cursorOf(json.placeholderToken));
  for (const child of json.children ?? []) {
    highest = Math.max(highest, highestElementCursor(child, ids));
  }
  return highest;
}

/** When a player's command runs relative to the events already due. */
export type WorldOrdering = "arrival" | "chronological";

const WORLD_ORDERINGS: readonly WorldOrdering[] = ["arrival", "chronological"];

/** What a host must supply to build a world out of a bundle's definition. */
export interface WorldRunnerOptions {
  /**
   * The bundle's `gameDefinition`. Only the three members a world needs are
   * typed: the class to construct, the seat count it declares, and the world
   * block itself.
   */
  readonly definition: {
    readonly gameClass: new (options: {
      playerCount: number;
      seed: string;
      elementIdKey?: string;
      colors?: string[];
      worldMode?: boolean;
    }) => Game;
    readonly world?: WorldDefinition;
  };
  /** The world's seed. The same seed on every wake, or the world's randomness
   *  is a different world each time it is rebuilt. */
  readonly seed: string;
  /**
   * The world's durable element id key: 24 lowercase hex digits.
   *
   * Mint it once, when the world is created, with {@link mintWorldElementIdKey},
   * store it with the world beside the allocation stamp, and pass the same key on
   * every wake, as with the seed. The engine never mints one: every stored id is
   * read back with this key, so a different key leaves them all unreadable.
   *
   * It is as secret as the world's stored partitions. Never send it to a client or
   * accept one from a client: whoever holds it can turn the ids a seat sees into a
   * count of the elements created anywhere in the world.
   */
  readonly elementIdKey: string;
  /** Who sits where, as the world is built. A world's roster is not fixed at
   *  construction -- players join a season already running -- so
   *  `WorldRunnerHandle.seat` adds to it. */
  readonly seats: ReadonlyMap<string, number>;
  /** The ceilings this host runs. Omitted, the library's defaults. */
  readonly budgets?: WorldBudgets;
  /**
   * The world's durable id allocation stamp: the `nextElementId` this world last
   * reported (from `genesis()`, `createPartition()` or `migrateAll()`), as the host
   * persisted it.
   *
   * Omitted, the world may still be read, written and played, but may not create a
   * partition on demand. The instance that runs `genesis()` needs none. It is a
   * counter value, never an id. A stamp refused as `allocation-stale` is rederived
   * with {@link worldIdAllocationOf} over the stored partitions and the world's key.
   */
  readonly nextElementId?: number;
}

/** A built world: the runner a host drives, and the store it feeds. */
export interface WorldRunner {
  readonly runner: WorldRunnerHandle;
  readonly store: InlinedPartitionStore;
  /** How many seats this world has, from the bundle's own declaration. A host
   *  needs it to refuse a seating before it writes one. */
  readonly seatCount: number;
  /**
   * Which verb gives a departed seat's ground back: the bundle's `world.vacate`.
   *
   * A host needs it before it can decide what to dispatch when a player leaves.
   * Dispatching it is the departure: on success the result carries `vacated` and
   * the chair is already free and clean in the engine. The name is checked when the
   * world is read, so no host can hold a name this world would refuse to dispatch.
   */
  readonly vacate: string;
  /**
   * Which clock verb may finalize a vacancy, or null for a world that declares none.
   *
   * Null is an answer: no verb in that world may free a chair from the clock, and a
   * call that tries is refused by name. The name's rules are checked when the world
   * is read.
   */
  readonly vacateByClock: string | null;
}

// Checked here, not in the game constructor, so a host gets a coded platform refusal it can park on.
function assertWorldElementIdKey(key: unknown): void {
  if (typeof key === "string") {
    try {
      worldElementIds(key);
      return;
    } catch (error) {
      throw worldRefusal("element-id-key-invalid", (error as Error).message);
    }
  }
  throw worldRefusal(
    "element-id-key-invalid",
    "This world was built without its element id key (`elementIdKey`), so its ids could not be " +
      "read back on the next wake. Mint one with `mintWorldElementIdKey()` when the world is " +
      "created, store it with the world beside its allocation stamp, and pass the same key to " +
      "`createWorld` on every wake. Never mint a new one for a world that already exists: its " +
      "stored ids can only be read with the key they were minted under (#482).",
  );
}

// A second engine copy answers slowly and wrongly: the read-only proxy and instanceof know only this copy (#283).
function assertRulesShareThisEngine(gameClass: unknown): void {
  if (gameClass === Game || (typeof gameClass === "function" && gameClass.prototype instanceof Game)) {
    return;
  }
  throw worldRefusal(
    "engine-mismatch",
    "This world's rules were built on a different copy of the BoardSmith engine than the " +
      "world runner loading them, so the two cannot recognise each other's elements. Build the " +
      "rules and the world runner into one bundle, so they share one engine -- `boardsmith dev` " +
      "and the hosting platform both do. If you are running `boardsmith dev`, check that the " +
      "`boardsmith` your project's node_modules resolves is the same one the command is running " +
      "from.",
  );
}

/**
 * Build a world from a bundle's definition.
 *
 * Every host (the platform, `boardsmith dev`, a test harness) builds its world
 * here, so a game's local behaviour predicts its published behaviour. The game is
 * constructed in world mode, which cannot be switched afterwards.
 */
export function createWorld(options: WorldRunnerOptions): WorldRunner {
  const budgets = options.budgets ?? worldBudgets();
  const world = readWorldDefinition(options.definition);
  assertRulesShareThisEngine(options.definition.gameClass);
  assertWorldElementIdKey(options.elementIdKey);
  // Not definition.maxPlayers: a table's roster is a different fact.
  const seatCount = worldSeatCount(world, budgets);
  const noticesPerSeat = worldNoticesPerSeat(world, budgets);
  for (const [player, seat] of options.seats) {
    assertSeatWithinWorld(player, seat, seatCount);
  }

  const buildGame = () => {
    const built = constructGame(options.definition.gameClass, {
      playerCount: seatCount,
      seed: options.seed,
      // The same key for a migration's source game: an original's ids are the ids the live root already holds (#275).
      elementIdKey: options.elementIdKey,
      colors: worldColorPalette(seatCount),
      worldMode: true,
    });
    built.reserveConstructionIdSpace();
    return built;
  };
  const game = buildGame();
  // Construction ids sit below the floor and durable ones above, so world.maxPlayers can change on a live world (#218).

  const store = createInlinedPartitionStore();
  const engine = new BoardSmithWorldEngine({
    game,
    seats: options.seats,
    store,
    actions: world.actions,
    view: world.view,
    vacate: world.vacate,
    // Only the engine can hold this rule: it is about a call made inside a running dispatch.
    ...(world.vacateByClock === undefined ? {} : { vacateByClock: world.vacateByClock }),
    ...(noticesPerSeat === undefined ? {} : { noticesPerSeat }),
    budgets,
    ...(world.createPartition === undefined ? {} : { createPartition: world.createPartition }),
    // Without a persisted allocation the world refuses to mint rather than guess (#377).
    ...(options.nextElementId === undefined ? {} : { nextElementId: options.nextElementId }),
    // A second, empty world: one identity may not be in a tree twice (#275).
    sourceGame: buildGame,
  });
  const runner = createWorldRunner(
    engine,
    store,
    rootBuilders(game, engine, world),
    world.migration ?? {},
  );
  return {
    runner,
    store,
    seatCount,
    vacate: worldVacateAction(world),
    vacateByClock: world.vacateByClock ?? null,
  };
}

