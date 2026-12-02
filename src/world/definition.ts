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

/**
 * WHAT A WORLD BUNDLE EXPORTS ALONGSIDE ITS GAME CLASS.
 *
 * One declaration both sides import, which is the whole point of
 * `boardsmith/world`: every world bundle used to hand-copy this shape because
 * it had no way to reach it, and the four copies drifted.
 */
export interface WorldDefinition {
  /**
   * HOW MANY SEATS THIS WORLD HAS AT ONCE.
   *
   * THE ONE SEAT COUNT A WORLD HAS, AT ANY ONE MOMENT. A world does not start,
   * so there is no minimum to reach. A seat is handed on only after this
   * world's own `vacate` verb has given the departed player's ground back and
   * the engine has cleared the seat. So this is not
   * a table's roster and it does not live where a table's roster lives: a world
   * game that declared `gameDefinition.minPlayers/maxPlayers` shipped a
   * vestigial table half beside its world, and a person opened one and started
   * the table (ShufflewickPub #354).
   *
   * `boardsmith build` DERIVES the manifest's `world.maxPlayers` from this
   * number, so the compiled rules and the published manifest cannot disagree
   * about a world's capacity -- which they previously could, and only the
   * manifest's copy was ever checked at publish.
   *
   * Bounded at run time by the HOST's `budgets.maxPlayers`: this is how large a
   * world the GAME is built for, that is how large a world the host is prepared
   * to keep resident, and both doors are needed.
   */
  readonly maxPlayers: number;
  /**
   * WHAT THIS WORLD'S STORED STATE MEANS, AS A WHOLE NUMBER (#194).
   *
   * A live world is never rewritten when its bundle is replaced: its partition
   * bytes and its queued schedule rows were written by the old rules and are
   * read by the new ones. A host can compare what it can SEE -- element
   * classes, clock actions, seat count -- and refuse a version that dropped
   * one. What no host can see is a version that keeps every one of them and
   * reads an existing attribute, or an existing schedule row's frozen
   * arguments, to MEAN something new.
   *
   * Only the author knows that, so only the author can say it: bump this
   * number and the platform refuses to upgrade a running world onto the new
   * version, and its season plays out on the rules it started under. Leave it
   * alone and an upgrade is judged on what the platform can check.
   *
   * ABSENT MEANS 0, and `boardsmith build` writes the 0 down: an absent
   * declaration and an explicit `stateVersion: 0` produce the same manifest, so
   * the default is a fact of the bytes rather than a convention every reader
   * re-implements.
   *
   * DECLARED HERE, beside the seat count, because this is a statement about the
   * state the RULES define -- and because a second copy in `boardsmith.json`
   * is exactly the split #171 closed for capacity.
   */
  readonly stateVersion?: number;
  /**
   * HOW A WORLD WRITTEN UNDER AN OLDER `stateVersion` BECOMES THIS ONE (#200).
   *
   * `stateVersion` alone is a veto: bump it and a host refuses to move a
   * running world onto these rules, and that season plays out on the ones it
   * started under. Declare a migration and the answer changes from "never" to
   * "here is how" -- the author's sentence about their own bytes, which is the
   * only place it can come from.
   *
   * See `migration.ts` for what one may be, what it may not, and why it is one
   * step rather than a chain.
   */
  readonly migration?: WorldMigration;
  /**
   * THIS WORLD'S VERBS, built with `worldAction()` (#169).
   *
   * A LIST OF `ActionDefinition`s and not a table keyed by name, because that
   * is what they are: the same class a table registers, registered into the
   * same `_actions` map, enumerated by the same `getAvailableActions`. A world
   * that had its own verb type would need its own action panel, its own board
   * bridge and its own bot, which is exactly the position worlds were in.
   *
   * NAMED HERE RATHER THAN READ OFF THE GAME, because a game class may register
   * a TABLE's actions in its own constructor and those are not this world's
   * verbs. What this list holds is what a seat may be offered.
   */
  readonly actions: readonly ActionDefinition[];
  /**
   * WHAT A LOOK IS ABOUT, DECLARED OR THE WORLD DOES NOT RUN.
   *
   * Required, and the reason is a bug: partitions are absent until something
   * names them, and looking named nothing -- so a woken world answered its
   * first visitor with the root and none of the places the world is made of,
   * for as long as they refrained from acting. A default of "nothing" would be
   * that bug wearing a library decision's clothes, and a default of
   * "everything" would be the O(world) read this whole mode deletes. Only the
   * game can say, so the game must.
   *
   * A world whose view needs no partition writes `view: () => []`, for the same
   * reason a command that asks for nothing writes `args: []`: "asks for
   * nothing" and "never got round to declaring" must not look the same.
   */
  readonly view: WorldViewDeclaration;
  /**
   * THE PARTITIONS A BRAND-NEW WORLD STARTS WITH.
   *
   * The bundle is the authority, and it has to be: only the game knows what a
   * world contains before anybody has played it. Returns the ELEMENTS it
   * created, by partition name; the host records where each one hangs, because
   * `parentId` is outside the subtree and so is not in the serialized bytes.
   *
   * Optional. A world whose first command creates everything is a world, and
   * refusing it would be the library having an opinion about game design.
   */
  readonly genesis?: (game: Game) => Record<string, GameElement>;
  /**
   * NAMED STARTING STATES A HOST MAY START A NEW WORLD FROM INSTEAD OF GENESIS
   * (#1825), so a check that needs an established world (two empires already
   * allied) does not have to play into it on the world's clock.
   *
   * Each has `genesis`'s shape and runs on the same game, registration and id
   * allocation: build the state with your own rules and return its roots. A
   * host starts one through `WorldRunnerHandle.fixture(name)`, a test through
   * `createTestWorld({ fixture })`, and `boardsmith validate` refuses a fixture
   * no test starts a world from. Their names are in the manifest's
   * `world.fixtures`. Which worlds a host lets start from one is its own policy.
   */
  readonly fixtures?: Readonly<Record<string, (game: Game) => Record<string, GameElement>>>;
  /**
   * A PARTITION ROOT BUILT THE FIRST TIME SOMEBODY REACHES FOR IT (#218).
   *
   * `genesis` runs once, at the world's first instant and never again, so
   * without this every root a world would ever need had to exist from the
   * start: a 500-seat world paid for 500 empires on the day it opened, and a
   * world whose rooms are discovered rather than laid out could not be written.
   *
   * A host that looks for a declared partition and finds no stored row asks
   * this before refusing. Answer the ELEMENT for a name this world creates on
   * demand -- built on the game exactly as `genesis` builds one -- and
   * `undefined` for anything else, which keeps a mistyped partition name the
   * loud refusal it has always been.
   *
   * IDEMPOTENT WITHOUT EFFORT: it is reached only when the store holds nothing
   * for that name, and once built the root is resident and then stored, so the
   * second reach finds the first one's work.
   *
   * Optional, and absent for most worlds.
   */
  readonly createPartition?: (game: Game, name: string) => GameElement | undefined;
  /**
   * WHETHER A PLAYER'S COMMAND MAY OVERTAKE AN OVERDUE EVENT
   * (ShufflewickPub #380).
   *
   * `"arrival"` -- the default, and what every world did before this existed.
   * A host drains what it can on the way in, spends a BUDGET doing it, and
   * applies the command whether or not the queue emptied. Blocking every
   * command on an arbitrarily long catch-up, with the world lock held and every
   * other socket queued behind it, is the failure that budget exists to
   * prevent, and most worlds do not care what order two unrelated things
   * happened in.
   *
   * `"chronological"` -- a world whose clock is part of its rules. Before a
   * player's command runs, every event already due at that player's arrival
   * instant is drained in nominal order, in bounded batches, and only then does
   * the command apply. It is the answer for a chain that cannot be predeclared:
   * an event that chooses an offer, creates its contract and schedules the next
   * decision cannot say which partitions that next decision needs until the
   * earlier one has committed, so a player who overtakes it produces a state no
   * punctual world reaches.
   *
   * IT COSTS LATENCY, AND WHEN IT RUNS OUT OF LATENCY IT COSTS THE COMMAND --
   * never the ordering (ShufflewickPub #395).
   *
   * A catch-up that runs out of the host's budget, or meets an event that
   * refuses, stops. The command is then NOT APPLIED: it is refused
   * `world-catching-up`, which is caller-owned, and the world is left exactly
   * as it was. This is the one place the guarantee could have been quietly
   * dropped and was: applying anyway made the declaration a larger budget
   * rather than an ordering, and it held only while a world was less than one
   * budget behind -- past that a player overtook 38,000 due events with nothing
   * anywhere saying so.
   *
   * The old reasoning against refusing was that it "would make the player press
   * the button again, which loses the ordering this exists to keep". Pressing
   * again is now exactly the right thing to do and loses nothing: an order
   * carries a durable identity and receipt (#368), so a repeat that arrives
   * after the catch-up has finished runs once and in order, and a host re-arms
   * before it answers, so the catch-up is already continuing while the player
   * reads the refusal.
   *
   * The player's own arrival instant, order identity and receipt are untouched
   * either way -- what a catch-up changes is what has happened before their
   * handler runs, not when they arrived.
   */
  readonly ordering?: WorldOrdering;
  /**
   * WHAT HAPPENS WHEN A SEAT ARRIVES OR LEAVES.
   *
   * Each hook names a SEATLESS action from this world's own list, so a
   * transition is the clock acting and a world still has exactly one way to
   * change. A player who could send "seat 3 departed" would forge it;
   * `seatless` is what makes that structural.
   *
   * The library types the declaration. What a host DOES with it -- how long a
   * departure's grace is, whether a dropped socket is a departure at all,
   * whether presence is observable in the first place -- is that host's
   * lifecycle policy, and a laptop host with one browser tab answers it
   * differently from a platform holding 500 sockets.
   */
  readonly presence?: WorldPresenceDeclaration;
  /**
   * WHICH VERB HANDS A DEPARTED SEAT'S GROUND BACK (ShufflewickPub #399, #813).
   *
   * REQUIRED. The name of one of this world's own SEATED actions. A host
   * dispatches it as the player who is leaving or was ejected (an idle player
   * keeps their seat), and only the game can write it: what a departed
   * empire's planets, fields or fleets become (wiped, handed to a neutral
   * seat, left as ruins) is a rules decision, and a host that guessed would be
   * inventing game design in the wrong place.
   *
   * DISPATCHING IT IS THE DEPARTURE. When it succeeds, the engine resets the
   * seat's Player element to what this world built it as, frees the chair and
   * reports `vacated` on the result, all in that one dispatch, so a host can
   * neither free a chair the hook has not run for nor hand a newcomer what the
   * last player left on the Player. When it refuses, the seat stays held and
   * the host is told why. A reference to the seat inside a partition (an
   * element's `player`) points at the CHAIR, so it is the next holder's unless
   * this verb clears it.
   *
   * VALIDATED HERE, unlike `presence`'s hooks, and the difference is what each
   * question needs. Whether a hook's grace is within bounds is the HOST's
   * answer and no library can give it. Whether this names one of this world's
   * own seated, question-free verbs is answerable from the declaration alone,
   * is the same for every host, and is a bundle that is broken in the ENGINE's
   * terms if it is wrong -- so `readWorldDefinition` refuses it, and a world
   * that names none, on the world's first wake, rather than leaving every host
   * to discover it as chairs that silently never come back. Which departures
   * reach the verb and who is told is still that host's policy, and
   * `createWorld` reports the name as `seatCount` is reported, because a host
   * needs it before it can decide anything.
   */
  readonly vacate: string;
  /**
   * WHICH OF THE CLOCK'S OWN VERBS MAY FINALIZE A VACANCY, or nothing
   * (ShufflewickPub #475).
   *
   * `vacate`'s counterpart for the one departure nobody ever sends. A seat that
   * leaves sends `vacate`; a seat that never comes back sends nothing, and its
   * estate is taken down by the world's OWN clock -- a ladder of scheduled
   * occurrences, each its own committed checkpoint, because a five-hundred
   * holding empire is not one dispatch. At the end of that ladder the ground is
   * back and there is nobody left to say so: a scheduled dispatch runs only a
   * seatless action, and a seatless action has no `ctx.player` to vacate.
   *
   * So this names the verb that says it, and `ctx.world.vacate(seat)` is the
   * saying. The chair it may name is not the bundle's to choose freely: it must
   * be one an `.about()` round declared and the HOST answered a point read
   * about, on this dispatch's own walk. That is why the third rule below exists
   * and why it is checked here rather than discovered at a dispatch -- a verb
   * with no activity round could never name a chair at all, so declaring one is
   * declaring a door that does not open.
   *
   * THREE RULES, and `assertWorldVacateByClock` raises each by name: it must
   * answer to one of this world's verbs, that verb must be SEATLESS (built with
   * `worldClockAction()`, since the clock is who runs it), and it must declare
   * at least one chair with `.about()`.
   *
   * ABSENT IS AN ANSWER: a world that never says how the clock finishes a
   * teardown has no clock road to a chair, and `ctx.world.vacate()` is refused
   * by name everywhere in it. When the call succeeds, the engine clears and
   * frees the chair exactly as it does after `vacate`.
   */
  readonly vacateByClock?: string;
  /**
   * A NOTICE BOX PER SEAT, and how many notices it keeps (ShufflewickPub #521).
   *
   * Declaring it is what lets `ctx.world.notify(seat, ...)` leave a lasting
   * notice for a seat without loading that seat's partition, and what lets a
   * `.noticeBox()` round read one. `perSeat` is a whole number from 1 to the
   * host's `maxNoticesPerSeat`; a world declaring more is refused when it is
   * built, as `maxPlayers` is. Absent means this world keeps no notice boxes,
   * and `notify` is refused by name.
   *
   * A full box is not decided here. Every `notify` says what a full box means
   * for that notice, because an alert and a letter want opposite answers.
   */
  readonly notices?: { readonly perSeat: number };
  /**
   * WHICH VERBS A REFERRAL IS ATTRIBUTED THROUGH (ShufflewickPub #473).
   *
   * `founding` is the verb a player FOUNDS with -- the first thing an invited
   * newcomer does that makes them a real inhabitant rather than a name on a
   * chair. Its commit is what a host reports as the founding moment. `onGrant`
   * is the verb a reward is delivered AS, so a granted reward arrives as one of
   * this world's own moves and not as a host reaching into its state.
   * `onJoin`, if declared, is the verb a seat ASSIGNMENT is delivered as, with
   * the trusted inviter seat, so a game can place a referred player before the
   * player sees the world (#1583).
   *
   * NOT VALIDATED HERE, and that is `presence`'s rule rather than `vacate`'s.
   * Whether a founding is worth a reward at all, what the reward is, and which
   * verbs a host is willing to issue on its own behalf are that HOST's policy:
   * a platform paying out credits answers it differently from a laptop with one
   * browser tab, and no library can hold both answers. The library types the
   * SHAPE, which is the part a host cannot recover once a bundle is compiled.
   *
   * The host is the one that checks it. ShufflewickPub does this in
   * `games/src/world-referral-policy.ts`, refusing a non-seated `founding` or a
   * non-seatless `onGrant` or `onJoin` at the world's first wake with a
   * sentence the author can read.
   *
   * NOTHING IN THIS ENGINE READS THE BLOCK. It is carried, and interpreted
   * elsewhere.
   */
  readonly referral?: WorldReferralDeclaration;
}

/** Each hook names a SEATLESS action from the world's own list. */
export interface WorldPresenceDeclaration {
  readonly onArrive?: string;
  readonly onDepart?: string;
  /** How long a seat's last socket may be gone before `onDepart` runs.
   *  Defaulted and bounded by `presenceDepartGraceMs` (#338). */
  readonly departGraceMs?: number;
}

/** The verbs a referral is attributed through (ShufflewickPub #473, BoardSmith #1583). */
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
 * The world half of a bundle's definition, or a refusal naming what is missing.
 *
 * `presence` is returned as the bundle wrote it. Validating its hooks needs the
 * host's own answer to what a departure is, so the host checks it; what cannot
 * be left to the host is the SHAPE, which is why the field is typed here, and
 * the grace's default and bounds, which every host reads through
 * `presenceDepartGraceMs` (#338).
 *
 * `referral` is returned the same way and for the same reason: whether a
 * founding is worth a reward, and which verbs a host may issue, is that host's
 * policy and not the engine's -- see the field.
 *
 * `vacate` IS validated here, and required, because what makes it usable is
 * answerable from the declaration alone and is the same for every host -- see
 * the field.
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
 * HOW MANY SEATS THIS WORLD HAS, from the bundle that declared it.
 *
 * THE BUNDLE'S NUMBER, BOUNDED BY THE HOST'S. `maxPlayers` is what the game
 * says its world holds; `budgets.maxPlayers` is how large a world this host is
 * prepared to keep resident. Both doors are needed and neither is the other:
 * the number read here comes from the COMPILED definition, and the manifest's
 * own `world.maxPlayers` is DERIVED from it at build -- so the two agree by
 * construction, and this door is what holds the HOST's ceiling. A
 * hand-built bundle with a spotless manifest and `maxPlayers: 10_000_000` was
 * handed straight to `new GameClass({ playerCount })` beside a ten-million-entry
 * colour palette, so the door that was supposed to hold the ceiling held only
 * the floor.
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
 * REFUSE A SEAT THIS WORLD DOES NOT HAVE.
 *
 * The engine is constructed with exactly `seatCount` Game players, so a seat
 * past that number is a chair that does not exist -- every later view or
 * command for its holder fails deep inside game code, and nothing can give the
 * chair back because there was never one there. A host must call this BEFORE
 * it writes a seating durably, so a refusal burns nothing.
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
 * A DISTINCT COLOUR PER SEAT, for a world with more seats than any table has.
 *
 * THIS IS THE ENGINE'S OWN ESCAPE HATCH, taken deliberately and with its cost
 * stated. `Game` refuses to construct more players than its colour palette
 * holds, and the default palette holds 16 -- "the maximum any BoardSmith host
 * supports", says the refusal, which then names the way out: "pass a longer
 * gameOptions.colors array if you are running this game outside a host."
 *
 * A resident world IS outside that host. A table's palette is a UI affordance
 * -- sixteen colours a person can tell apart at a glance -- and a 500-player
 * world renders no such legend; what it needs from a colour is only that no two
 * seats share one. So the hues are spread evenly around the wheel and the
 * result is DETERMINISTIC: the same seat gets the same colour on every wake,
 * which matters because the colour is written into the player element and
 * therefore into every checkpoint.
 *
 * "NO TWO SEATS SHARE ONE" IS BOUNDED. Hues are rounded to whole degrees and
 * alternate over two lightnesses, so this yields 720 distinct colours and
 * duplicates above that. `worldSeatCount` refusing a bundle above
 * `budgets.maxPlayers` is what makes the promise true, which is why a host
 * raising that budget past 720 gives two seats the same colour.
 *
 * Supplied ONLY when the world is bigger than the default palette. A world of
 * eight players gets the real palette, with the names people recognise.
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
 * THE ALLOCATION STAMP A WORLD'S STORED BYTES CALL FOR (ShufflewickPub #377).
 *
 * Read every partition the world holds, read each element id back to the
 * counter value it was minted from with the world's `elementIdKey` (#482), and
 * the stamp is one above the highest. O(stored), so it is a CHECK -- a test or
 * an audit asking whether a host kept its stamp at or above what its bytes
 * need -- and never a step a host runs on a live world. A stale stamp is a host
 * defect that stops the world (`allocation-stale`, #540), not something to
 * rewrite.
 *
 * It reads BYTES, not a live tree: a host can answer this from storage without
 * hydrating anything into a game.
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

/**
 * When a player's command runs relative to the events already due (#380).
 *
 * A closed pair rather than a boolean, because "chronological" and "arrival"
 * are both real answers a world can want and neither reads as the negation of
 * the other.
 */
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
   * THE WORLD'S DURABLE ELEMENT ID KEY (#482): 24 lowercase hex digits.
   *
   * A world's element ids are the keyed cipher of its creation counter, so a
   * seat cannot count the elements created where it cannot see them from the
   * gaps in the ids it can. Mint it ONCE, when the world is created, with
   * {@link mintWorldElementIdKey}; store it with the world, beside the
   * allocation stamp; and pass the same key on every wake, exactly as the seed
   * is. The engine never mints one for a world: every stored id is read back
   * with this key, so a key minted on a wake would leave all of them
   * unreadable.
   *
   * It is as secret as the world's stored partitions. Never send it to a
   * client, and never accept one from a client: whoever holds it can read every
   * id a seat sees back into the count of elements created anywhere in the
   * world.
   */
  readonly elementIdKey: string;
  /** Who sits where, as the world is built. A world's roster is not fixed at
   *  construction -- players join a season already running -- so
   *  `WorldRunnerHandle.seat` adds to it. */
  readonly seats: ReadonlyMap<string, number>;
  /** The ceilings this host runs. Omitted, the library's defaults. */
  readonly budgets?: WorldBudgets;
  /**
   * THE WORLD'S DURABLE ID ALLOCATION STAMP (ShufflewickPub #377).
   *
   * The `nextElementId` this world last reported -- from `genesis()`, from
   * `createPartition()`, or from `migrateAll()` -- as the host persisted it.
   * Element ids outlive the process that minted them and only a fraction of the
   * partitions holding them is ever resident, so a host that omits this builds
   * a world whose counter speaks only for what it happens to have loaded.
   *
   * Omitted, the world may still be read, written and played; what it may NOT
   * do is create a partition on demand, because minting from the construction
   * floor is exactly how a cold host came to build a new root on an unloaded
   * one's identity. The instance that runs `genesis()` needs no stamp -- it
   * mints every id there is.
   *
   * It is a COUNTER value, never an id (#482). A stamp proved stale by the
   * `allocation-stale` refusal is rederived with {@link worldIdAllocationOf}
   * over the stored partitions and the world's key.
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
   * WHICH VERB GIVES A DEPARTED SEAT'S GROUND BACK (ShufflewickPub #399,
   * #813).
   *
   * Reported for `seatCount`'s reason: it is a fact about the bundle that a
   * host has to know BEFORE it can decide anything -- what to dispatch when a
   * player is leaving. Dispatching it is the departure: on success the result
   * carries `vacated` and the chair is already free and clean in the engine.
   * Answered by the engine rather than read off the declaration by each host,
   * so that the rules that make it usable are checked once, in
   * `worldVacateAction`, and no host can hold a name this world would refuse
   * to dispatch.
   */
  readonly vacate: string;
  /**
   * WHICH CLOCK VERB MAY FINALIZE A VACANCY, or null (ShufflewickPub #475).
   *
   * `vacate`'s counterpart, reported for the same reason: a host has to know,
   * before anything is dispatched, whether this world has a clock road to a
   * chair at all -- and the three rules that make the name usable are checked
   * once, in `assertWorldVacateByClock`, rather than by each host. Null for a
   * world that declares none, which is an ANSWER: no verb in that world may
   * free a chair from the clock, and the call that would is refused by name.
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
 * BUILD A WORLD FROM A BUNDLE'S DEFINITION.
 *
 * The one function every host calls, and the reason it exists: the platform's
 * Durable Object, `boardsmith dev` and a test harness must construct the same
 * world from the same declaration, or a game's local behaviour stops predicting
 * its published behaviour.
 *
 * WORLD MODE IS DECLARED AT CONSTRUCTION and is not switchable afterwards. In
 * snapshot mode an element reference serializes as a positional branch path,
 * which resolves to the WRONG element once a partition is not resident -- the
 * engine refuses to be constructed without it. It has to be a construction
 * option rather than a later call, because a game's subclass constructor builds
 * its furniture before any switch could run.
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

