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
 * A world's durable id allocation, reported with the bytes it was minted for.
 *
 * Element ids outlive the process that minted them and only some partitions are
 * ever resident, so the counter cannot be rebuilt from residency. Every
 * operation that mints reports the next id the world may use, and a host writes
 * that number in the same transaction as the partitions.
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

/** One on-demand root, and the stamp that must be written beside it. */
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
 * What one `migrateAll` call is.
 *
 * `from`/`to` are the version gap, and are all a whole-world migration needs.
 *
 * A page adds the other two. `allNames` is every root the world holds, not the
 * page: `create` must know which names are taken. `runCreate` says whether this
 * call adds the version's new roots; exactly one page may.
 *
 * Paging is refused when the migration declares `finalize`, which is handed the
 * whole world once every root is resident.
 */
export interface WorldMigrateContext {
  readonly from: number;
  readonly to: number;
  readonly allNames?: readonly string[];
  readonly runCreate?: boolean;
  /**
   * Which of a survey migration's two passes this call is.
   *
   * Required on every paged call of a migration that declares `survey`:
   * `"survey"` folds the roots in this page into the digest and writes nothing,
   * `"transform"` transforms them against the completed digest. A paged survey
   * call with no pass named is refused, and so is a pass on a migration that
   * declares no `survey`.
   *
   * An unpaged call needs none: the fold and the transform are one call.
   */
  readonly pass?: WorldMigratePass;
  /**
   * The digest so far, as JSON, as the host persisted it.
   *
   * Absent on the first survey page, where the migration's own `survey.initial()`
   * is the starting value; required on every `"transform"` call, where it is the
   * finished fold.
   */
  readonly digest?: string;
  /**
   * The host's own ceiling on the serialized digest, in bytes.
   *
   * Whichever of this and the migration's `survey.maxBytes` is smaller is
   * enforced, and the refusal says which of the two it was.
   */
  readonly maxDigestBytes?: number;
  /**
   * The original bytes this page's roots declared they read.
   *
   * Exactly what `migrationSources()` answered for this page, by name, as the
   * roots were stored when the migration began, not as an earlier page has since
   * rewritten them. A transform page of a migration that declares `join` is
   * refused without this, and refused when it is not that answer. An unpaged call
   * may omit it: its originals are taken from the roots the call was handed.
   *
   * Refused on a survey pass and on a migration that declares no `join`.
   */
  readonly sources?: Readonly<Record<string, StoredPartition>>;
}

/**
 * What `migrationSources()` is asked.
 *
 * The page's names and the completed digest, which is all a join may be
 * declared from; not the bytes, because this call is how a host finds out which
 * bytes to read.
 */
export interface WorldMigrationSourcesContext {
  /** The finished fold, as the host persisted it, for a migration that
   *  declares `survey`. Absent for one that declares none. */
  readonly digest?: string;
}

/** Which pass of a survey migration a call is. */
export type WorldMigratePass = "survey" | "transform";

/**
 * What shape a migration is, so a host knows how to run it.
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
 * That this migration reads original roots, and how wide a read may be.
 *
 * Either pageable shape may declare one; `whole-world` never does, because
 * `finalize` and `join` are mutually exclusive at declaration.
 *
 * A host that sees this must ask `migrationSources()` which originals each
 * transform page needs, and serve them as they were when the migration began,
 * however many roots it has already rewritten. A host that cannot do both may
 * not run the migration.
 *
 * `maxSources` bounds how many originals one root may name, and is already
 * enforced here. `maxSourceBytes` is the most the originals one root names may
 * weigh together: a host admits the migration against it before it writes a
 * marker, and holds it to that while it pages.
 */
export interface WorldMigrationJoins {
  readonly maxSources: number;
  readonly maxSourceBytes: number;
}

/**
 * One checkpoint's bytes, and the allocation stamp that produced them.
 *
 * An action that creates an element advances the id counter, so a host writes
 * the bytes and the stamp in the same transaction, as it does for genesis.
 */
export interface WorldSerialized extends WorldAllocation {
  readonly partitions: Record<string, string>;
}

/**
 * Everything one migration produced, for the host's single transaction.
 *
 * `partitions` is every root the world already held, serialized after every
 * hook has run; `created` is the new roots this call produced (the ones this
 * version adds through `create`, and the ones this page's source roots split
 * into through `derive`) with the parent each hangs from; `nextElementId` is the
 * allocation stamp those new roots were minted from. All three land together or
 * none of them does.
 */
export interface WorldMigrated extends WorldAllocation {
  readonly partitions: Record<string, string>;
  readonly created: Record<string, StoredPartition>;
  /**
   * The digest this survey pass accumulated, as JSON.
   *
   * Present only on a `"survey"` pass, which writes nothing: `partitions` and
   * `created` are both empty there. The host persists it and hands it back as
   * `WorldMigrateContext.digest` on the next page, and on every transform call.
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
 * One command, as the parent hands it across the boundary.
 *
 * An object rather than positional arguments, so a caller cannot transpose two
 * numbers and arm a timer at the wrong instant with no type error.
 */
export interface WorldApplyRequest extends WorldEventStamp {
  readonly player: string | null;
  readonly command: WorldCommand;
  readonly timing: WorldTiming;
  /**
   * The platform's stamped instant for this command. A scheduled event's clock
   * is its own `due` and comes from `timing` instead.
   */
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
 * Why one player got no view.
 *
 * An absent `code` is an unclassified throw and therefore the game's. A view is
 * one seat's, so a failure computing one refuses only that seat.
 */
export interface WorldViewRefusal {
  readonly code?: string;
  readonly message: string;
}

/**
 * What `declareViews` answers: the union the parent must load, and the players
 * whose declaration would not run.
 *
 * A player whose `world.view` throws is recorded and skipped rather than
 * aborting the loop, so the declaration stays one call for the whole audience.
 */
export interface WorldViewNeeds extends WorldDeclaration {
  readonly refused: Readonly<Record<string, WorldViewRefusal>>;
}

/** What `viewsFor` answers: a view for each player it could project, and a
 *  refusal for each it could not. Both, because a batch is a set of separate
 *  answers that happen to share a round trip. */
export interface WorldViews {
  /**
   * Each distinct view, once. `of` says which body each player holds, so the
   * parent encodes one frame per distinct body instead of one per watcher.
   */
  readonly bodies: readonly unknown[];
  /**
   * Which body each answered player holds, as an index into `bodies`, and that
   * player's own ids for the placeholders in it, which no shared body carries.
   * `seatView(bodies[at], placeholders)` is the player's view.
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
   * Forget that `name` was ever adopted. Eviction's other half, and required.
   *
   * `holds` is what `declare` subtracts, so a store that still claimed an evicted
   * partition would make the parent send nothing for it, and the partition would
   * be neither resident nor obtainable.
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
   * The partitions a brand-new world starts with, built by the bundle, and the
   * world's first id allocation stamp. The parent writes them and never looks
   * inside.
   */
  genesis(): Promise<WorldGenesis>;
  /**
   * A brand-new world's partitions, built by the bundle's `world.fixtures[name]`
   * instead of its `genesis`, and answered in the shape `genesis()` answers, stamp
   * included. Call one or the other, once, on a world that has never launched. A
   * name the bundle does not declare is refused `unknown-fixture` before anything
   * is built.
   */
  fixture(name: string): Promise<WorldGenesis>;
  /**
   * Serialize exactly the partitions the parent says are dirty, with the
   * allocation stamp those bytes were minted under.
   *
   * `WorldCommandResult.dirty` is per command; the parent unions it across the
   * commands one checkpoint covers and passes that. The host writes the bytes and
   * the stamp in the same transaction.
   */
  serialize(dirty: readonly string[]): Promise<WorldSerialized>;

  /**
   * Run a migration, whole.
   *
   * Every root in `stored` is adopted before any hook runs, and nothing is
   * serialized until every hook has finished, so `migration.finalize` can derive
   * one existing root's value from another's, in either direction, whatever order
   * the host listed its keys in.
   *
   * `stored` is the roots this call migrates, by name, read by the caller: every
   * partition the world holds, or one page of them. Nothing is written here: the
   * caller lands `partitions`, `created` and `nextElementId` in ONE transaction
   * with the queued events and the new state version.
   */
  migrateAll(
    stored: Readonly<Record<string, StoredPartition>>,
    ctx: WorldMigrateContext,
  ): Promise<WorldMigrated>;

  /**
   * What shape this migration is (see `WorldMigrationShape`). Ask before deciding
   * how to run it.
   */
  migrationShape(): WorldMigrationShape;

  /**
   * Which original roots a transform page must carry.
   *
   * Asked for the names a page is about to transform, before their bytes are
   * read, and answered from each root's name and the completed digest alone. Empty
   * for a migration that declares no `join`.
   *
   * `migrateAll` checks `ctx.sources` against exactly this answer, and every name
   * in it must be sent as it was when the migration began, even if the host has
   * already transformed that root.
   */
  migrationSources(
    page: readonly string[],
    ctx: WorldMigrationSourcesContext,
  ): readonly string[];

  /**
   * What re-asking one pick still needs resident.
   *
   * `declare` for a single selection. A selection whose `multiSelect` or
   * `choices` reads an earlier selection's value is re-asked with the args bound
   * so far, so a round may name a partition the empty-args offer could not. The
   * parent supplies it like every other declared read.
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
   * That pick, re-evaluated against the args bound so far.
   *
   * Everything `declarePick` named is resident by the time this is called. It is
   * a read: no clock to arm and nothing to checkpoint.
   */
  resolvePick(
    player: string,
    action: string,
    selection: string,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
  ): Promise<WorldActionOffer["selections"][number]>;

  /**
   * What quoting a draft still needs resident.
   *
   * `declarePick` for the whole walk rather than one selection: a quote reads
   * what execute reads, so the round after the last selection counts too.
   */
  declareQuote(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
    now: number,
    supplied: Readonly<Record<string, StoredPartition>>,
  ): Promise<WorldDeclaration>;

  /**
   * That draft's price, from the game.
   *
   * Everything `declareQuote` named is resident by the time this is called. It is
   * a read, and advisory: the order that follows is validated against the world
   * it finds.
   */
  resolveQuote(
    player: string,
    action: string,
    args: Readonly<Record<string, unknown>>,
    stamp: WorldOfferStamp,
  ): Promise<readonly string[] | null>;

  /**
   * A partition root the store has never held, built on demand.
   *
   * The host asks here when a declared partition has no stored row, before
   * refusing: the bundle answers an element for a name it creates on first use,
   * and nothing for a name that is simply wrong. Idempotent (a resident name is
   * answered from residency), so the host may ask on every miss. The host owns
   * the write.
   */
  createPartition(name: string): Promise<WorldCreatedPartition | undefined>;

  /**
   * Admit a player to a world that is already running.
   *
   * Separate from every other operation because it changes who the world is for
   * rather than what it contains.
   */
  seat(player: string, seat: number): void;
  /**
   * Which partitions are resident and how recently each was named.
   *
   * Residency is a property of the live tree in the child, so the parent asks,
   * then decides what to evict, because only the parent knows what is dirty.
   */
  residency(): readonly { readonly name: string; readonly lastUsed: number }[];
  /**
   * What these players' views read, before any of them is computed.
   *
   * Declare-then-read, like `declare`/`apply`: the child cannot reach the
   * parent's storage, so it says what it needs and is told. A player whose
   * declaration throws is named in `refused`, not raised, so the union the other
   * players need is unaffected.
   */
  declareViews(
    players: readonly string[],
    supplied: Readonly<Record<string, StoredPartition>>,
  ): Promise<WorldViewNeeds>;
  /**
   * These players' views of the world, computed on demand.
   *
   * A view costs what that player can see rather than what the world contains.
   * One call answers the whole audience; the partitions arrived during
   * `declareViews`. Each player gets a view or a refusal of their own, so one
   * unviewable seat does not refuse the rest.
   */
  viewsFor(players: readonly string[]): Promise<WorldViews>;
  /** Release these partitions. Safe only immediately after a checkpoint. */
  evict(names: readonly string[]): void;
  /**
   * What this seat may do here, enumerated.
   *
   * Applies nothing. It loads what each action's round-one declaration names.
   */
  offersFor(player: string, stamp: WorldOfferStamp): Promise<readonly WorldActionOffer[]>;
  /**
   * Which partitions an offer for this seat still needs.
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
   * What this dispatch needs, and who is asking for it.
   *
   * `player` is null for a scheduled event. It is here because the bundle's
   * declaration may name the acting seat's own partition.
   *
   * `supplied` is what the last round asked for. The child adopts it before
   * answering, so a declaration that needs to read the world is made on the round
   * after the one that loaded it. Empty on the first round.
   *
   * `answered` is every chair and notice box the parent has answered a point read
   * for so far, in the order each was asked. The child keeps none between calls.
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
