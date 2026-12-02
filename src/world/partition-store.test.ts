import { describe, expect, it } from "vitest";
import {
  assertPartitionWithinBudget,
  assertStorablePartitionName,
  partitionBytes,
} from "./partition-store.js";
import { WorldRefusal } from "./refusals.js";
import { worldBudgets } from "./budgets.js";

describe("what a partition may be named", () => {
  it("admits the names a game actually writes", () => {
    for (const name of ["room", "room:1", "room/cellar", "market.listings", "a-b_c@d"]) {
      expect(() => assertStorablePartitionName(name)).not.toThrow();
    }
  });

  it("REFUSES a name that would make a keyspace ambiguous", () => {
    expect(() => assertStorablePartitionName("")).toThrow(/cannot be empty/);
    expect(() => assertStorablePartitionName("room one")).toThrow(
      /characters a partition name may not/,
    );
    expect(() => assertStorablePartitionName("r".repeat(129))).toThrow(
      /over the 128-character limit/,
    );
  });

  it("REFUSES a partition named __proto__, constructor or prototype", () => {
    // Names become plain-object keys, where __proto__ would silently vanish from every checkpoint.
    for (const name of ["__proto__", "constructor", "prototype"]) {
      expect(() => assertStorablePartitionName(name)).toThrow(/reserved by JavaScript objects/);
    }
  });

  it("classifies every refusal as the GAME's, because a game chose the name", () => {
    for (const name of ["", "room one", "__proto__"]) {
      try {
        assertStorablePartitionName(name);
        expect.unreachable(`${JSON.stringify(name)} was admitted`);
      } catch (error) {
        expect(error).toBeInstanceOf(WorldRefusal);
        expect((error as WorldRefusal).code).toBe("invalid-partition-name");
        expect((error as WorldRefusal).owner).toBe("game");
      }
    }
  });
});

describe("how large one partition may be", () => {
  const budgets = worldBudgets();

  it("admits a partition inside the budget and answers its byte cost", () => {
    const json = JSON.stringify({ className: "Space", name: "cellar", _id: 7 });
    expect(assertPartitionWithinBudget("room:1", json, budgets)).toBe(partitionBytes(json));
  });

  it("REFUSES a partition over the budget, and says how to fix it", () => {
    const oversized = JSON.stringify({
      className: "Space",
      name: "x".repeat(budgets.partitionMaxBytes),
      _id: 7,
    });
    expect(() => assertPartitionWithinBudget("room:1", oversized, budgets)).toThrow(/split/i);
  });

  it("is GAME-owned, so one oversized room cannot park a world", () => {
    const oversized = "x".repeat(budgets.partitionMaxBytes + 1);
    try {
      assertPartitionWithinBudget("room:1", oversized, budgets);
      expect.unreachable("an oversized partition was admitted");
    } catch (error) {
      expect((error as WorldRefusal).code).toBe("partition-too-large");
      expect((error as WorldRefusal).owner).toBe("game");
    }
  });

  it("measures UTF-8 BYTES, not UTF-16 length", () => {
    // Budgets count UTF-8 bytes, not String.length: Japanese text is up to three times larger on the wire.
    const japanese = "あ".repeat(200);
    expect(partitionBytes(japanese)).toBe(600);
    expect(japanese.length).toBe(200);
    const tight = worldBudgets({ partitionMaxBytes: 400 });
    expect(() => assertPartitionWithinBudget("room:1", japanese, tight)).toThrow(/600 bytes/);
  });

  it("is the HOST's number, so a host may run a different one", () => {
    const json = "x".repeat(1024);
    expect(() =>
      assertPartitionWithinBudget("room:1", json, worldBudgets({ partitionMaxBytes: 2048 })),
    ).not.toThrow();
    expect(() =>
      assertPartitionWithinBudget("room:1", json, worldBudgets({ partitionMaxBytes: 512 })),
    ).toThrow(/512-byte limit/);
  });
});
