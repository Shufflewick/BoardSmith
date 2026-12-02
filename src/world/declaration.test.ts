import { describe, expect, it } from "vitest";
import { settleDeclaration, walkDeclaration } from "./declaration.js";
import type { StoredPartition } from "./contract.js";

function partition(name: string): StoredPartition {
  return { parentId: 1, json: { className: "Space", name, _id: 7 } };
}

describe("settleDeclaration — a VIEW, which can only be asked until it settles", () => {
  it("stops as soon as a round asks for nothing", async () => {
    const supplied: Record<string, StoredPartition>[] = [];
    await settleDeclaration(
      async (given) => {
        supplied.push(given);
        return [];
      },
      async () => {
        throw new Error("nothing was needed, so nothing should have been read");
      },
      "the fixture view",
    );

    expect(supplied).toHaveLength(1);
    expect(Object.keys(supplied[0]!)).toEqual([]);
  });

  it("hands the next round a partition named __proto__ as an OWN property (#190)", async () => {
    // On a plain object, supplied['__proto__'] = bytes hits the inherited setter and stores nothing.
    const rounds: Record<string, StoredPartition>[] = [];
    await settleDeclaration(
      async (given) => {
        rounds.push(given);
        return rounds.length === 1 ? ["__proto__"] : [];
      },
      async (name) => partition(name),
      "the fixture view",
    );

    const second = rounds[1]!;
    expect(Object.prototype.hasOwnProperty.call(second, "__proto__")).toBe(true);
    expect(Object.keys(second)).toEqual(["__proto__"]);
  });

  it("refuses a view that names something new every round", async () => {
    await expect(
      settleDeclaration(
        async () => [`room:${Math.random()}`],
        async (name) => partition(name),
        "the fixture view",
      ),
    ).rejects.toThrow(/did not settle/);
  });
});

describe("walkDeclaration — an ACTION, whose length is its own source", () => {
  it("stops as soon as a round asks for nothing", async () => {
    const supplied: Record<string, StoredPartition>[] = [];
    const answered = await walkDeclaration(
      async (given) => {
        supplied.push(given);
        return { partitions: [], seats: [], noticeBoxes: [] };
      },
      async () => {
        throw new Error("nothing was needed, so nothing should have been read");
      },
      async () => {
        throw new Error("no chair was named, so none should have been read");
      },
      async () => {
        throw new Error("no notice box was named, so none should have been read");
      },
    );

    expect(supplied).toHaveLength(1);
    expect(Object.keys(supplied[0]!)).toEqual([]);
    expect(answered).toEqual({ declaredActivity: [], declaredNotices: [] });
  });

  it("hands the next round a partition named __proto__ as an OWN property (#190)", async () => {
    const rounds: Record<string, StoredPartition>[] = [];
    await walkDeclaration(
      async (given) => {
        rounds.push(given);
        return { partitions: rounds.length === 1 ? ["__proto__"] : [], seats: [], noticeBoxes: [] };
      },
      async (name) => partition(name),
      async () => {
        throw new Error("no chair was named, so none should have been read");
      },
      async () => {
        throw new Error("no notice box was named, so none should have been read");
      },
    );

    const second = rounds[1]!;
    expect(Object.prototype.hasOwnProperty.call(second, "__proto__")).toBe(true);
    expect(Object.keys(second)).toEqual(["__proto__"]);
  });

  it("has NO ceiling, because an action's walk is bounded by its own steps", async () => {
    const asked: string[][] = [];
    let step = 0;
    await walkDeclaration(
      async () => {
        step += 1;
        const needs = step > 6 ? [] : [`room:${step}`];
        asked.push([...needs]);
        return { partitions: needs, seats: [], noticeBoxes: [] };
      },
      async (name) => partition(name),
      async () => {
        throw new Error("no chair was named, so none should have been read");
      },
      async () => {
        throw new Error("no notice box was named, so none should have been read");
      },
    );

    expect(asked).toHaveLength(7);
    expect(asked.slice(0, 6).flat()).toEqual([
      "room:1",
      "room:2",
      "room:3",
      "room:4",
      "room:5",
      "room:6",
    ]);
  });

  it("accumulates the chairs it was asked about, and answers with them", async () => {
    const seen: readonly number[][] = [];
    const asked: number[] = [];
    let round = 0;
    const answered = await walkDeclaration(
      async (_supplied, declared) => {
        (seen as number[][]).push(declared.declaredActivity.map((one) => one.seat));
        round += 1;
        if (round === 1) return { partitions: ["roll"], seats: [], noticeBoxes: [] };
        if (round === 2) return { partitions: [], seats: [7], noticeBoxes: [] };
        if (round === 3) return { partitions: [], seats: [9], noticeBoxes: [] };
        return { partitions: [], seats: [], noticeBoxes: [] };
      },
      async (name) => partition(name),
      async (seat) => {
        asked.push(seat);
        return { seat, at: null, since: 1_000, tenancy: "held" as const };
      },
      async () => {
        throw new Error("no notice box was named, so none should have been read");
      },
    );

    expect(asked).toEqual([7, 9]);
    expect(seen).toEqual([[], [], [7], [7, 9]]);
    expect(answered.declaredActivity).toEqual([
      { seat: 7, at: null, since: 1_000, tenancy: "held" },
      { seat: 9, at: null, since: 1_000, tenancy: "held" },
    ]);
  });

  it("accumulates the notice boxes it was asked for, beside the chairs", async () => {
    const seen: number[][] = [];
    const asked: number[] = [];
    let round = 0;
    const box = { entries: [{ at: 1, payload: null, text: "hi" }], dropped: 0 };
    const answered = await walkDeclaration(
      async (_supplied, declared) => {
        seen.push(declared.declaredNotices.map((one) => one.seat));
        round += 1;
        if (round === 1) return { partitions: [], seats: [], noticeBoxes: [3] };
        if (round === 2) return { partitions: [], seats: [], noticeBoxes: [4] };
        return { partitions: [], seats: [], noticeBoxes: [] };
      },
      async (name) => partition(name),
      async () => {
        throw new Error("no chair was named, so none should have been read");
      },
      async (seat) => {
        asked.push(seat);
        return { seat, box };
      },
    );

    expect(asked).toEqual([3, 4]);
    expect(seen).toEqual([[], [3], [3, 4]]);
    expect(answered).toEqual({
      declaredActivity: [],
      declaredNotices: [
        { seat: 3, box },
        { seat: 4, box },
      ],
    });
  });
});
