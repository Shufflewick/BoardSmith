import { describe, expect, it } from "vitest";

import type { GameElement } from "../engine/index.js";
import { WorldRefusal } from "./refusals.js";
import {
  assertAnsweredAllocations,
  assertWorldMigration,
  assertCreatedRoots,
  migratedArgs,
  planMigration,
  worldMigration,
  type WorldMigration,
} from "./migration.js";

const from1: WorldMigration = { from: 1, partition: () => {} };

describe("whether a world may run a bundle", () => {
  it("is CURRENT when the versions agree, migration or no migration", () => {
    expect(planMigration({ stored: 2, declared: 2, migration: undefined }).kind).toBe("current");
    expect(planMigration({ stored: 0, declared: 0, migration: undefined }).kind).toBe("current");
  });

  it("MIGRATES when the bundle declares a migration from exactly this world's version", () => {
    const plan = planMigration({ stored: 1, declared: 2, migration: from1 });
    expect(plan).toMatchObject({ kind: "migrate", from: 1, to: 2 });
  });

  it("REFUSES a version gap with no migration at all, and says both numbers", () => {
    const plan = planMigration({ stored: 1, declared: 2, migration: undefined });
    expect(plan.kind).toBe("refuse");
    if (plan.kind !== "refuse") return;
    expect(plan.refusal.message).toContain("state version 1");
    expect(plan.refusal.message).toContain("declare no migration");
    expect(plan.refusal.message).toContain("world.migration: { from: 1");
    expect(plan.refusal.message).toContain("The world was not changed");
  });

  it("REFUSES a migration written for a different version rather than running it anyway", () => {
    const plan = planMigration({ stored: 0, declared: 2, migration: from1 });
    expect(plan.kind).toBe("refuse");
    if (plan.kind !== "refuse") return;
    expect(plan.refusal.message).toContain("one step");
  });

  it("REFUSES a bundle older than the world, in both directions of the same rule", () => {
    const plan = planMigration({ stored: 3, declared: 1, migration: from1 });
    expect(plan.kind).toBe("refuse");
    if (plan.kind !== "refuse") return;
    expect(plan.refusal.message).toContain("never migrated backwards");
  });

  it("classifies every refusal as the GAME's, so an unmigratable world is not a sick one", () => {
    const plan = planMigration({ stored: 1, declared: 2, migration: undefined });
    if (plan.kind !== "refuse") return expect.unreachable("expected a refusal");
    expect(plan.refusal.code).toBe("world-migration-unavailable");
    expect((plan.refusal as WorldRefusal).owner).toBe("game");
  });
});

describe("what a migration may declare", () => {
  it("accepts a partition-only, an event-only and a both migration", () => {
    expect(() => assertWorldMigration({ from: 1, partition: () => {} }, 2)).not.toThrow();
    expect(() => assertWorldMigration({ from: 1, event: () => ({}) }, 2)).not.toThrow();
    expect(() =>
      assertWorldMigration({ from: 0, partition: () => {}, event: () => ({}) }, 1),
    ).not.toThrow();
  });

  it.each([undefined, -1, 1.5, "1"])("refuses %p as a `from`", (bad) => {
    expect(() => assertWorldMigration({ from: bad as number }, 2)).toThrow(/usable `from`/);
  });

  it("refuses a migration that does not move the world forward", () => {
    expect(() => assertWorldMigration({ from: 2 }, 2)).toThrow(/moves a world FORWARD/);
    expect(() => assertWorldMigration({ from: 3 }, 2)).toThrow(/moves a world FORWARD/);
  });

  it("refuses a hook that is not a function, naming which one", () => {
    expect(() => assertWorldMigration({ from: 1, partition: 7 }, 2)).toThrow(
      /migration\.partition` is not a function/,
    );
    expect(() => assertWorldMigration({ from: 1, event: 7 }, 2)).toThrow(
      /migration\.event` is not a function/,
    );
    expect(() => assertWorldMigration({ from: 1, create: 7 }, 2)).toThrow(
      /migration\.create` is not a function/,
    );
  });

  it("accepts a create-only migration, for a version that only adds roots (#218)", () => {
    expect(() => assertWorldMigration({ from: 1, create: () => ({}) }, 2)).not.toThrow();
  });

  it("REFUSES a `derive` that is not a function (#246)", () => {
    expect(() => assertWorldMigration({ from: 1, derive: 7 }, 2)).toThrow(
      /migration\.derive` is not a function/,
    );
  });

  it("accepts a derive-only migration, for a version whose roots fan out (#246)", () => {
    expect(() => assertWorldMigration({ from: 1, derive: () => ({}) }, 2)).not.toThrow();
  });
});

describe("an allocation a migration hook never answered", () => {
  it("passes when a hook answered everything it allocated", () => {
    expect(() => assertAnsweredAllocations("derive", [])).not.toThrow();
  });

  it("NAMES what would have been discarded, and the hook that discarded it", () => {
    expect(() => assertAnsweredAllocations("partition", ['"owner-1/page-0" (id 12)'])).toThrow(
      /"owner-1\/page-0" \(id 12\)/,
    );
    expect(() => assertAnsweredAllocations("partition", ['"page" (id 12)'])).toThrow(
      /`partition` hook/,
    );
  });

  it("tells a `partition` hook which hook may answer a root instead", () => {
    let message = "";
    try {
      assertAnsweredAllocations("partition", ['"page" (id 12)']);
    } catch (refusal) {
      message = (refusal as WorldRefusal).message;
    }
    expect(message).toContain("`derive`");
    expect(message).toContain("`create`");
    expect(message).toContain("The world was not changed.");
  });

  it("counts them, so an author sees how much would have been lost", () => {
    expect(() =>
      assertAnsweredAllocations("create", ['"a" (id 1)', '"b" (id 2)']),
    ).toThrow(/2 top-level elements/);
  });
});

describe("a queued event's arguments under new rules", () => {
  const event = { action: "grow", args: { plot: 3 } };

  it("are copied unchanged when the migration declares no event hook", () => {
    expect(migratedArgs({ from: 1 }, event)).toEqual({ plot: 3 });
    expect(migratedArgs({ from: 1 }, event)).not.toBe(event.args);
  });

  it("are whatever the hook answers", () => {
    const migration: WorldMigration = {
      from: 1,
      event: (queued) => ({ ...queued.args, tier: 1 }),
    };
    expect(migratedArgs(migration, event)).toEqual({ plot: 3, tier: 1 });
  });

  it("refuse an answer a world cannot store, rather than storing it", () => {
    for (const bad of [null, 7, "args", [1, 2]]) {
      const migration = { from: 1, event: () => bad } as unknown as WorldMigration;
      expect(() => migratedArgs(migration, event)).toThrow(/object of named values/);
    }
  });
});

describe("the partition roots a migration creates", () => {
  const anElement = { name: "region" } as unknown as GameElement;

  it("accepts an empty answer, which is a version that adds no roots", () => {
    expect(() => assertCreatedRoots({}, ["sector"])).not.toThrow();
  });

  it("accepts roots whose names the world does not already hold", () => {
    expect(() =>
      assertCreatedRoots({ "region:1": anElement, "region:2": anElement }, ["sector"]),
    ).not.toThrow();
  });

  it("refuses a name the world already holds, because that is a deletion", () => {
    expect(() => assertCreatedRoots({ sector: anElement }, ["sector"])).toThrow(
      /already holds/,
    );
  });

  it("refuses two entries under one name inside a single answer", () => {
    expect(() => assertCreatedRoots({ "region:1": anElement }, ["region:1"])).toThrow(
      /already holds/,
    );
  });

  it("refuses a nameless root, which nothing could ever reach again", () => {
    expect(() => assertCreatedRoots({ "": anElement }, [])).toThrow(/empty name/);
  });

  it.each([null, 7, "region", []])("refuses %p as the whole answer", (bad) => {
    expect(() => assertCreatedRoots(bad, [])).toThrow(/name -> element/);
  });

  it("refuses an entry that is not an element", () => {
    expect(() => assertCreatedRoots({ "region:1": 7 }, [])).toThrow(/is the ELEMENT/);
  });
});

describe("what a survey may declare (#449)", () => {
  const survey = { initial: () => ({}), root: (digest: unknown) => digest, maxBytes: 4_096 };

  it("accepts a survey beside `partition` and `create`", () => {
    expect(() =>
      assertWorldMigration({ from: 1, survey, partition: () => {}, create: () => ({}) }, 2),
    ).not.toThrow();
  });

  it("REFUSES a migration that declares both `survey` and `finalize`", () => {
    expect(() => assertWorldMigration({ from: 1, survey, finalize: () => {} }, 2)).toThrow(
      /`survey` is the bounded form/,
    );
    expect(() => assertWorldMigration({ from: 1, survey, finalize: () => {} }, 2)).toThrow(
      /`finalize` is the whole-world form/,
    );
  });

  it.each([7, "survey", null, []])("refuses %p as the whole survey block", (bad) => {
    expect(() => assertWorldMigration({ from: 1, survey: bad }, 2)).toThrow(
      /migration\.survey` is not a survey/,
    );
  });

  it("refuses a survey whose `initial` or `root` is not a function", () => {
    expect(() => assertWorldMigration({ from: 1, survey: { ...survey, initial: 7 } }, 2)).toThrow(
      /survey\.initial` is not a function/,
    );
    expect(() => assertWorldMigration({ from: 1, survey: { ...survey, root: 7 } }, 2)).toThrow(
      /survey\.root` is not a function/,
    );
  });

  it.each([undefined, 0, -1, 1.5, "4096"])("refuses %p as `survey.maxBytes`", (bad) => {
    expect(() =>
      assertWorldMigration({ from: 1, survey: { ...survey, maxBytes: bad } }, 2),
    ).toThrow(/survey\.maxBytes`/);
  });
});

describe("worldMigration() (#449)", () => {
  it("flows the digest type from `survey.initial` into `partition` and `create`", () => {
    const seen: number[] = [];
    const declared = worldMigration({
      from: 1,
      survey: {
        initial: () => ({ total: 0 }),
        root: (digest, _element, name) => ({ total: digest.total + name.length }),
        maxBytes: 64,
      },
      // No annotation or cast: the digest type must flow here from survey.initial.
      partition: (_element, ctx) => {
        seen.push(ctx.digest.total);
      },
      create: (_game, ctx) => {
        seen.push(ctx.digest.total);
        return {};
      },
    });

    declared.partition!({} as GameElement, {
      name: "a",
      from: 1,
      to: 2,
      digest: { total: 7 },
      source: (name) => {
        throw new Error(`this migration declares no join, so it has no source "${name}"`);
      },
    });
    expect(seen).toEqual([7]);
    expect(() => assertWorldMigration(declared, 2)).not.toThrow();
  });

  it("is what a world definition's `migration` slot accepts", () => {
    const slot: { readonly migration?: WorldMigration } = {
      migration: worldMigration({
        from: 1,
        survey: { initial: () => ({ total: 0 }), root: (digest) => digest, maxBytes: 64 },
        partition: (_element, ctx) => void ctx.digest,
      }),
    };
    expect(slot.migration?.from).toBe(1);
  });
});
