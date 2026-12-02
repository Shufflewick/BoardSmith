import { describe, expect, it } from "vitest";
import { Game, Space, type GameElement, type GameOptions } from "../engine/index.js";
import { createWorld, type WorldRunnerOptions } from "./definition.js";
import { storedWorld, worldOptions } from "./stored-world.test-helper.js";
import { worldAction } from "./action.js";
import { worldMigration } from "./migration.js";
import type { WorldMigrateContext } from "./runner.js";
import { leaveNothing } from "./departure.test-helper.js";

// ShufflewickPub's WORLD_MIGRATION_DIGEST_MAX_BYTES; never raise it, the join must fit under it (#275).
const HOST_DIGEST_MAX_BYTES = 262_144;

const OWNERS = [0, 1, 2, 3, 4, 5, 6, 7] as const;

class Owner extends Space<Ledger> {
  records: string[] = [];
  rebuilt: string[] = [];
}

class Ledger extends Game<Ledger> {
  constructor(options: GameOptions) {
    super(options);
    this.registerElements([Owner]);
  }
}

const read = worldAction<Ledger>("read")
  .needs(() => ["dest:0"])
  .execute(() => {});

// Eight 8,000-character values: a source root is ~65 KB, and eight are twice the host digest ceiling.
function recordsFor(owner: number): string[] {
  return [0, 1, 2, 3, 4, 5, 6, 7].map(
    (slot) => `${owner}-${slot}-${String(owner * 8 + slot).padStart(4, "0").repeat(2_100)}`,
  );
}

const sourceName = (owner: number) => `source:${owner}`;
const destName = (owner: number) => `dest:${owner}`;

function bundle(migration: unknown, stateVersion: number) {
  return {
    gameClass: Ledger,
    gameType: "ledger",
    world: {
      maxPlayers: 1,
      stateVersion,
      actions: [read, leaveNothing],
      vacate: "leave",
      genesis: (game: Game) => {
        const roots: Record<string, GameElement> = {};
        for (const owner of OWNERS) {
          const source = game.create(Owner, sourceName(owner)) as Owner;
          source.records = recordsFor(owner);
          roots[sourceName(owner)] = source;
          roots[destName(owner)] = game.create(Owner, destName(owner));
        }
        return roots;
      },
      view: () => ["dest:0"],
      ...(migration === undefined ? {} : { migration }),
    },
  } as WorldRunnerOptions["definition"];
}

const options = (definition: WorldRunnerOptions["definition"], nextElementId?: number) =>
  worldOptions(definition, "join", nextElementId);

const stored = () => storedWorld(bundle(undefined, 1), "join");

const ALL_NAMES = OWNERS.flatMap((owner) => [sourceName(owner), destName(owner)]).sort();

const bytes = (json: string) => new TextEncoder().encode(json).length;

const rebuiltIn = (written: Record<string, string>, owner: number): string[] =>
  (JSON.parse(written[destName(owner)]!) as { attributes: { rebuilt: string[] } }).attributes
    .rebuilt;

const recordsIn = (written: Record<string, string>, owner: number): string[] =>
  (JSON.parse(written[sourceName(owner)]!) as { attributes: { records: string[] } }).attributes
    .records;

const REBUILDING = worldMigration<undefined>({
  from: 1,
  join: {
    sources: (name) => (name.startsWith("dest:") ? [sourceName(Number(name.slice(5)))] : []),
    maxSources: 1,
    maxSourceBytes: 200_000,
  },
  partition: (element, ctx) => {
    if (!ctx.name.startsWith("dest:")) return;
    const source = ctx.source(sourceName(Number(ctx.name.slice(5)))) as Owner;
    (element as Owner).rebuilt = [...source.records];
  },
});

const runnerFor = (migration: unknown, nextElementId: number) =>
  createWorld(options(bundle(migration, 2), nextElementId)).runner;

type StoredLedger = Awaited<ReturnType<typeof stored>>;

const pageOf = (
  world: StoredLedger,
  migration: unknown,
  ctx: Omit<WorldMigrateContext, "from" | "to" | "allNames">,
) =>
  runnerFor(migration, world.nextElementId).migrateAll(
    { [destName(0)]: world.rows[destName(0)]! },
    { from: 1, to: 2, allNames: ALL_NAMES, ...ctx },
  );

describe("#275 — the join that does not fit in a digest", () => {
  it("is a world whose complete exact join is past the host's digest ceiling", async () => {
    const world = await stored();
    const complete = JSON.stringify(
      Object.fromEntries(
        OWNERS.map((owner) => [sourceName(owner), recordsFor(owner)]),
      ),
    );

    expect(bytes(complete)).toBeGreaterThan(HOST_DIGEST_MAX_BYTES * 2);
    expect(bytes(JSON.stringify(world.rows[sourceName(0)]!.json))).toBeLessThan(
      HOST_DIGEST_MAX_BYTES,
    );
  });

  it("refuses the survey that would carry the join, naming the HOST's ceiling", async () => {
    const world = await stored();
    const collecting = worldMigration<Record<string, string[]>>({
      from: 1,
      survey: {
        initial: () => ({}),
        root: (digest, element, name) =>
          name.startsWith("source:")
            ? { ...digest, [name]: [...(element as Owner).records] }
            : digest,
        maxBytes: 4_000_000,
      },
      partition: (element, ctx) => {
        if (!ctx.name.startsWith("dest:")) return;
        (element as Owner).rebuilt = [...(ctx.digest[sourceName(Number(ctx.name.slice(5)))] ?? [])];
      },
    });
    const runner = runnerFor(collecting, world.nextElementId);

    await expect(
      runner.migrateAll(
        Object.fromEntries(ALL_NAMES.map((name) => [name, world.rows[name]!])),
        {
          from: 1,
          to: 2,
          allNames: ALL_NAMES,
          pass: "survey",
          maxDigestBytes: HOST_DIGEST_MAX_BYTES,
        },
      ),
    ).rejects.toThrow(
      new RegExp(`past the ${HOST_DIGEST_MAX_BYTES}-byte ceiling THIS HOST puts`),
    );
  });

  it("rebuilds all eight destinations a page at a time, carrying no join in the digest", async () => {
    const world = await stored();
    const runner = runnerFor(REBUILDING, world.nextElementId);

    const written: Record<string, string> = {};
    let widest = 0;
    for (const owner of OWNERS) {
      const page = [destName(owner)];
      const needed = runner.migrationSources(page, {});
      expect(needed).toEqual([sourceName(owner)]);

      const sources = Object.fromEntries(needed.map((name) => [name, world.rows[name]!]));
      const answer = await runner.migrateAll(
        { [destName(owner)]: world.rows[destName(owner)]! },
        { from: 1, to: 2, allNames: ALL_NAMES, runCreate: false, sources },
      );
      Object.assign(written, answer.partitions);
      widest = Math.max(
        widest,
        bytes(JSON.stringify(world.rows[destName(owner)])) +
          bytes(JSON.stringify(sources)),
      );
    }

    for (const owner of OWNERS) {
      expect(rebuiltIn(written, owner)).toEqual(recordsFor(owner));
    }
    expect(widest).toBeLessThan(HOST_DIGEST_MAX_BYTES);
  });

  it("serves the ORIGINAL of a root an earlier page already transformed", async () => {
    const world = await stored();
    const chained = worldMigration<undefined>({
      from: 1,
      join: {
        sources: (name) =>
          name.startsWith("dest:") ? [sourceName((Number(name.slice(5)) + 1) % 8)] : [],
        maxSources: 1,
        maxSourceBytes: 200_000,
      },
      partition: (element, ctx) => {
        const owner = Number(ctx.name.slice(ctx.name.indexOf(":") + 1));
        if (ctx.name.startsWith("source:")) {
          // The source rewrites itself when its own page runs, so serving live bytes instead of stored ones fails.
          (element as Owner).records = ["rewritten"];
          return;
        }
        (element as Owner).rebuilt = [...(ctx.source(sourceName((owner + 1) % 8)) as Owner).records];
      },
    });

    let nextElementId = world.nextElementId;
    const written: Record<string, string> = {};
    for (const name of ALL_NAMES) {
      const runner = runnerFor(chained, nextElementId);
      const needed = runner.migrationSources([name], {});
      const answer = await runner.migrateAll(
        { [name]: world.rows[name]! },
        {
          from: 1,
          to: 2,
          allNames: ALL_NAMES,
          runCreate: false,
          sources: Object.fromEntries(needed.map((source) => [source, world.rows[source]!])),
        },
      );
      Object.assign(written, answer.partitions);
      nextElementId = answer.nextElementId;
    }

    for (const owner of OWNERS) {
      expect(rebuiltIn(written, owner)).toEqual(recordsFor((owner + 1) % 8));
      expect(recordsIn(written, owner)).toEqual(["rewritten"]);
    }
  });

  it("re-running a committed page answers the same bytes", async () => {
    const world = await stored();
    const page = { [destName(3)]: world.rows[destName(3)]! };
    const ctx = {
      from: 1,
      to: 2,
      allNames: ALL_NAMES,
      runCreate: false,
      sources: { [sourceName(3)]: world.rows[sourceName(3)]! },
    };

    const first = await runnerFor(REBUILDING, world.nextElementId).migrateAll(page, ctx);
    const again = await runnerFor(REBUILDING, world.nextElementId).migrateAll(page, ctx);
    expect(again.partitions[destName(3)]).toBe(first.partitions[destName(3)]);
  });

  it("writes nothing when a hook throws part way through a page", async () => {
    const world = await stored();
    const throwing = worldMigration<undefined>({
      from: 1,
      join: {
        sources: (name) => (name === destName(1) ? [sourceName(1)] : []),
        maxSources: 1,
        maxSourceBytes: 200_000,
      },
      partition: (element, ctx) => {
        if (ctx.name !== destName(1)) return;
        (element as Owner).rebuilt = [...(ctx.source(sourceName(1)) as Owner).records];
        throw new Error("the author's own hook failed");
      },
    });
    const runner = runnerFor(throwing, world.nextElementId);

    await expect(
      runner.migrateAll(
        { [destName(0)]: world.rows[destName(0)]!, [destName(1)]: world.rows[destName(1)]! },
        {
          from: 1,
          to: 2,
          allNames: ALL_NAMES,
          runCreate: false,
          sources: { [sourceName(1)]: world.rows[sourceName(1)]! },
        },
      ),
    ).rejects.toThrow("the author's own hook failed");
    const untouched = world.rows[destName(1)]!.json as { attributes: { rebuilt: string[] } };
    expect(untouched.attributes.rebuilt).toEqual([]);
  });
});

describe("#275 — what a join may not be", () => {
  it("refuses a read the root did not declare", async () => {
    const world = await stored();
    const peeking = worldMigration<undefined>({
      from: 1,
      join: { sources: () => [], maxSources: 1, maxSourceBytes: 200_000 },
      partition: (_element, ctx) => {
        ctx.source(sourceName(2));
      },
    });

    await expect(pageOf(world, peeking, { runCreate: false, sources: {} })).rejects.toThrow(
      /did not declare it/,
    );
  });

  it("refuses a migration that reaches for an original and declares no join", async () => {
    const world = await stored();
    const undeclared = worldMigration<undefined>({
      from: 1,
      partition: (_element, ctx) => {
        ctx.source(sourceName(2));
      },
    });

    await expect(pageOf(world, undeclared, { runCreate: false })).rejects.toThrow(
      /declares no `join` block/,
    );
  });

  it("refuses a root that names ITSELF as its own original", async () => {
    const world = await stored();
    const selfish = worldMigration<undefined>({
      from: 1,
      join: { sources: (name) => [name], maxSources: 1, maxSourceBytes: 200_000 },
      partition: () => {},
    });

    await expect(pageOf(world, selfish, { runCreate: false, sources: {} })).rejects.toThrow(
      /as an original source of itself/,
    );
  });

  it("refuses a join wider than the author's own ceiling, which is the only count ceiling", async () => {
    const world = await stored();
    const wide = worldMigration<undefined>({
      from: 1,
      join: { sources: () => OWNERS.map(sourceName), maxSources: 4, maxSourceBytes: 600_000 },
      partition: () => {},
    });
    const page = { [destName(0)]: world.rows[destName(0)]! };

    await expect(
      runnerFor(wide, world.nextElementId).migrateAll(page, {
        from: 1,
        to: 2,
        allNames: ALL_NAMES,
        runCreate: false,
        sources: {},
      }),
    ).rejects.toThrow(/past the ceiling of 4 this migration declares in `join.maxSources`/);
  });

  it("refuses a transform page whose originals are not the ones it declared", async () => {
    const world = await stored();
    const runner = runnerFor(REBUILDING, world.nextElementId);
    const page = { [destName(0)]: world.rows[destName(0)]! };

    await expect(
      runner.migrateAll(page, { from: 1, to: 2, allNames: ALL_NAMES, runCreate: false }),
    ).rejects.toThrow(/carries the ORIGINAL bytes of the roots it reads, and this call carried none/);

    await expect(
      runner.migrateAll(page, {
        from: 1,
        to: 2,
        allNames: ALL_NAMES,
        runCreate: false,
        sources: { [sourceName(5)]: world.rows[sourceName(5)]! },
      }),
    ).rejects.toThrow(/Not sent: source:0\. Sent and not declared: source:5\./);
  });

  it("refuses originals sent to a migration that declares no join", async () => {
    const world = await stored();
    await expect(
      pageOf(
        world,
        { from: 1, partition: () => {} },
        { runCreate: false, sources: { [sourceName(0)]: world.rows[sourceName(0)]! } },
      ),
    ).rejects.toThrow(/this migration declares no `join`/);
  });

  it("refuses originals sent to a SURVEY pass", async () => {
    const world = await stored();
    const surveyed = worldMigration<number>({
      from: 1,
      survey: { initial: () => 0, root: (digest) => digest + 1, maxBytes: 64 },
      join: { sources: () => [], maxSources: 1, maxSourceBytes: 200_000 },
      partition: () => {},
    });

    await expect(pageOf(world, surveyed, { pass: "survey", sources: {} })).rejects.toThrow(
      /survey folds every root in the world exactly once/,
    );
  });

  it("refuses a migration that declares both `join` and `finalize` at the door", async () => {
    expect(() =>
      createWorld(
        options(
          bundle({ from: 1, join: { sources: () => [], maxSources: 1, maxSourceBytes: 200_000 }, finalize: () => {} }, 2),
          1,
        ),
      ),
    ).toThrow(/declares BOTH `join` and `finalize`/);
  });

  it("refuses a `join` block that is not one, at the door", async () => {
    expect(() =>
      createWorld(options(bundle({ from: 1, join: { sources: () => [] } }, 2), 1)),
    ).toThrow(/`world.migration.join.maxSources` is undefined, which is not a ceiling/);
    expect(() =>
      createWorld(options(bundle({ from: 1, join: { maxSources: 2 } }, 2), 1)),
    ).toThrow(/`world.migration.join.sources` is not a function/);
    expect(() =>
      createWorld(
        options(bundle({ from: 1, join: { sources: () => [], maxSources: 2 } }, 2), 1),
      ),
    ).toThrow(/`world.migration.join.maxSourceBytes` is undefined, which is not a ceiling/);
    expect(() =>
      createWorld(
        options(
          bundle({ from: 1, join: { sources: () => [], maxSources: 2, maxSourceBytes: 0 } }, 2),
          1,
        ),
      ),
    ).toThrow(/`world.migration.join.maxSourceBytes` is 0, which is not a ceiling/);
  });

  it("tells a host that this migration joins, and how wide", async () => {
    const world = await stored();
    expect(runnerFor(REBUILDING, world.nextElementId).migrationShape()).toEqual({
      kind: "independent",
      joins: { maxSources: 1, maxSourceBytes: 200_000 },
    });
    expect(
      runnerFor({ from: 1, partition: () => {} }, world.nextElementId).migrationShape(),
    ).toEqual({ kind: "independent" });
  });

  it("answers the same originals for the same page, however often a host asks", async () => {
    const world = await stored();
    const runner = runnerFor(REBUILDING, world.nextElementId);
    const page = [destName(2), destName(5)];
    expect(runner.migrationSources(page, {})).toEqual([sourceName(2), sourceName(5)]);
    expect(runner.migrationSources(page, {})).toEqual([sourceName(2), sourceName(5)]);
    expect(runner.migrationSources([sourceName(1)], {})).toEqual([]);
  });

  it("hands a joining migration an original that is READ-ONLY", async () => {
    const world = await stored();
    const writing = worldMigration<undefined>({
      from: 1,
      join: { sources: () => [sourceName(0)], maxSources: 1, maxSourceBytes: 200_000 },
      partition: (_element, ctx) => {
        (ctx.source(sourceName(0)) as Owner).records = ["stolen"];
      },
    });

    await expect(
      runnerFor(writing, world.nextElementId).migrateAll(
        { [destName(1)]: world.rows[destName(1)]! },
        {
          from: 1,
          to: 2,
          allNames: ALL_NAMES,
          runCreate: false,
          sources: { [sourceName(0)]: world.rows[sourceName(0)]! },
        },
      ),
    ).rejects.toThrow(/read-only/);
  });
});

describe("#487 — a join's width is the author's, and its cost is the host's", () => {
  it("runs a page that joins against EVERY other root, at the author's own ceiling", async () => {
    const world = await stored();
    const everything = worldMigration<undefined>({
      from: 1,
      join: {
        sources: (name) => (name === destName(0) ? OWNERS.map(sourceName) : []),
        maxSources: OWNERS.length,
        maxSourceBytes: 600_000,
      },
      partition: (element, ctx) => {
        if (ctx.name !== destName(0)) return;
        (element as Owner).rebuilt = OWNERS.flatMap(
          (owner) => (ctx.source(sourceName(owner)) as Owner).records,
        );
      },
    });
    const runner = runnerFor(everything, world.nextElementId);

    const needed = runner.migrationSources([destName(0)], {});
    expect(needed).toEqual(OWNERS.map(sourceName));

    const sources = Object.fromEntries(needed.map((name) => [name, world.rows[name]!]));
    const answer = await runner.migrateAll(
      { [destName(0)]: world.rows[destName(0)]! },
      { from: 1, to: 2, allNames: ALL_NAMES, runCreate: false, sources },
    );

    expect(rebuiltIn(answer.partitions, 0)).toEqual(OWNERS.flatMap(recordsFor));
    expect(bytes(JSON.stringify(sources))).toBeLessThan(600_000);
  });

  it("tells a host what one root's originals may WEIGH, not just how many there are", async () => {
    const world = await stored();
    const shape = runnerFor(REBUILDING, world.nextElementId).migrationShape();
    expect(shape).toEqual({
      kind: "independent",
      joins: { maxSources: 1, maxSourceBytes: 200_000 },
    });
  });
});
