// Declare then apply: the child isolate has no bindings, so it is told what to adopt and never reads storage itself.
import type {
  WorldWalkAnswers,
  StoredPartition,
  WorldDispatchNeeds,
  WorldDispatchWhen,
  WorldPartitionSource,
  WorldActionOffer,
  WorldCommand,
  WorldCommandResult,
  WorldEngine,
  WorldEventStamp,
  WorldOfferStamp,
} from "./contract.js";
import type { Game, GameElement } from "../engine/index.js";
import type {
  WorldMigration,
  WorldMigrationCreateContext,
  WorldMigrationJoin,
  WorldMigrationSurvey,
} from "./migration.js";
import { declaredSources } from "./migration.js";
import { WorldRefusal, migrationUnavailable, unknownWorldFixture, worldRefusal } from "./refusals.js";
import { PlayerFacingError } from "../engine/errors.js";
import { withDevDetail } from "../engine/action/rules-error.js";

/** A scheduled event's timing, or `null` for a player's command. */
export type WorldTiming = { readonly due: number; readonly missedCount: number } | null;

/**
 * A WORLD'S DURABLE ID ALLOCATION, reported with the bytes it was minted for
 * (ShufflewickPub #377).
 *
 * Element ids outlive the process that minted them and only a fraction of the
 * partitions holding them is ever resident, so the counter cannot be rebuilt
 * from residency: a host that hydrated one room out of five would restart the
 * counter beneath the other four. Every operation that MINTS therefore reports
 * the next id the world may use, and a host writes that number in the same
 * transaction as the partitions -- so "stored a new root, lost the stamp" is
 * not a state that can exist.
 *
 * It comes back in as `WorldRunnerOptions.nextElementId` on the next wake.
 */
export interface WorldAllocation {
  /** The next element id this world may mint. Only ever goes up. */
  readonly nextElementId: number;
}

/** What genesis produces: the world's first partitions, and its first stamp. */
export interface WorldGenesis extends WorldAllocation {
  readonly partitions: Record<string, StoredPartition>;
}

/** One on-demand root, and the stamp that must be written beside it (#377). */
export interface WorldCreatedPartition extends WorldAllocation {
  readonly partition: StoredPartition;
}

function bytesFor(names: readonly string[], written: Record<string, string>): Record<string, string> {
  const partitions: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const name of names) partitions[name] = written[name] as string;
  return partitions;
}

function createdFrom(
  created: Record<string, { parentId: number }>,
  written: Record<string, string>,
): Record<string, StoredPartition> {
  const records: Record<string, StoredPartition> = Object.create(null) as Record<
    string,
    StoredPartition
  >;
  for (const [name, record] of Object.entries(created)) {
    records[name] = {
      parentId: record.parentId,
      json: JSON.parse(written[name] as string) as StoredPartition["json"],
    };
  }
  return records;
}

// One measurement for digests in both directions, so the ceilings cannot drift; the refusal names whose bound was hit (#255).
function assertDigestBytes(json: string, authorBound: number, hostBound: number | undefined): void {
  const size = new TextEncoder().encode(json).length;
  const hostIsLower = hostBound !== undefined && hostBound < authorBound;
  const bound = hostIsLower ? (hostBound as number) : authorBound;
  if (size > bound) {
    throw migrationUnavailable(
      `This world's migration accumulated a digest of ${size} bytes, past the ${bound}-byte ` +
        `ceiling ${
          hostIsLower
            ? "THIS HOST puts on a migration digest. It is lower than this migration's own " +
              `\`survey.maxBytes\` of ${authorBound}, so raising that would change nothing`
            : "this migration declares in `survey.maxBytes`"
        }. A survey is a FOLD, not a collection: it exists so a world of any size can be ` +
        "migrated in bounded memory, and a digest that grows with the world is the unbounded " +
        "accumulator this design refuses to allow. Fold the roots into the fact you actually " +
        "need -- a total, a maximum, a count per kind -- rather than a record per root. Running " +
        "the migration again will not help: the same world folds to the same size. The world " +
        "was not changed.",
    );
  }
}

// Measured after serializing: the only honest size is the bytes the host will persist.
function serializedDigest(
  digest: unknown,
  authorBound: number,
  hostBound: number | undefined,
): string {
  const json = JSON.stringify(digest);
  if (json === undefined) {
    throw migrationUnavailable(
      "This world's migration answered a digest that does not survive JSON. A host persists the " +
        "digest between wakes and hands it back to the next call, so it has to be made of plain " +
        "values -- objects, arrays, numbers, strings, booleans and null. `undefined`, a " +
        "function, a Map, a Set and a class instance are not among them. The world was not " +
        "changed.",
    );
  }
  assertDigestBytes(json, authorBound, hostBound);
  return json;
}

function digestMissing(): WorldRefusal {
  return migrationUnavailable(
    "This migration declares `survey`, and this `transform` pass was handed no digest. Every " +
      "root's new value is a function of the COMPLETED fold, so there is nothing to transform " +
      "against until the survey pass has seen every root. Run the survey pass over every page " +
      "and hand its answer back as `digest`. The world was not changed.",
  );
}

function createdRoots(
  engine: WorldEngine,
  hooks: WorldMigrationHooks,
  paged: boolean,
  ctx: WorldMigrateContext,
  hookCtx: WorldMigrationCreateContext,
): Record<string, StoredPartition> {
  if (paged && ctx.runCreate !== true) return {};
  return engine.createMigratedPartitions(
    (game) => hooks.create?.(game, hookCtx) ?? {},
    hookCtx.existing,
  );
}

// Split before partition, so a new root gets the stored payload, not one the in-place transform rewrote (#246).
function deriveRoots(
  engine: WorldEngine,
  hooks: WorldMigrationHooks,
  page: readonly string[],
  existing: readonly string[],
  hookCtx: { readonly from: number; readonly to: number; readonly digest: unknown },
  sourceFor: (root: string) => (name: string) => GameElement,
): Record<string, StoredPartition> {
  const derived: Record<string, StoredPartition> = Object.create(null) as Record<
    string,
    StoredPartition
  >;
  const derive = hooks.derive;
  if (derive === undefined) return derived;
  const taken = [...existing];
  for (const name of page) {
    const built = engine.migrateDerive(
      name,
      (element) =>
        derive(element, {
          name,
          existing: [...taken].sort(),
          ...hookCtx,
          source: sourceFor(name),
        }),
      taken,
    );
    for (const [derivedName, record] of Object.entries(built)) {
      derived[derivedName] = record;
      taken.push(derivedName);
    }
  }
  return derived;
}

function mergedRoots(
  derived: Record<string, StoredPartition>,
  created: Record<string, StoredPartition>,
): Record<string, StoredPartition> {
  const all: Record<string, StoredPartition> = Object.create(null) as Record<
    string,
    StoredPartition
  >;
  for (const [name, record] of Object.entries(derived)) all[name] = record;
  for (const [name, record] of Object.entries(created)) all[name] = record;
  return all;
}

// One normalization of join.sources, so what the host loads and what a hook may read are the same list (#275).
function declaredPerRoot(
  join: WorldMigrationJoin<unknown>,
  page: readonly string[],
  digest: unknown,
): Map<string, readonly string[]> {
  const declared = new Map<string, readonly string[]>();
  for (const name of page) {
    declared.set(name, declaredSources(name, join.sources(name, digest), join.maxSources));
  }
  return declared;
}

function sourceUnion(declared: ReadonlyMap<string, readonly string[]>): readonly string[] {
  const union = new Set<string>();
  for (const names of declared.values()) for (const name of names) union.add(name);
  return [...union].sort();
}

// Both directions: a missing original is an unloaded read; an extra one means host and runner disagree on the page.
function assertSourceBytes(
  supplied: Readonly<Record<string, StoredPartition>> | undefined,
  wanted: readonly string[],
): Readonly<Record<string, StoredPartition>> {
  if (supplied === undefined) {
    throw migrationUnavailable(
      "This migration declares `join`, so a transform page carries the ORIGINAL bytes of the " +
        "roots it reads, and this call carried none. Ask `migrationSources()` which originals " +
        "this page's roots declare, read each one AS IT WAS WHEN THE MIGRATION BEGAN -- not as " +
        "an earlier page has since rewritten it -- and send them as `sources`. A host that " +
        "cannot serve the originals of roots it has already written cannot run this migration. " +
        "The world was not changed.",
    );
  }
  const sent = Object.keys(supplied).sort();
  const missing = wanted.filter((name) => !(name in supplied));
  const extra = sent.filter((name) => !wanted.includes(name));
  if (missing.length === 0 && extra.length === 0) return supplied;
  throw migrationUnavailable(
    `This transform page was sent originals that are not the ones its roots declared. ` +
      `${missing.length === 0 ? "" : `Not sent: ${missing.join(", ")}. `}` +
      `${extra.length === 0 ? "" : `Sent and not declared: ${extra.join(", ")}. `}` +
      "`migrationSources()` answers the exact list for a page, from the same declaration this " +
      "call checks against, so the two part only when a host sends a page it asked about with a " +
      "different digest or a different set of roots. The world was not changed.",
  );
}

function joinSources(
  declared: ReadonlyMap<string, readonly string[]> | undefined,
  sent: Readonly<Record<string, StoredPartition>> | undefined,
  whole: Readonly<Record<string, StoredPartition>> | undefined,
): Readonly<Record<string, StoredPartition>> {
  if (declared === undefined) return {};
  const wanted = sourceUnion(declared);
  if (sent !== undefined || whole === undefined) return assertSourceBytes(sent, wanted);
  const absent = wanted.filter((name) => !(name in whole));
  if (absent.length > 0) {
    throw migrationUnavailable(
      `This migration's \`join.sources\` names ${absent.length === 1 ? "a root" : "roots"} this ` +
        `world does not hold: ${absent.join(", ")}. Change \`join.sources\` to name only roots ` +
        "the world holds when the migration begins. The world was not changed.",
    );
  }
  return Object.fromEntries(wanted.map((name) => [name, whole[name]!]));
}

// A read outside the root's declared sources is refused, or the page a host sends would depend on what hooks do.
function sourceReader(
  read: (name: string) => GameElement,
  root: string,
  declared: readonly string[],
): (name: string) => GameElement {
  return (name) => {
    if (!declared.includes(name)) {
      throw migrationUnavailable(
        `This world's migration read the original of "${name}" while transforming "${root}", ` +
          `which did not declare it. \`join.sources("${root}", digest)\` answered ` +
          `${declared.length === 0 ? "nothing" : declared.join(", ")}, and that answer is what ` +
          "the host loaded this page against -- so these bytes are not here to be read. Name " +
          "every original a root reads, from its name and the digest alone. The world was not " +
          "changed.",
      );
    }
    return read(name);
  };
}

function joinUndeclared(name: string, root: string): WorldRefusal {
  return migrationUnavailable(
    `This world's migration read the original of "${name}" while transforming "${root}", and it ` +
      "declares no `join` block. `ctx.source` answers another root's STORED bytes, and a host " +
      "only sends those for a migration that declared which roots need them: add " +
      "`join: { sources: (name, digest) => [...], maxSources: n, maxSourceBytes: b }`. The world " +
      "was not changed.",
  );
}

// Needs every root resident, so a host that must page is refused before here.
function finalizeAcross(
  engine: WorldEngine,
  hooks: WorldMigrationHooks,
  names: readonly string[],
  ctx: WorldMigrateContext,
): void {
  const finalize = hooks.finalize;
  if (finalize === undefined) return;
  engine.migrateFinalize((game, partition) => {
    finalize(game, { partition, names, from: ctx.from, to: ctx.to });
  });
}

function foldPage(
  engine: WorldEngine,
  survey: WorldMigrationSurvey<unknown>,
  page: readonly string[],
  carried: string | undefined,
): unknown {
  let digest = carried === undefined ? survey.initial() : (JSON.parse(carried) as unknown);
  for (const name of page) {
    digest = engine.surveyPartition(name, (element) => survey.root(digest, element, name));
  }
  return digest;
}

function surveyPass(
  engine: WorldEngine,
  survey: WorldMigrationSurvey<unknown>,
  page: readonly string[],
  ctx: WorldMigrateContext,
): WorldMigrated & { partitions: Record<string, never>; created: Record<string, never> } {
  return {
    partitions: {},
    created: {},
    digest: serializedDigest(
      foldPage(engine, survey, page, ctx.digest),
      survey.maxBytes,
      ctx.maxDigestBytes,
    ),
    nextElementId: engine.nextElementId(),
  };
}

// A carried digest is measured again: this wake's host ceiling may be lower than the one it was folded against (#255).
function completedDigest(
  engine: WorldEngine,
  survey: WorldMigrationSurvey<unknown>,
  page: readonly string[],
  ctx: WorldMigrateContext,
  paged: boolean,
): unknown {
  if (!paged) {
    const digest = foldPage(engine, survey, page, ctx.digest);
    serializedDigest(digest, survey.maxBytes, ctx.maxDigestBytes);
    return digest;
  }
  if (ctx.digest === undefined) throw digestMissing();
  assertDigestBytes(ctx.digest, survey.maxBytes, ctx.maxDigestBytes);
  return JSON.parse(ctx.digest) as unknown;
}

// Refused, not guessed: guessing would transform against a fold that has not finished.
function assertPassNaming(
  hooks: WorldMigrationHooks,
  paged: boolean,
  ctx: WorldMigrateContext,
): void {
  if (paged && hooks.finalize !== undefined) {
    throw migrationUnavailable(
      "This migration declares `finalize`, which is handed the WHOLE world once every root is " +
        "resident, so it cannot be run a page at a time. A host that must page has to send every " +
        "root in one call, or the migration has to stop deriving one root's value from another.",
    );
  }
  if (hooks.join === undefined && ctx.sources !== undefined) {
    throw migrationUnavailable(
      "This call was sent original source roots to join against, and this migration declares no " +
        "`join` -- so no hook can read one and every byte of them is page room something else " +
        "needed. Ask `migrationShape()` before running a migration: only a shape carrying " +
        "`joins` is sent originals. The world was not changed.",
    );
  }
  if (hooks.survey === undefined) {
    if (ctx.pass !== undefined) {
      throw migrationUnavailable(
        "This call names a migration `pass`, and this migration declares no `survey` -- so it has " +
          "only one pass and there is nothing for the name to select. Ask `migrationShape()` before " +
          "running a migration: only a `\"survey\"` shape is run in two passes. The world was not " +
          "changed.",
      );
    }
    return;
  }
  assertSurveyPassNaming(paged, ctx);
}

function assertSurveyPassNaming(paged: boolean, ctx: WorldMigrateContext): void {
  if (paged && ctx.pass === undefined) {
    throw migrationUnavailable(
      "This migration declares `survey`, so a paged run of it is TWO PASSES and this call named " +
        "neither. Send every page with `pass: \"survey\"` first, carrying the digest forward, and " +
        "only once every root has been folded in send the pages again with `pass: \"transform\"` " +
        "and that digest. Transforming against a half-folded world is the ordering this design " +
        "exists to remove. The world was not changed.",
    );
  }
  if (ctx.pass !== "survey") return;
  if (ctx.runCreate === true) {
    throw migrationUnavailable(
      "This call is a `survey` pass and also asked to create this version's new roots. A survey " +
        "pass writes nothing at all -- that is what makes it safe to run over a world a page at a " +
        "time -- and a root created before the fold finished would be built from a partial world. " +
        "Pass `runCreate: true` on exactly one `transform` page instead. The world was not changed.",
    );
  }
  if (ctx.sources !== undefined) {
    throw migrationUnavailable(
      "This call is a `survey` pass and was also sent original source roots to join against. A " +
        "survey folds every root in the world exactly once and writes nothing -- it has every " +
        "root's own bytes in front of it already -- so the originals are bytes the fold would " +
        "never read and page room it did not need. Send them on the `transform` pages, which are " +
        "the pages that join. The world was not changed.",
    );
  }
}

/**
 * WHAT ONE `migrateAll` CALL IS (ShufflewickPub #402).
 *
 * `from`/`to` are the version gap, and are all a whole-world migration needs.
 *
 * A PAGE adds the other two. `allNames` is every root the WORLD holds, not the
 * page: `create` must know which names are taken, and a refusal has to be about
 * the world. `runCreate` says whether this is the call that adds the version's
 * new roots -- exactly one page may, or a migration that adds a root would add
 * it once per page.
 *
 * Paging is refused outright when the migration declares `finalize`, which is
 * handed the whole world once every root is resident (#379). That hook is the
 * reason a migration cannot always page, and the presence of it is the whole
 * declaration -- an author who does not derive one root's value from another
 * writes no `finalize`, and their migration pages without saying anything.
 */
export interface WorldMigrateContext {
  readonly from: number;
  readonly to: number;
  readonly allNames?: readonly string[];
  readonly runCreate?: boolean;
  /**
   * WHICH OF A BOUNDED MIGRATION'S TWO PASSES THIS CALL IS (#449).
   *
   * Required on every PAGED call of a migration that declares `survey`, and
   * meaningless on any other: `"survey"` folds the roots in this page into the
   * digest and writes nothing, `"transform"` transforms them against the
   * COMPLETED digest. A paged survey migration with no pass named is refused
   * rather than run, because transforming against a half-folded world is the
   * exact bug the fold exists to remove.
   *
   * An UNPAGED call needs none: the whole world is in front of it, so the fold
   * and the transform are one call.
   */
  readonly pass?: WorldMigratePass;
  /**
   * THE DIGEST SO FAR, AS THE HOST PERSISTED IT (#449).
   *
   * JSON, because it crosses a host's wakes and an isolate boundary and a
   * ceiling is stated in bytes. Absent on the FIRST survey page, where the
   * migration's own `survey.initial()` is the starting value; required on
   * every `"transform"` call, where it is the finished fold.
   */
  readonly digest?: string;
  /**
   * THE HOST'S OWN CEILING ON THE SERIALIZED DIGEST, IN BYTES (#449).
   *
   * The author states one in `survey.maxBytes` and the host may state a lower
   * one here; whichever is smaller is enforced, and the refusal says which of
   * the two it was so nobody tunes the wrong number.
   */
  readonly maxDigestBytes?: number;
  /**
   * THE ORIGINAL BYTES THIS PAGE'S ROOTS DECLARED THEY READ (#275).
   *
   * Exactly what `migrationSources()` answered for this page, by name, as the
   * roots were stored WHEN THE MIGRATION BEGAN -- not as some earlier page has
   * since rewritten them. A transform page of a migration that declares `join`
   * is refused without this, and refused when what it carries is not that
   * answer, because a page loaded against one list and read against another is
   * a page whose result depends on which host ran it.
   *
   * Meaningless on a survey pass, which reads every root anyway, and on a
   * migration that declares no `join`. An unpaged call may omit it: its
   * originals are taken from the roots the call was handed (#787).
   */
  readonly sources?: Readonly<Record<string, StoredPartition>>;
}

/**
 * WHAT `migrationSources()` IS ASKED (#275).
 *
 * The page's names and the completed digest, which is the whole of what a join
 * may be declared from -- deliberately not the bytes, because this is the call
 * a host makes to find out WHICH bytes to read.
 */
export interface WorldMigrationSourcesContext {
  /** The finished fold, as the host persisted it, for a migration that
   *  declares `survey`. Absent for one that declares none. */
  readonly digest?: string;
}

/** Which pass of a bounded cross-root migration a call is (#449). */
export type WorldMigratePass = "survey" | "transform";

/**
 * WHAT SHAPE A MIGRATION IS, so a host knows how to run it (#449).
 *
 * This used to be `migrationNeedsEveryRoot(): boolean`, which could only tell
 * two of the three apart -- and the third is the one a large world needs:
 *
 *   "independent"  -- every root transforms from itself alone. Page it in any
 *                     order, one pass, nothing carried between calls.
 *   "survey"       -- pageable in TWO passes: fold every root into the digest,
 *                     then transform every root against the completed digest.
 *                     `maxDigestBytes` is the author's own stated ceiling, so a
 *                     host can pick the lower of it and its own up front.
 *   "whole-world"  -- `finalize`, which needs every root resident in ONE call.
 *                     A world bigger than the host's ceiling cannot run it, and
 *                     the host has to say so rather than discover it.
 */
export type WorldMigrationShape =
  | { readonly kind: "independent"; readonly joins?: WorldMigrationJoins }
  | {
      readonly kind: "survey";
      readonly maxDigestBytes: number;
      readonly joins?: WorldMigrationJoins;
    }
  | { readonly kind: "whole-world" };

/**
 * THAT THIS MIGRATION READS ORIGINAL ROOTS, and how wide a read may be (#275).
 *
 * Orthogonal to the pass structure above rather than a fourth kind of it: a
 * join changes what ONE transform page must carry, not how many passes there
 * are, so either pageable shape may declare one. `whole-world` never does --
 * `finalize` and `join` are mutually exclusive at declaration.
 *
 * A host that sees this must do two things it otherwise need not, and a host
 * that cannot do both may not run the migration at all: ask
 * `migrationSources()` which originals each transform page needs, and serve
 * those originals AS THEY WERE WHEN THE MIGRATION BEGAN, however many roots it
 * has already rewritten.
 *
 * BOTH NUMBERS ARE THE AUTHOR'S, and only one of them is a host's business
 * (ShufflewickPub #487). `maxSources` bounds the WIDTH, and a host needs no
 * opinion on it -- it is already enforced here, with nothing loaded.
 * `maxSourceBytes` is the stated COST: the most the originals one root names
 * may weigh together, which is what a host admits the migration against before
 * it writes a marker and holds it to while it pages. A host that derives a
 * count ceiling of its own is pricing every original as a maximal root, and
 * #487 is the join that fit and was refused for it.
 */
export interface WorldMigrationJoins {
  readonly maxSources: number;
  readonly maxSourceBytes: number;
}

/**
 * ONE CHECKPOINT'S BYTES, AND THE STAMP THAT PRODUCED THEM (#224).
 *
 * #377 named three roads that mint -- genesis, on-demand creation, migration --
 * and left out the one every game takes: `room.create(...)` inside an action
 * advances the same counter. A host that wrote a grown partition and kept its
 * older stamp handed the next fresh runner a number below ids the store already
 * held, and `adoptSubtree` refused the bytes that host had itself just written.
 *
 * So a checkpoint cannot answer bytes without its stamp. The two land in the
 * same transaction for the same reason genesis's do.
 */
export interface WorldSerialized extends WorldAllocation {
  readonly partitions: Record<string, string>;
}

/**
 * EVERYTHING ONE MIGRATION PRODUCED, for the host's single transaction (#379).
 *
 * `partitions` is every root the world already held, serialized after every
 * hook has run; `created` is the NEW roots this call produced -- the ones this
 * version adds through `create`, and the ones this page's own source roots split
 * into through `derive` (#246) -- with the parent each hangs from; `nextElementId` is the allocation stamp those new roots were
 * minted from (#377). All three land together or none of them does.
 */
export interface WorldMigrated extends WorldAllocation {
  readonly partitions: Record<string, string>;
  readonly created: Record<string, StoredPartition>;
  /**
   * THE DIGEST THIS SURVEY PASS ACCUMULATED, as JSON (#449).
   *
   * Present only on a `"survey"` pass, which writes nothing: `partitions` and
   * `created` are both empty there, and this is the whole of its answer. The
   * host persists it and hands it back as `WorldMigrateContext.digest` on the
   * next page, and on every transform call.
   */
  readonly digest?: string;
}

interface WorldRootBuilders {
  genesis(): Record<string, StoredPartition>;
  fixture(name: string): Record<string, StoredPartition>;
}

const NO_ROOTS: WorldRootBuilders = {
  genesis: () => ({}),
  fixture: (name) => {
    throw unknownWorldFixture(name, []);
  },
};

// Handed in because the runner holds the engine, and only createWorld holds both the game and the declaration.
export type WorldMigrationHooks = Readonly<
  Pick<WorldMigration, "partition" | "derive" | "create" | "finalize" | "survey" | "join">
>;

/**
 * ONE COMMAND, AS THE PARENT HANDS IT ACROSS THE BOUNDARY.
 *
 * An object rather than five positional arguments, because everything on it is
 * a fact the child cannot derive and the list grows with each one the platform
 * takes ownership of -- `arrivedAt` and `allowance` are the two most recent,
 * and a caller that transposed a pair of numbers would arm a timer at the wrong
 * instant with no type error anywhere.
 */
export interface WorldApplyRequest extends WorldEventStamp {
  readonly player: string | null;
  readonly command: WorldCommand;
  readonly timing: WorldTiming;
  /** The platform's stamped instant for this command (#57). A scheduled
   *  event's clock is its own `due` and comes from `timing` instead. */
  readonly arrivedAt: number;
}

/**
 * What `declare` answers.
 *
 * `needs` is what the parent must send, NOT everything the command names --
 * the child subtracts what it already holds, so the steady state is an empty
 * list and no storage read at all.
 */
export interface WorldDeclaration {
  readonly needs: readonly string[];
}

/**
 * WHY ONE PLAYER GOT NO VIEW, IN THE FORM THE ENVELOPE ALREADY CARRIES (#310).
 *
 * The same two fields `world-runner-entry.ts` puts on a refused answer, and
 * deliberately so: the CODE is what crosses the boundary, an absent code is an
 * unclassified throw and therefore the game's, and the parent has one mapping
 * from code to `reason` rather than two that can drift.
 *
 * It exists because the read path answers an AUDIENCE. A view is one seat's, so
 * a failure computing one is one seat's too -- and until #310 it was thrown out
 * of the whole batch's work, which refused every other watcher in the window and
 * told each of them whatever the failing seat's error said about that player.
 */
export interface WorldViewRefusal {
  readonly code?: string;
  readonly message: string;
}

/**
 * What `declareViews` answers: the union the parent must load, and the players
 * whose declaration would not run.
 *
 * THE UNION IS STILL ONE CALL. A player whose `world.view` throws is recorded
 * and skipped rather than aborting the loop, so the declaration costs exactly
 * the round trip it always did -- splitting it per player is what would put
 * back the O(watchers) child calls #114 removed.
 */
export interface WorldViewNeeds extends WorldDeclaration {
  readonly refused: Readonly<Record<string, WorldViewRefusal>>;
}

/** What `viewsFor` answers: a view for each player it could project, and a
 *  refusal for each it could not. Both, because a batch is a set of separate
 *  answers that happen to share a round trip. */
export interface WorldViews {
  /**
   * EACH DISTINCT VIEW, ONCE (ShufflewickPub #408).
   *
   * This used to be `views: Record<player, unknown>`, which said the same
   * answer as many times as there were seats reading it -- 18.5 MB for a
   * 500-seat announcement in a public room, stringified here and parsed again
   * in the parent, for 500 copies of one body. Nothing about the viewer is in a
   * view any more, so the copies are copies; `of` says whose is whose, and the
   * parent encodes one frame per distinct body instead of one per watcher.
   */
  readonly bodies: readonly unknown[];
  /**
   * Which body each answered player holds, as an index into `bodies`, and that
   * player's own ids for the placeholders in it, which no shared body carries
   * (#1207). `seatView(bodies[at], placeholders)` is the player's view.
   */
  readonly of: Record<string, { readonly at: number; readonly placeholders: readonly number[] }>;
  readonly refused: Record<string, WorldViewRefusal>;
}

// world-runner-entry.ts's catch writes the same pair for a whole call, and the parent reads both alike.
function viewRefusalOf(error: unknown): WorldViewRefusal {
  if (error instanceof WorldRefusal) return { code: error.code, message: error.message };
  if (error instanceof PlayerFacingError) return { message: error.message };
  // ANY OTHER THROW IS A BUG: its text goes to the log, and to the player only in dev, as an action's does (#793, #47).
  return { message: withDevDetail("This view could not be shown because of an error in the game's rules.", error) };
}

// The first bug is logged once with a count: hundreds of seats sharing one broken view is one defect (#793).
function viewRefusalsOf(failures: ReadonlyArray<readonly [string, unknown]>): Record<string, WorldViewRefusal> {
  const refused: Record<string, WorldViewRefusal> = {};
  const bugs = failures.filter(([, error]) => !(error instanceof WorldRefusal || error instanceof PlayerFacingError));
  for (const [player, error] of failures) refused[player] = viewRefusalOf(error);
  if (bugs.length > 0) {
    console.error(`[BoardSmith] A world view failed for ${bugs.length} seat${bugs.length === 1 ? "" : "s"}; the first error:`, bugs[0]![1]);
  }
  return refused;
}

// A view naming fewer partitions than last round is refused: event audiences assume more as more loads (#936, #717).
function viewRound(
  engine: WorldEngine,
  player: string,
  rounds: Map<string, readonly string[] | WorldRefusal>,
  loaded: readonly string[],
): readonly string[] {
  const earlier = rounds.get(player);
  if (earlier instanceof WorldRefusal) throw earlier;
  const named = engine.viewPartitions(player);
  const dropped = earlier?.filter((name) => !named.includes(name)) ?? [];
  if (dropped.length > 0) {
    const refusal = viewDroppedPartition(dropped, loaded);
    rounds.set(player, refusal);
    throw refusal;
  }
  rounds.set(player, named);
  return named;
}

function viewDroppedPartition(dropped: readonly string[], loaded: readonly string[]): WorldRefusal {
  const quote = (names: readonly string[]) => {
    const quoted = names.map((name) => `"${name}"`);
    return quoted.length === 1 ? quoted[0]! : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)!}`;
  };
  return worldRefusal(
    "view-dropped-partition",
    `This world's \`world.view\` named ${quote(dropped)} in one round of a look and dropped ` +
      `${dropped.length === 1 ? "it" : "them"} in the next, after ${quote(loaded)} loaded. A view may name more ` +
      `partitions as more is loaded, never fewer, because who hears an event is judged against ` +
      `only what a command declared. Keep naming ${quote(dropped)} alongside what the loaded ` +
      `partitions add.`,
  );
}

/**
 * The store the engine reads through INSIDE the child.
 *
 * It never reaches anywhere. The parent fills it immediately before the
 * command that needs it, so by the time `ensureResident` asks, the answer is
 * already in memory -- which is what lets an interface designed around an
 * asynchronous read work across a boundary that permits no I/O.
 *
 * Entries are dropped once adopted. The engine holds the live subtree from
 * then on, and keeping the bytes too would mean the child carried a second
 * copy of every resident partition for the lifetime of the world.
 */
export interface InlinedPartitionStore extends WorldPartitionSource {
  /** Accept what the parent sent for the command about to run. */
  provide(partitions: Readonly<Record<string, StoredPartition>>): void;
  /** Whether this store can already answer for `name`, which is what
   *  `declare` subtracts so the parent never re-sends a resident partition. */
  holds(name: string): boolean;
  /**
   * Forget that `name` was ever adopted (#43).
   *
   * EVICTION'S OTHER HALF, and it is not optional. `holds` is what `declare`
   * subtracts, so a store that still claimed an evicted partition would make
   * the parent send nothing for it -- and the engine, asked to adopt from a
   * store whose bytes were dropped at adoption time, has nothing to adopt. The
   * partition is then neither resident nor obtainable, which is a world that
   * has silently lost a room.
   */
  forget(name: string): void;
}

export function createInlinedPartitionStore(): InlinedPartitionStore {
  const pending = new Map<string, StoredPartition>();
  // Bytes are dropped once adopted, or the child would hold a second copy of every resident partition.
  const adopted = new Set<string>();

  return {
    provide(partitions) {
      for (const [name, partition] of Object.entries(partitions)) {
        pending.set(name, partition);
      }
    },
    holds(name) {
      return adopted.has(name) || pending.has(name);
    },
    forget(name) {
      adopted.delete(name);
      pending.delete(name);
    },
    async read(name) {
      const partition = pending.get(name);
      if (!partition) return undefined;
      pending.delete(name);
      adopted.add(name);
      return partition;
    },
  };
}

// Genesis-built partitions live only in the engine, never the store, so declare must subtract these too (#217).
function residentNames(engine: WorldEngine): Set<string> {
  return new Set(engine.residency().map((partition) => partition.name));
}

// Bytes for a resident partition are dropped: ensureResident ignores them, and kept they pin a second copy (#217).
async function adopt(
  engine: WorldEngine,
  store: InlinedPartitionStore,
  supplied: Readonly<Record<string, StoredPartition>>,
): Promise<void> {
  const resident = residentNames(engine);
  const fresh: Record<string, StoredPartition> = Object.create(null) as Record<
    string,
    StoredPartition
  >;
  for (const [name, partition] of Object.entries(supplied)) {
    if (!resident.has(name)) fresh[name] = partition;
  }
  store.provide(fresh);
  await engine.hydrate(Object.keys(fresh));
}

// Every declare path subtracts with this one predicate, so they agree on what is already here.
async function adoptThenMissing(
  engine: WorldEngine,
  store: InlinedPartitionStore,
  supplied: Readonly<Record<string, StoredPartition>>,
): Promise<(name: string) => boolean> {
  await adopt(engine, store, supplied);
  const resident = residentNames(engine);
  return (name) => !store.holds(name) && !resident.has(name);
}

// Deliberately not a WorldEngine: a command's partitions are decided before it runs and supplied from outside.
export function createWorldRunner(
  engine: WorldEngine,
  store: InlinedPartitionStore,
  roots: WorldRootBuilders = NO_ROOTS,
  migrationHooks: WorldMigrationHooks = {},
): WorldRunnerHandle {
  const viewRounds = new Map<string, readonly string[] | WorldRefusal>();
  return stopsOnStaleStamp({
    // Answered from the declaration without running game code; unknown commands and clock reaches refuse before any read (#120).
    async declare(
      command: WorldCommand,
      player: string | null,
      supplied: Readonly<Record<string, StoredPartition>>,
      when: WorldDispatchWhen,
      answered: WorldWalkAnswers,
    ): Promise<WorldDispatchNeeds> {
      // Adopted, not just held: a declaration reads the engine's live tree, and stored bytes answer nothing (#122).
      const missing = await adoptThenMissing(engine, store, supplied);
      const needs = engine.commandNeeds(player, command, when, answered);
      return {
        partitions: needs.partitions.filter(missing),
        // Not subtracted: a watermark never becomes resident, so the engine's match against host answers is the bookkeeping (#423).
        seats: needs.seats,
        // Nor a notice box, for the same reason (ShufflewickPub #521).
        noticeBoxes: needs.noticeBoxes,
      };
    },

    async genesis(): Promise<WorldGenesis> {
      const partitions = roots.genesis();
      // The id counter rides with the bytes, or a later wake could not mint safely (#377).
      return { partitions, nextElementId: engine.nextElementId() };
    },

    async fixture(name: string): Promise<WorldGenesis> {
      const partitions = roots.fixture(name);
      return { partitions, nextElementId: engine.nextElementId() };
    },

    async serialize(dirty: readonly string[]): Promise<WorldSerialized> {
      // The command that dirtied these roots may have minted into them, so the counter rides along (#224).
      const partitions = await engine.serializePartitions(dirty);
      return { partitions, nextElementId: engine.nextElementId() };
    },

    migrationShape(): WorldMigrationShape {
      if (migrationHooks.finalize !== undefined) return { kind: "whole-world" };
      const joins =
        migrationHooks.join === undefined
          ? {}
          : {
              joins: {
                maxSources: migrationHooks.join.maxSources,
                maxSourceBytes: migrationHooks.join.maxSourceBytes,
              },
            };
      if (migrationHooks.survey !== undefined) {
        return { kind: "survey", maxDigestBytes: migrationHooks.survey.maxBytes, ...joins };
      }
      return { kind: "independent", ...joins };
    },

    // Pure and run before any bytes load, so a host can plan a page's cost and a cold resume sends the same page (#275).
    migrationSources(
      page: readonly string[],
      ctx: WorldMigrationSourcesContext,
    ): readonly string[] {
      const join = migrationHooks.join;
      if (join === undefined) return [];
      if (migrationHooks.survey !== undefined && ctx.digest === undefined) throw digestMissing();
      const digest = ctx.digest === undefined ? undefined : (JSON.parse(ctx.digest) as unknown);
      return sourceUnion(declaredPerRoot(join, [...page].sort(), digest));
    },

    async migrateAll(
      stored: Readonly<Record<string, StoredPartition>>,
      ctx: WorldMigrateContext,
    ): Promise<WorldMigrated> {
      // A page gets a slice of the bytes but every name, so create knows what is taken; a paged survey names its pass (#402, #449).
      const paged = ctx.allNames !== undefined;
      assertPassNaming(migrationHooks, paged, ctx);
      const survey = migrationHooks.survey;
      const existing = [...(ctx.allNames ?? Object.keys(stored))].sort();
      const page = Object.keys(stored).sort();

      // Every root resident before any hook, so cross-root derivation does not depend on key order (#379).
      await adopt(engine, store, stored);

      // The fold covers every root before anything transforms, so iteration order cannot change it (#449).
      if (survey !== undefined && ctx.pass === "survey") {
        return surveyPass(engine, survey, page, ctx);
      }
      const digest =
        survey === undefined ? undefined : completedDigest(engine, survey, page, ctx, paged);

      // Built, not spread: hooks see the version gap and the author's digest, never the host's paging bookkeeping.
      const hookCtx = { from: ctx.from, to: ctx.to, digest };

      // Split first, on the root as stored: its payload is readable only while resident, and create runs once at the end (#246).
      const join = migrationHooks.join;
      const declared = join === undefined ? undefined : declaredPerRoot(join, page, digest);
      const supplied = joinSources(declared, ctx.sources, paged ? undefined : stored);
      const derived = engine.migrateSources(supplied, (read) => {
        const sourceFor = (root: string) => {
          if (declared === undefined) {
            return (name: string): GameElement => {
              throw joinUndeclared(name, root);
            };
          }
          return sourceReader(read, root, declared.get(root) ?? []);
        };
        const split = deriveRoots(engine, migrationHooks, page, existing, hookCtx, sourceFor);
        for (const name of page) {
          engine.migratePartition(name, (element) => {
            migrationHooks.partition?.(element, { name, ...hookCtx, source: sourceFor(name) });
          });
        }
        return split;
      });
      const taken = [...existing, ...Object.keys(derived)];

      // Created once per migration, on the call the host names; collisions include roots this page just derived (#218).
      const created = mergedRoots(
        derived,
        createdRoots(engine, migrationHooks, paged, ctx, { ...hookCtx, existing: taken.sort() }),
      );
      const names = [...existing, ...Object.keys(created)].sort();

      finalizeAcross(engine, migrationHooks, names, ctx);

      // Bytes are taken after every callback, so a finalize write to an already handled root is not lost.
      const written = await engine.serializePartitions(
        paged ? [...page, ...Object.keys(created)] : names,
      );
      const partitions = bytesFor(page, written);
      const createdRecords = createdFrom(created, written);

      // A migration bypasses dispatch, so its touch-marks are cleared here; stale marks made the next command refuse forever (#407).
      engine.migrateBaseline(Object.keys(written));

      return {
        partitions,
        created: createdRecords,
        nextElementId: engine.nextElementId(),
      };
    },

    async declarePick(
      player: string,
      action: string,
      selection: string,
      args: Readonly<Record<string, unknown>>,
      now: number,
      supplied: Readonly<Record<string, StoredPartition>>,
    ): Promise<WorldDeclaration> {
      const missing = await adoptThenMissing(engine, store, supplied);
      return { needs: engine.pickPartitions(player, action, selection, args, now).filter(missing) };
    },

    async resolvePick(
      player: string,
      action: string,
      selection: string,
      args: Readonly<Record<string, unknown>>,
      stamp: WorldOfferStamp,
    ): Promise<WorldActionOffer["selections"][number]> {
      return engine.resolvePick(player, action, selection, args, stamp);
    },

    async declareQuote(
      player: string,
      action: string,
      args: Readonly<Record<string, unknown>>,
      now: number,
      supplied: Readonly<Record<string, StoredPartition>>,
    ): Promise<WorldDeclaration> {
      const missing = await adoptThenMissing(engine, store, supplied);
      return { needs: engine.quotePartitions(player, action, args, now).filter(missing) };
    },

    async resolveQuote(
      player: string,
      action: string,
      args: Readonly<Record<string, unknown>>,
      stamp: WorldOfferStamp,
    ): Promise<readonly string[] | null> {
      return engine.resolveQuote(player, action, args, stamp);
    },

    async createPartition(name: string): Promise<WorldCreatedPartition | undefined> {
      const partition = engine.createPartition(name);
      if (partition === undefined) return undefined;
      return { partition, nextElementId: engine.nextElementId() };
    },

    seat(player: string, seat: number): void {
      engine.seat(player, seat);
    },

    residency() {
      return engine.residency();
    },

    // Batched for the whole audience: a call per player would bring back O(watchers) round trips (#114).
    async declareViews(
      players: readonly string[],
      supplied: Readonly<Record<string, StoredPartition>>,
    ): Promise<WorldViewNeeds> {
      const missing = await adoptThenMissing(engine, store, supplied);
      const needs = new Set<string>();
      const failures: Array<readonly [string, unknown]> = [];
      const loaded = Object.keys(supplied);
      // Only a look's first round is handed nothing, so it resets the comparison; the world lock serialises looks.
      if (loaded.length === 0) viewRounds.clear();
      for (const player of players) {
        // A seat that throws is recorded and skipped; it may succeed on a later round once its partition loads (#310).
        try {
          const named = viewRound(engine, player, viewRounds, loaded);
          for (const name of named.filter(missing)) needs.add(name);
        } catch (error) {
          failures.push([player, error]);
        }
      }
      return { needs: [...needs], refused: viewRefusalsOf(failures) };
    },

    async viewsFor(players: readonly string[]): Promise<WorldViews> {
      const of: WorldViews["of"] = {};
      const failures: Array<readonly [string, unknown]> = [];
      // One shared serialization for the audience, redacted per seat; translating a seat's failure is this layer's job (#408, #310).
      const audience = await engine.viewsFor(players);
      for (const seat of audience.seats) {
        if (seat.refused) failures.push([seat.player, seat.failure]);
        else of[seat.player] = { at: seat.at, placeholders: seat.placeholders };
      }
      return { bodies: audience.bodies, of, refused: viewRefusalsOf(failures) };
    },

    async declareOffers(
      player: string,
      supplied: Readonly<Record<string, StoredPartition>>,
      now: number,
    ): Promise<WorldDeclaration> {
      const missing = await adoptThenMissing(engine, store, supplied);
      return { needs: engine.offerPartitions(player, now).filter(missing) };
    },

    offersFor(player: string, stamp: WorldOfferStamp): Promise<readonly WorldActionOffer[]> {
      return engine.offersFor(player, stamp);
    },

    evict(names: readonly string[]): void {
      // The engine both releases the subtree and stops claiming the name, since rollback evicts too (#68).
      engine.evict(names);
    },

    async apply({ player, command, timing, arrivedAt, ...stamp }: WorldApplyRequest): Promise<WorldCommandResult> {
      // A scheduled event's now is its own due; arrivedAt is the parent's stamp for a player command (#57).
      return timing === null
        ? engine.applyCommand(player as string, command, { ...stamp, now: arrivedAt })
        : engine.onEvent(command, timing, stamp);
    },
  });
}

// After allocation-stale every game-touching call refuses, as new ids could collide; bookkeeping reads stay answerable (#540).
function stopsOnStaleStamp(handle: WorldRunnerHandle): WorldRunnerHandle {
  let stoppedBy: WorldRefusal | undefined;
  const gate =
    <A extends unknown[], R>(op: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (stoppedBy !== undefined) throw stoppedBy;
      try {
        return await op(...args);
      } catch (error) {
        if (error instanceof WorldRefusal && error.code === "allocation-stale") stoppedBy = error;
        throw error;
      }
    };
  return {
    ...handle,
    declare: gate(handle.declare),
    genesis: gate(handle.genesis),
    fixture: gate(handle.fixture),
    serialize: gate(handle.serialize),
    migrateAll: gate(handle.migrateAll),
    declarePick: gate(handle.declarePick),
    resolvePick: gate(handle.resolvePick),
    declareQuote: gate(handle.declareQuote),
    resolveQuote: gate(handle.resolveQuote),
    createPartition: gate(handle.createPartition),
    declareViews: gate(handle.declareViews),
    viewsFor: gate(handle.viewsFor),
    declareOffers: gate(handle.declareOffers),
    offersFor: gate(handle.offersFor),
    apply: gate(handle.apply),
  };
}

/** The parent's side of the boundary, as the little of it the driver needs. */
export interface WorldRunnerHandle {
  /**
   * The partitions a brand-new world starts with (#37 item 1).
   *
   * THE BUNDLE IS THE AUTHORITY, and it has to be: only the game knows what a
   * world contains before anybody has played it. The platform's alternative was
   * to invent a shape and make every game conform, which is the opposite of
   * what `WorldCommandTable` is for.
   *
   * Answers `name -> { parentId, json }`, which is exactly what
   * `DurableObjectPartitionStore.create` takes -- the parent writes them and
   * never looks inside.
   */
  genesis(): Promise<WorldGenesis>;
  /**
   * A brand-new world's partitions, built by the bundle's `world.fixtures[name]`
   * instead of its `genesis` (#1825), and answered in the shape `genesis()`
   * answers, stamp included. Call one or the other, once, on a world that has
   * never launched. A name the bundle does not declare is refused
   * `unknown-fixture` before anything is built.
   */
  fixture(name: string): Promise<WorldGenesis>;
  /**
   * Serialize exactly the partitions the parent says are dirty (#37 item 4).
   *
   * The dirty set is the ENGINE's own answer, accumulated by the PARENT across
   * however many commands one checkpoint covers -- `WorldCommandResult.dirty`
   * is per command, and `BoardSmithWorldEngine` says outright that unioning
   * them is the caller's job. Nothing here decides what changed; the parent
   * hands back what it accumulated and gets bytes -- and the allocation stamp
   * those bytes were minted under (#224), which the host writes in the same
   * transaction.
   */
  serialize(dirty: readonly string[]): Promise<WorldSerialized>;

  /**
   * A MIGRATION, WHOLE (ShufflewickPub #379).
   *
   * One call, replacing the per-root `migratePartition` and the trailing
   * `migrateCreate`, and the shape is the point: every stored root is adopted
   * BEFORE any hook runs, and nothing is serialized until every hook has
   * finished. So `migration.finalize` can derive one existing root's value from
   * another existing root's, in either direction, and the answer does not
   * depend on the order the host happened to list its keys in.
   *
   * `stored` is every partition the world holds, by name, read by the caller --
   * only the host has the store's whole key set. Nothing is written here: the
   * caller lands `partitions`, `created` and `nextElementId` in ONE transaction
   * with the queued events and the new state version, because a migration that
   * landed halfway is a world whose rooms disagree about which rules wrote them.
   */
  migrateAll(
    stored: Readonly<Record<string, StoredPartition>>,
    ctx: WorldMigrateContext,
  ): Promise<WorldMigrated>;

  /**
   * WHAT SHAPE IS THIS MIGRATION (ShufflewickPub #402, #449)?
   *
   * Asked BEFORE the host decides how to run the migration, and it answers all
   * three of the ways one can be run rather than the two a boolean could tell
   * apart: `"independent"` pages in one pass with nothing carried between
   * calls, `"survey"` pages in two (fold every root, then transform every root
   * against the completed digest, with the digest carried as bytes), and
   * `"whole-world"` needs every root resident in ONE call -- which is a limit
   * the host must state rather than discover at a deadline.
   */
  migrationShape(): WorldMigrationShape;

  /**
   * WHICH ORIGINAL ROOTS A TRANSFORM PAGE MUST CARRY (#275).
   *
   * Asked for the names a page is ABOUT to transform, before their bytes are
   * read, and answered from each root's name and the completed digest alone --
   * so the whole cost of a page is knowable before any of it is loaded. Empty
   * for a migration that declares no `join`, which is every migration written
   * before this one.
   *
   * What comes back is exactly what `migrateAll` will check `ctx.sources`
   * against, and every name in it must be sent AS IT WAS WHEN THE MIGRATION
   * BEGAN -- a host that has already transformed one of these roots must still
   * answer with the bytes it started from, or the same page transforms
   * differently depending on when it ran.
   */
  migrationSources(
    page: readonly string[],
    ctx: WorldMigrationSourcesContext,
  ): readonly string[];

  /**
   * WHAT RE-ASKING ONE PICK STILL NEEDS RESIDENT (ShufflewickPub #378).
   *
   * `declare` for a single selection. A world's offer is enumerated with nothing
   * bound; a selection whose `multiSelect` or `choices` reads an earlier
   * selection's value cannot be answered that way, and the panel re-asks with
   * the args it has. Its rounds are declared with those args, so a round may
   * name a partition the empty-args offer could not, and the parent supplies it
   * the way it supplies every other declared read.
   */
  declarePick(
    player: string,
    action: string,
    selection: string,
    args: Readonly<Record<string, unknown>>,
    now: number,
    supplied: Readonly<Record<string, StoredPartition>>,
  ): Promise<WorldDeclaration>;

  /**
   * THAT PICK, RE-EVALUATED against the args bound so far (#378).
   *
   * Everything `declarePick` named is resident by the time this is called. It
   * is a READ: the same read-only facilities an offer runs under, no clock to
   * arm and nothing to checkpoint.
   */
  resolvePick(
    player: string,
    action: string,
    selection: string,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
  ): Promise<WorldActionOffer["selections"][number]>;

  /**
   * WHAT QUOTING A DRAFT STILL NEEDS RESIDENT (#248).
   *
   * `declarePick` for the whole walk rather than one selection: a quote reads
   * what execute reads, so the round after the last selection counts too. The
   * parent supplies what it names, exactly as it supplies every other declared
   * read.
   */
  declareQuote(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
    now: number,
    supplied: Readonly<Record<string, StoredPartition>>,
  ): Promise<WorldDeclaration>;

  /**
   * THAT DRAFT'S PRICE, from the game (#248).
   *
   * Everything `declareQuote` named is resident by the time this is called. It is
   * a READ -- the same read-only facilities an offer runs under -- and it is
   * advisory: the order that follows is validated against the world it finds.
   */
  resolveQuote(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
  ): Promise<readonly string[] | null>;

  /**
   * A PARTITION ROOT THE STORE HAS NEVER HELD, built on demand (#218).
   *
   * The host looks for a declared partition, finds no row, and asks here before
   * refusing: the bundle answers an element for a name it creates on first use,
   * and nothing for a name that is simply wrong. Idempotent -- a name already
   * resident is answered from residency rather than rebuilt -- so the host may
   * ask on every miss.
   *
   * The host owns the write, as it owns every other write.
   */
  createPartition(name: string): Promise<WorldCreatedPartition | undefined>;

  /**
   * Admit a player to a world that is already running (#37 item 2).
   *
   * Separate from every other operation because it is the only one that
   * changes WHO the world is for rather than what it contains. A persistent
   * world's roster outlives no season boundary in particular: players join one
   * that is already running, and the engine cannot be rebuilt to admit them
   * without evicting everything resident in it.
   */
  seat(player: string, seat: number): void;
  /**
   * Which partitions are resident and how recently each was named (#43).
   *
   * The parent cannot answer this: residency is a property of the live tree in
   * the child, and the parent deliberately never parses a partition. So it asks
   * -- and then decides, because only the parent knows what is dirty.
   */
  residency(): readonly { readonly name: string; readonly lastUsed: number }[];
  /**
   * WHAT THESE PLAYERS' VIEWS ARE ABOUT, before any of them is computed (#95).
   *
   * Declare-then-read, which is `declare`/`apply` on the other half of the
   * protocol and for the same reason: the child cannot reach the parent's
   * storage, so it says what it needs and is told.
   *
   * A PLAYER WHOSE DECLARATION THROWS IS NAMED, NOT RAISED (#310). One asker's
   * failure may not decide the batch's, and the union the other players need is
   * unaffected by it.
   */
  declareViews(
    players: readonly string[],
    supplied: Readonly<Record<string, StoredPartition>>,
  ): Promise<WorldViewNeeds>;
  /**
   * THESE PLAYERS' VIEWS OF THE WORLD (#44, #114).
   *
   * Computed on demand and per player, which is the whole read-cost argument:
   * a view costs what that player can see rather than what the world contains.
   * It is what replaces the round architecture's per-round fan-out of
   * pre-computed views.
   *
   * A LIST RATHER THAN ONE PLAYER, because the read path's real unit is an
   * audience: one world-visible change makes every watcher ask at the same
   * instant, and answering them one call at a time serializes the whole
   * audience under the parent's world lock (#114). The partitions arrived
   * during `declareViews`, exactly as a command's arrive during `declare`.
   *
   * AND A LIST OF ANSWERS, NOT ONE ANSWER (#310). Each player gets a view or a
   * refusal of their own; a throw computing one seat's view is that seat's, and
   * raising it would refuse the whole audience for one unviewable watcher.
   */
  viewsFor(players: readonly string[]): Promise<WorldViews>;
  /** Release these partitions. Safe only immediately after a checkpoint. */
  evict(names: readonly string[]): void;
  /**
   * What this SEAT may do here, enumerated (#85, #91, #169).
   *
   * Applies nothing. It LOADS what each action's round-one declaration names,
   * which for every catalogue game is a subset of what that seat's view already
   * names -- so an offer over a seat that has just looked reads no storage.
   */
  offersFor(player: string, stamp: WorldOfferStamp): Promise<readonly WorldActionOffer[]>;
  /**
   * Which partitions an offer for this seat still needs (#169).
   *
   * `supplied` is what the last round asked for. Drive it with
   * `walkDeclaration`, exactly as a command's declaration is driven.
   */
  declareOffers(
    player: string,
    supplied: Readonly<Record<string, StoredPartition>>,
    now: number,
  ): Promise<WorldDeclaration>;
  /**
   * What this dispatch needs, and who is asking for it (#121, ShufflewickPub
   * #423).
   *
   * `player` is null for a scheduled event. It is here because the bundle's
   * declaration may name the ACTING SEAT's own partition, and the seat is a
   * fact only the engine's roster holds.
   *
   * `supplied` is WHAT THE LAST ROUND ASKED FOR (#122). The child adopts it
   * before answering, so a declaration that could only be made by reading the
   * world is made on the round after the one that loaded it. Empty on the
   * first round, which is every declaration a world without location state ever
   * makes.
   *
   * `answered` is the other half of the same idea, for the other kinds of
   * round: every chair and every notice box the parent has answered a point
   * read for so far, in the order each was asked. The child never remembers
   * one between calls, because the store the answers come out of is the
   * parent's.
   */
  declare(
    command: WorldCommand,
    player: string | null,
    supplied: Readonly<Record<string, StoredPartition>>,
    when: WorldDispatchWhen,
    answered: WorldWalkAnswers,
  ): Promise<WorldDispatchNeeds>;
  apply(request: WorldApplyRequest): Promise<WorldCommandResult>;
}
