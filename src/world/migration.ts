// One step, never a chain, with no player, clock or schedule: a migration only rewrites the bytes it is handed.
import type { Game, GameElement } from "../engine/index.js";
import { migrationUnavailable, worldRefusal, type WorldRefusal } from "./refusals.js";

/** What a queued event looks like to a migration: the verb, and the arguments
 *  frozen when it was scheduled. */
export interface MigratableEvent {
  readonly action: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/**
 * The bounded fold a cross-root migration derives its facts with.
 *
 * It folds the whole world into one bounded value, a page at a time, before
 * anything is written; every write is then a function of that root and the
 * completed digest. So iteration order cannot matter, and residency never exceeds
 * one page. The digest is the author's own shape and ceiling, and crosses calls as
 * JSON because a host persists it between wakes.
 */
export interface WorldMigrationSurvey<TDigest> {
  /** The digest before any root is folded in. Must be JSON-serializable. */
  initial(): TDigest;
  /**
   * Fold one existing root into the digest.
   *
   * Called once per root, in pages, before any transform hook runs. The element is
   * read-only: writing through it is refused, not ignored. Must be order-independent:
   * a host folds roots in whatever order it reads them, across however many calls,
   * and the digest must come out the same.
   */
  root(digest: TDigest, element: GameElement, name: string): TDigest;
  /**
   * The author's own ceiling on the serialized digest, in bytes. Required.
   *
   * The host enforces its own ceiling as well, and a refusal says which of the two
   * it was.
   */
  readonly maxBytes: number;
}

/**
 * What the author declares to move a world one version forward.
 *
 * `TDigest` is the shape of this migration's own `survey` digest, inferred by
 * `worldMigration()`; a migration that declares no survey has none, and its
 * hooks are handed `undefined` where the digest would be.
 */
export interface WorldMigration<TDigest = unknown> {
  /**
   * THE STATE VERSION THIS MIGRATION READS.
   *
   * A world is migrated only when its own recorded version is exactly this.
   * Anything else is refused by name: a migration is written against a world
   * the author has seen, and running one against a world two versions back is
   * running it against a world nobody has.
   */
  readonly from: number;
  /**
   * ONE PARTITION, TRANSFORMED IN PLACE.
   *
   * Handed the element the partition's stored bytes deserialized to under the
   * NEW rules, and the name it lives under. Mutate it; the host writes it.
   *
   * Optional, because a version whose change is entirely in its queued events
   * is a real change and should not have to declare an empty function.
   */
  partition?(element: GameElement, ctx: WorldMigrationContext<TDigest>): void;
  /**
   * ONE QUEUED EVENT'S ARGUMENTS, ANSWERED FRESH.
   *
   * The arguments a scheduled event was frozen with are as opaque to a host as
   * a partition's bytes, and mean exactly as much to the new handler. Answer
   * what the new rules should see; answer the same object to leave it alone.
   */
  event?(event: MigratableEvent): Record<string, unknown>;
  /**
   * One source root, split into itself plus the roots it fans out into.
   *
   * Handed the same live element `partition` is, on the page that holds it, and
   * answers `name -> element` as `create` does. Those roots land in the same host
   * transaction as the page that derived them.
   *
   * It runs before `partition`, on the root exactly as stored, so it can carry the
   * stored payload into the new roots. A migration that declares both writes its
   * fan-out here and its remaining in-place work in `partition`.
   *
   * `ctx.existing` is every name the world holds plus every name derived so far on
   * this page, so a collision is refused by name rather than overwriting a live
   * partition, and a host that re-sends a page it already committed is refused too.
   * Derive new names from the source root's own name and no two source roots can
   * collide. Nothing is carried between pages; a global fact belongs in `survey`.
   */
  derive?(element: GameElement, ctx: WorldMigrationDeriveContext<TDigest>): Record<string, GameElement>;
  /**
   * Durable partition roots this version adds.
   *
   * Build the elements on the game as `world.genesis` does and answer them as
   * `name -> element`; the host records each as a new partition in the same write
   * that lands the transformed ones. `ctx.existing` is every name the world already
   * holds, so idempotence is a filter, and a name already taken is refused by name.
   * It may not remove a root.
   */
  create?(game: Game, ctx: WorldMigrationCreateContext<TDigest>): Record<string, GameElement>;
  /**
   * The whole world, once every root is in front of it.
   *
   * Runs last, with every root resident and none serialized: the existing ones,
   * transformed by `partition`, and the ones `create` just built. Read or write any
   * of them by name; the result lands in the migration's one transaction, so order
   * cannot matter. It may not add roots (that is `create`) or remove one.
   */
  finalize?(game: Game, ctx: WorldMigrationFinalizeContext): void;
  /**
   * The whole world, folded into one bounded value first: the bounded form of
   * `finalize`.
   *
   * Declaring it makes this migration pageable in two passes (survey every root, then
   * transform every root against the completed digest), so a world past any host's
   * call ceiling can still derive one root's value from another. Mutually exclusive
   * with `finalize`, refused where it is declared.
   */
  readonly survey?: WorldMigrationSurvey<TDigest>;
  /**
   * The original roots one root's transform reads, for an exact join that a bounded
   * digest cannot hold.
   *
   * A root's transform declares which other roots it reads, from its own name and
   * the completed digest, never its own contents, and the host sends those roots'
   * bytes with the page. `ctx.source(name)` answers each one as it was stored when
   * the migration began, whether or not an earlier page has transformed it, so the
   * answer does not depend on page order. A host must meet the contract in
   * `docs/persistent-worlds.md` before it may run a migration that declares this.
   *
   * Mutually exclusive with `finalize`, refused where it is declared.
   */
  readonly join?: WorldMigrationJoin<TDigest>;
}

/**
 * The bounded original-source join a transform declares.
 *
 * Declared per root and answered before that root is resident, so the host can
 * read what it must send before it sends it. Two roots may name the same source;
 * the host sends it once.
 */
export interface WorldMigrationJoin<TDigest> {
  /**
   * WHICH ORIGINAL ROOTS THIS ROOT'S TRANSFORM READS.
   *
   * Handed the root's NAME and the COMPLETED digest, and nothing else. Not the
   * element: a host asks this while it is deciding which bytes to load, so a
   * declaration that needed the root's own contents would be a declaration that
   * could only be answered after the load it is supposed to plan.
   *
   * Answer the names as an array -- `[]` for a root that reads none. A root may
   * not name ITSELF: the element the hook is handed IS its own original, and
   * asking a host to send a second copy of it is paying twice for one root.
   *
   * The same names on every call for the same (name, digest), because a host
   * that resumes a migration cold asks again and must be sent the same page.
   */
  sources(name: string, digest: TDigest): readonly string[];
  /**
   * The author's own ceiling on how many originals one root may name. Required.
   *
   * Checkable with nothing loaded, so a `sources` answer that grows with the world is
   * refused before a host has read a row. A host states no count ceiling of its own;
   * what binds it is `maxSourceBytes`.
   */
  readonly maxSources: number;
  /**
   * The most bytes the originals one root names may weigh, in aggregate. Required.
   *
   * The number a host admits a joining migration against: it refuses the version
   * outright if it cannot carry this beside one root, and while paging it stops
   * before writing anything if the real bytes exceed it. The library does not check
   * it.
   */
  readonly maxSourceBytes: number;
}

/**
 * A migration, with its digest type inferred.
 *
 * `world.migration` holds `WorldMigration<unknown>`, so an object literal written
 * straight into it hands every hook an `unknown` digest. Write it through here and
 * the digest type flows from `survey.initial` into `partition` and `create`:
 *
 *   migration: worldMigration({
 *     from: 1,
 *     survey: { initial: () => ({ total: 0 }), root: (d, e) => ..., maxBytes: 4096 },
 *     partition: (element, { digest }) => { element.share = digest.total; },
 *   })
 */
export function worldMigration<TDigest>(
  migration: WorldMigration<TDigest>,
): WorldMigration<TDigest> {
  return migration;
}

/** What the `finalize` hook is given: the whole world, by name. */
export interface WorldMigrationFinalizeContext {
  /**
   * One root, live and mutable, by the name it is stored under.
   *
   * Every root this world holds is resident by the time `finalize` runs --
   * the ones it already had, and the ones `create` just built -- so this
   * always answers, and a name the world does not hold is a refusal rather
   * than an `undefined` for the hook to branch on.
   */
  readonly partition: (name: string) => GameElement;
  /** Every root this world holds, existing and newly created, sorted. */
  readonly names: readonly string[];
  /** The version being left, and the one being arrived at. */
  readonly from: number;
  readonly to: number;
}

/** What the `create` hook is told about the world it is adding roots to. */
export interface WorldMigrationCreateContext<TDigest = unknown> {
  /** Every partition name this world already holds, so idempotence is a filter. */
  readonly existing: readonly string[];
  /**
   * The completed digest, when this migration declares a `survey`; `undefined`
   * otherwise. Every root the world holds was folded in before this ran.
   */
  readonly digest: TDigest;
  /** The version being left, and the one being arrived at. */
  readonly from: number;
  readonly to: number;
}

/**
 * What the `derive` hook is told about the source root it is splitting.
 *
 * `WorldMigrationContext` plus `existing`: every name the world holds and every
 * name already derived on this page, so idempotence is a filter.
 */
export interface WorldMigrationDeriveContext<TDigest = unknown>
  extends WorldMigrationContext<TDigest> {
  readonly existing: readonly string[];
}

/** What a migration is told about the thing it is transforming. */
export interface WorldMigrationContext<TDigest = unknown> {
  /** The partition's name, so one function can serve a world of many kinds. */
  readonly name: string;
  /**
   * The completed digest, when this migration declares a `survey`; `undefined`
   * otherwise.
   *
   * Every root was folded in before this root was transformed, so this root's new
   * value may depend on any other root's persisted value whatever order a host pages
   * in.
   */
  readonly digest: TDigest;
  /**
   * One original root this root's transform declared in `join.sources`.
   *
   * Answers the root as stored when the migration began, read-only, never the live
   * element another page may already have transformed. A name not declared in
   * `join.sources` is refused, and a migration that declares no `join` is refused by
   * name here.
   */
  readonly source: (name: string) => GameElement;
  /** The version being left, and the one being arrived at. */
  readonly from: number;
  readonly to: number;
}

/** What a host should do with a world whose stored version and bundle differ. */
export type MigrationPlan =
  | { readonly kind: "current" }
  | { readonly kind: "migrate"; readonly migration: WorldMigration; readonly from: number; readonly to: number }
  | { readonly kind: "refuse"; readonly refusal: WorldRefusal };

/**
 * WHETHER THIS WORLD MAY RUN THESE RULES, decided the same way by every host.
 *
 * `stored` is the version the world was last written under -- absent means 0,
 * the same default `boardsmith build` writes down. `declared` is the bundle's.
 */
export function planMigration(args: {
  readonly stored: number;
  readonly declared: number;
  readonly migration: WorldMigration | undefined;
}): MigrationPlan {
  const { stored, declared, migration } = args;
  if (stored === declared) return { kind: "current" };
  if (declared < stored) {
    return {
      kind: "refuse",
      refusal: migrationUnavailable(
        `This world was written under state version ${stored} and these rules declare ` +
          `${declared}, which is older. A world is never migrated backwards: the bytes it holds ` +
          "were written by rules that knew more about them than these do. Run the world on the " +
          "version it was left on, or publish a version that declares " +
          `${stored} or higher with a migration from it.`,
      ),
    };
  }
  if (migration === undefined) {
    return {
      kind: "refuse",
      refusal: migrationUnavailable(
        `This world was written under state version ${stored} and these rules declare ` +
          `${declared}, so they read its stored state differently -- and they declare no ` +
          "migration from it. Either publish these rules with " +
          `\`world.migration: { from: ${stored}, ... }\`, which says how the old bytes become ` +
          "the new ones, or leave `stateVersion` where it was, which says the old bytes are " +
          "already right. The world was not changed.",
      ),
    };
  }
  if (migration.from !== stored) {
    return {
      kind: "refuse",
      refusal: migrationUnavailable(
        `This world was written under state version ${stored}, and these rules declare a ` +
          `migration from ${migration.from}. A migration is one step, written against a world ` +
          "its author has seen -- running this one would be running it against a world nobody " +
          "has. Upgrade through the version it was written for, or declare a migration from " +
          `${stored}.`,
      ),
    };
  }
  return { kind: "migrate", migration, from: stored, to: declared };
}

// Refused when the bundle is read, so an author learns while writing it, not when a season fails to move.
export function assertWorldMigration(migration: unknown, stateVersion: number): void {
  const candidate = migration as Partial<WorldMigration>;
  assertMigrationFrom(candidate, stateVersion);
  for (const hook of ["partition", "derive", "create", "finalize"] as const) {
    assertHookIsFunction(candidate, hook);
  }
  assertWholeWorldBlocks(candidate);
  assertHookIsFunction(candidate, "event");
}

function assertMigrationFrom(candidate: Partial<WorldMigration>, stateVersion: number): void {
  if (!Number.isInteger(candidate.from) || (candidate.from as number) < 0) {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's `world.migration` declares no usable `from`. It is the state version the " +
        "migration READS -- a whole number from 0 up -- and a world is migrated only when its " +
        "own recorded version is exactly that.",
    );
  }
  if ((candidate.from as number) >= stateVersion) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle declares \`world.stateVersion: ${stateVersion}\` and a migration from ` +
        `${String(candidate.from)}. A migration moves a world FORWARD, so it must read a version ` +
        "older than the one these rules declare. If the old bytes are already right, the answer " +
        "is to leave `stateVersion` alone rather than to migrate from it to itself.",
    );
  }
}

const HOOK_IS_NOT_A_FUNCTION: Record<
  "partition" | "derive" | "create" | "finalize" | "event",
  string
> = {
  partition:
    "This bundle's `world.migration.partition` is not a function. It is handed one partition's " +
    "element and mutates it in place; leave it out entirely for a version whose change is " +
    "only in its queued events.",
  derive:
    "This bundle's `world.migration.derive` is not a function. It is handed ONE source root, " +
    "live and mutable, and answers the NEW partition roots that root splits into as " +
    "`name -> element` -- `{}` for a root that splits into none; leave it out for a version " +
    "where no existing root fans out into new ones.",
  create:
    "This bundle's `world.migration.create` is not a function. It is handed the game and the " +
    "names the world already holds, and answers the NEW partition roots to add as " +
    "`name -> element`; leave it out for a version that adds none.",
  finalize:
    "This bundle's `world.migration.finalize` is not a function. It is handed the game and an " +
    "accessor for every root this world holds -- transformed and newly created alike -- and " +
    "may write across them; leave it out for a version whose roots do not read one another.",
  event:
    "This bundle's `world.migration.event` is not a function. It is handed one queued event " +
    "and answers the arguments the new rules should see; leave it out to keep every queued " +
    "event's arguments as they are.",
};

function assertHookIsFunction(
  candidate: Partial<WorldMigration>,
  hook: keyof typeof HOOK_IS_NOT_A_FUNCTION,
): void {
  const declared = candidate[hook];
  if (declared !== undefined && typeof declared !== "function") {
    throw worldRefusal("bundle-not-a-world", HOOK_IS_NOT_A_FUNCTION[hook]);
  }
}

function assertWholeWorldBlocks(candidate: Partial<WorldMigration>): void {
  if (candidate.survey !== undefined && candidate.finalize !== undefined) throw surveyAndFinalize();
  assertSurvey(candidate.survey);
  if (candidate.join !== undefined && candidate.finalize !== undefined) throw joinAndFinalize();
  assertJoin(candidate.join);
}

function surveyAndFinalize(): WorldRefusal {
  return worldRefusal(
    "bundle-not-a-world",
    "This bundle's `world.migration` declares BOTH `survey` and `finalize`, and a host cannot " +
      "know which one to run. They are the same intent at different costs: `survey` is the " +
      "bounded form -- it folds every root into one digest a page at a time, so the migration " +
      "runs on a world of any size -- and `finalize` is the whole-world form, which needs every " +
      "root resident in one call and is therefore capped by whatever a host can hold. Keep " +
      "`survey` unless the derivation genuinely cannot be expressed as a fold, and then keep " +
      "`finalize` alone.",
  );
}

function assertSurvey(survey: unknown): void {
  if (survey === undefined) return;
  if (typeof survey !== "object" || survey === null || Array.isArray(survey)) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.migration.survey\` is not a survey block. It is ` +
        "`{ initial, root, maxBytes }`: `initial()` answers the digest before any root is folded " +
        "in, `root(digest, element, name)` folds ONE root into it, and `maxBytes` is your own " +
        "ceiling on the serialized digest. Leave it out for a migration whose roots do not read " +
        "one another.",
    );
  }
  const block = survey as Partial<WorldMigrationSurvey<unknown>>;
  if (typeof block.initial !== "function") {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's `world.migration.survey.initial` is not a function. It takes nothing and " +
        "answers the digest before any root has been folded in -- `() => ({ total: 0 })` -- and " +
        "whatever it answers must survive JSON, because a host persists the digest between " +
        "wakes.",
    );
  }
  if (typeof block.root !== "function") {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's `world.migration.survey.root` is not a function. It is handed the digest so " +
        "far, ONE root's element and that root's name, and answers the digest with that root " +
        "folded in. The element is read-only, and the fold must be order-independent: a host " +
        "reaches the roots in whatever order it reads them.",
    );
  }
  if (!Number.isInteger(block.maxBytes) || (block.maxBytes as number) < 1) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.migration.survey.maxBytes\` is ` +
        `${JSON.stringify(block.maxBytes)}, which is not a ceiling. It is a whole number of ` +
        "bytes, 1 or more: the largest the SERIALIZED digest may ever get. It is required " +
        "because an accumulator with no stated bound grows with the world, and the migration " +
        "that was supposed to fit stops fitting on the very world it was written for. The host " +
        "enforces its own ceiling as well, and a refusal says which of the two was hit.",
    );
  }
}

function joinAndFinalize(): WorldRefusal {
  return worldRefusal(
    "bundle-not-a-world",
    "This bundle's `world.migration` declares BOTH `join` and `finalize`, and the two answer the " +
      "same question at opposite costs. `finalize` is already handed every root in one call, so " +
      "it needs no join to reach another root -- and a join beside it would put a SECOND copy of " +
      "the world into the one call a large world already cannot make. Keep `join`, which reads " +
      "the originals it names a page at a time, unless the derivation genuinely needs every root " +
      "resident at once, and then keep `finalize` alone.",
  );
}

function assertJoin(join: unknown): void {
  if (join === undefined) return;
  if (typeof join !== "object" || join === null || Array.isArray(join)) {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's `world.migration.join` is not a join block. It is " +
        "`{ sources, maxSources, maxSourceBytes }`: `sources(name, digest)` answers which " +
        "ORIGINAL roots that root's transform reads, `maxSources` is your own ceiling on how " +
        "many one root may name, and `maxSourceBytes` is how much they may weigh together. " +
        "Leave it out for a migration whose roots do not read one another's stored records.",
    );
  }
  const block = join as Partial<WorldMigrationJoin<unknown>>;
  if (typeof block.sources !== "function") {
    throw worldRefusal(
      "bundle-not-a-world",
      "This bundle's `world.migration.join.sources` is not a function. It is handed ONE root's " +
        "name and the completed digest, and answers the names of the ORIGINAL roots that root's " +
        "transform reads -- `[]` for a root that reads none. It may not read the root itself: a " +
        "host asks this while it is deciding which bytes to load.",
    );
  }
  if (!Number.isInteger(block.maxSources) || (block.maxSources as number) < 1) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.migration.join.maxSources\` is ` +
        `${JSON.stringify(block.maxSources)}, which is not a ceiling. It is a whole number, 1 or ` +
        "more: the most originals any one root may name. It is required because a join whose " +
        "width grows with the world is the unbounded read this design refuses -- a host must fit " +
        "the root being transformed AND every original it names into one call.",
    );
  }
  if (!Number.isInteger(block.maxSourceBytes) || (block.maxSourceBytes as number) < 1) {
    throw worldRefusal(
      "bundle-not-a-world",
      `This bundle's \`world.migration.join.maxSourceBytes\` is ` +
        `${JSON.stringify(block.maxSourceBytes)}, which is not a ceiling. It is a whole number ` +
        "of bytes, 1 or more: the most the originals ONE root names may weigh together. It is " +
        "required because it is the figure a host admits this migration against -- a page " +
        "carries the root being transformed and every original it named inside one call, and " +
        "what decides whether that call can be made is their size. A host refuses a version " +
        "whose stated cost is past what one of its calls carries, before anything is written, " +
        "and holds the migration to this number while it pages.",
    );
  }
}

// Computed once, so the names a host is told to send and the names a hook may read are the same list.
export function declaredSources(
  root: string,
  answered: unknown,
  authorMax: number,
): readonly string[] {
  if (!Array.isArray(answered)) {
    throw migrationUnavailable(
      `This world's migration answered ${JSON.stringify(answered)} from \`join.sources\` for the ` +
        `root "${root}". It answers the ORIGINAL roots that root's transform reads, as an array ` +
        "of names -- `[]` for a root that reads none. The world was not changed.",
    );
  }
  for (const name of answered as readonly unknown[]) {
    if (typeof name !== "string" || name.length === 0) {
      throw migrationUnavailable(
        `This world's migration named ${JSON.stringify(name)} as an original source of the root ` +
          `"${root}". A source is the NAME a root is stored under, and a host reads a row by ` +
          "that name. The world was not changed.",
      );
    }
    if (name === root) {
      throw migrationUnavailable(
        `This world's migration named "${root}" as an original source of itself. The element the ` +
          "transform is handed IS that root's original -- `derive` runs on it exactly as stored, " +
          "and `partition` runs on it before anything else has -- so asking a host to send a " +
          "second copy is paying twice for one root. Drop it from `join.sources`. The world was " +
          "not changed.",
      );
    }
  }
  const unique = [...new Set(answered as readonly string[])].sort();
  if (unique.length > authorMax) {
    throw migrationUnavailable(
      `This world's migration named ${unique.length} original sources for the root "${root}", ` +
        `past the ceiling of ${authorMax} this migration declares in \`join.maxSources\`. A page ` +
        "must carry the root being transformed AND every original it names, inside one call: a " +
        "join whose width grows with the world is the unbounded read this design refuses. Join " +
        "against fewer roots per root -- a directory in `survey` can say WHICH few -- rather " +
        "than against all of them. Raising `join.maxSources` is the fix only if the originals " +
        "still weigh less than the `join.maxSourceBytes` this migration declares, which is what " +
        "a host admits it against. Running the migration again will not help. The world was not " +
        "changed.",
    );
  }
  return unique;
}

/**
 * One queued event's arguments under the new rules. A migration that declares no
 * `event` leaves every queued event alone.
 */
export function migratedArgs(
  migration: WorldMigration,
  event: MigratableEvent,
): Record<string, unknown> {
  if (migration.event === undefined) return { ...event.args };
  const answered = migration.event(event);
  if (typeof answered !== "object" || answered === null || Array.isArray(answered)) {
    throw migrationUnavailable(
      `This world's migration answered ${JSON.stringify(answered)} for the queued "${event.action}" ` +
        "event's arguments. An event's arguments are an object of named values -- the same shape " +
        "the event was scheduled with -- and a host cannot store anything else. The world was " +
        "not changed.",
    );
  }
  return answered;
}

// Checked before anything is written, so a tripped migration leaves the world on its old rules, playable.
export function assertCreatedRoots(
  built: unknown,
  existing: readonly string[],
): asserts built is Record<string, GameElement> {
  if (typeof built !== "object" || built === null || Array.isArray(built)) {
    throw migrationUnavailable(
      `This world's migration answered ${JSON.stringify(built)} from \`create\`. It answers the new ` +
        "partition roots as an object of `name -> element` -- the same shape `world.genesis` " +
        "answers -- and `{}` for a version that adds none. The world was not changed.",
    );
  }
  const taken = new Set(existing);
  for (const [name, element] of Object.entries(built as Record<string, unknown>)) {
    if (name.length === 0) {
      throw migrationUnavailable(
        "This world's migration answered a partition root with an empty name. A partition is " +
          "addressed by its name -- a command declares it, a view names it, the store keys it -- " +
          "so a nameless one could never be reached again. The world was not changed.",
      );
    }
    if (taken.has(name)) {
      throw migrationUnavailable(
        `This world's migration tried to create a partition named "${name}", which this world ` +
          "already holds. Creating it would replace a live partition's stored bytes with a fresh " +
          "element, which is not a migration, it is a deletion. `ctx.existing` lists every name " +
          "the world holds, so filter against it. The world was not changed.",
      );
    }
    if (typeof element !== "object" || element === null) {
      throw migrationUnavailable(
        `This world's migration answered ${JSON.stringify(element)} for the new partition ` +
          `"${name}". Each entry is the ELEMENT the hook created on the game, exactly as ` +
          "`world.genesis` answers them. The world was not changed.",
      );
    }
    taken.add(name);
  }
}

// An allocation no hook answered used to be dropped silently while the migration reported success (#246).
export function assertAnsweredAllocations(
  hook: "partition" | "derive" | "create" | "finalize",
  discarded: readonly string[],
): void {
  if (discarded.length === 0) return;
  const one = discarded.length === 1;
  const advice =
    hook === "partition"
      ? "`partition` transforms the root it was handed IN PLACE and cannot answer a new root. A " +
        "root an existing root splits into is `derive`'s answer; a root the whole version adds " +
        "is `create`'s; and an element built INSIDE the root this hook was handed is that root's " +
        "own bytes and needs no answer at all."
      : hook === "derive"
        ? "`derive` registers a new root only by ANSWERING it, as `name -> element`. Put it in " +
          "that answer, or build it INSIDE the root this hook was handed, where it is that " +
          "root's own bytes."
        : hook === "create"
          ? "`create` registers a new root only by ANSWERING it, as `name -> element`. Put it in " +
            "that answer, or build it inside a root that is already there."
          : "`finalize` writes ACROSS the roots that already exist and cannot answer a new one. " +
            "A root the version adds is `create`'s answer; anything else belongs inside a root " +
            "that is already there.";
  throw migrationUnavailable(
    `This world's migration allocated ${one ? "a top-level element" : `${discarded.length} top-level elements`} ` +
      `in its \`${hook}\` hook and never answered ${one ? "it as a partition root" : "them as partition roots"}: ` +
      `${discarded.join(", ")}. ${advice} An element that hangs from the game root and is no ` +
      "partition is serialized by nothing, so a header rewritten to reference it would point at " +
      "bytes that never reach storage -- which is why this is a refusal rather than a dropped " +
      "element. The world was not changed.",
  );
}
