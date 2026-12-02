import { describe, expect, it } from "vitest";
import {
  WORLD_OWNER,
  WORLD_SCHEDULE_ACTION_MAX_BYTES,
  WORLD_SCHEDULE_ARGS_MAX_BYTES,
  WORLD_SCHEDULE_KEY_MAX_BYTES,
  planSchedules,
  type PlannedEvent,
  type ScheduleRequest,
} from "./schedule-api.js";
import { worldBudgets } from "./budgets.js";

const BUDGETS = worldBudgets();
const WORLD_MAX_KEYED_PENDING_PER_PLAYER = BUDGETS.maxKeyedPendingPerPlayer;
const WORLD_MAX_PENDING_EVENTS = BUDGETS.maxPendingEvents;
const WORLD_MAX_SCHEDULES_PER_COMMAND = BUDGETS.maxSchedulesPerCommand;
const WORLD_MAX_UNKEYED_PENDING_PER_PLAYER = BUDGETS.maxUnkeyedPendingPerPlayer;

const ARRIVED = 1_000_000;

function plan(
  queue: readonly PlannedEvent[],
  requests: readonly ScheduleRequest[],
  owner: string | null = "p1",
  over: Partial<{ worldPending: number }> = {},
) {
  const charged = owner ?? WORLD_OWNER;
  return planSchedules(requests, {
    owner,
    budgets: BUDGETS,
    arrivedAt: ARRIVED,
    nextSeq: queue.length,
    mintId: (index) => `evt-${queue.length + index}`,
    allowance: {
      unkeyed: queue.filter((e) => e.owner === charged && e.key === undefined).length,
      keys: queue.flatMap((e) => (e.owner === charged && e.key !== undefined ? [e.key] : [])),
      worldPending: queue.length,
      ...over,
    },
    replaces: (key) => queue.find((e) => e.owner === charged && e.key === key)?.id,
  });
}

function applied(
  queue: readonly PlannedEvent[],
  result: ReturnType<typeof plan>,
): readonly PlannedEvent[] {
  if (!result.ok) return queue;
  return [
    ...queue.filter((e) => !result.replaced.includes(e.id)),
    ...result.events,
  ];
}

function unkeyed(owner: string, n: number): PlannedEvent[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `old-${owner}-${i}`,
    due: ARRIVED,
    seq: i,
    attempts: 0,
    action: "tick",
    args: {},
    owner,
  }));
}

describe("#37 item 3 — ctx.schedule() as the parent applies it", () => {
  it("schedules from the command's ARRIVAL, not from wall clock", () => {
    const result = plan([], [{ delayMs: 5_000, action: "tick", args: { tick: 1 } }]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]!.due).toBe(ARRIVED + 5_000);
  });

  it("STAMPS the owner from the acting player -- a request cannot claim one", () => {
    const result = plan([], [{ delayMs: 1, action: "tick" }], "p2");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]!.owner).toBe("p2");
  });

  it("charges a due event's own schedules to the WORLD, not to whoever acted last", () => {
    const result = plan([], [{ delayMs: 1, action: "tick" }], null);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]!.owner).toBe(WORLD_OWNER);
    expect(WORLD_OWNER).toContain(":");
  });

  it("REFUSES a player's 33rd unkeyed event, and names the three ways forward", () => {
    const full = unkeyed("p1", WORLD_MAX_UNKEYED_PENDING_PER_PLAYER);
    const result = plan(full, [{ delayMs: 1, action: "tick" }]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.message).toContain("give the schedule a KEY");
    expect(result.refusal.message).toContain("ctx.world.cancel(key)");
    expect(result.refusal.message).toContain("LAZY");
  });

  it("admits the 32nd, so the cap is the 33rd and not the 32nd", () => {
    const nearlyFull = unkeyed("p1", WORLD_MAX_UNKEYED_PENDING_PER_PLAYER - 1);
    expect(plan(nearlyFull, [{ delayMs: 1, action: "tick" }]).ok).toBe(true);
  });

  it("counts the cap PER PLAYER, so one player cannot exhaust another's budget", () => {
    const full = unkeyed("p2", WORLD_MAX_UNKEYED_PENDING_PER_PLAYER);
    expect(plan(full, [{ delayMs: 1, action: "tick" }], "p1").ok).toBe(true);
  });

  it("a KEYED schedule can never hit the cap, because it replaces rather than adds", () => {
    const full = unkeyed("p1", WORLD_MAX_UNKEYED_PENDING_PER_PLAYER);
    let queue: readonly PlannedEvent[] = full;
    for (let i = 0; i < 10; i++) {
      const result = plan(queue, [{ delayMs: i, key: "respawn", action: "respawn", args: { i } }]);
      expect(result.ok).toBe(true);
      queue = applied(queue, result);
    }

    expect(queue).toHaveLength(WORLD_MAX_UNKEYED_PENDING_PER_PLAYER + 1);
    const keyed = queue.filter((e) => e.key === "respawn");
    expect(keyed).toHaveLength(1);
    expect(keyed[0]!.args).toEqual({ i: 9 });
  });

  it("a key is scoped to its owner: two players may hold the same key", () => {
    const mine = plan([], [{ delayMs: 1, key: "respawn", action: "tick", args: { tag: "p1" } }], "p1");
    expect(mine.ok).toBe(true);
    if (!mine.ok) return;

    const queue = applied([], mine);
    const theirs = plan(queue, [{ delayMs: 1, key: "respawn", action: "tick", args: { tag: "p2" } }], "p2");
    expect(theirs.ok).toBe(true);
    if (!theirs.ok) return;
    expect(theirs.replaced).toEqual([]);
    expect(applied(queue, theirs)).toHaveLength(2);
  });

  it("REFUSES the WHOLE batch when one request is refused", () => {
    const nearlyFull = unkeyed("p1", WORLD_MAX_UNKEYED_PENDING_PER_PLAYER - 1);
    const result = plan(nearlyFull, [
      { delayMs: 1, action: "tick", args: { tag: "first" } },
      { delayMs: 2, action: "tick", args: { tag: "second" } },
    ]);

    expect(result.ok).toBe(false);
  });

  it("REFUSES a negative or non-finite delay, and says what to do instead", () => {
    const bad = plan([], [{ delayMs: -1, action: "tick" }]);
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.refusal.message).toContain("zero or more milliseconds");
    expect(bad.refusal.code).toBe("invalid-schedule-delay");
    expect(bad.refusal.owner).toBe("game");
    expect(plan([], [{ delayMs: Number.NaN, action: "tick" }]).ok).toBe(false);
    expect(plan([], [{ delayMs: 0, action: "tick" }]).ok).toBe(true);
  });

  it("carries a RECURRENCE's interval into the stored event (#127)", () => {
    const result = plan([], [
      { delayMs: 1000, everyMs: 60_000, key: "tick", action: "collectIncome" },
      { delayMs: 1000, action: "resolveRaid" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]!.everyMs).toBe(60_000);
    expect(result.events[1]!.everyMs).toBeUndefined();
    expect("everyMs" in result.events[1]!).toBe(false);
  });

  it("REFUSES a non-positive or non-finite interval (#127)", () => {
    const bad = plan([], [{ delayMs: 1000, everyMs: 0, action: "tick" }]);
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.refusal.code).toBe("invalid-schedule-interval");
    expect(bad.refusal.owner).toBe("game");
    expect(bad.refusal.message).toContain("positive number of");
    expect(plan([], [{ delayMs: 1000, everyMs: -1, action: "tick" }]).ok).toBe(false);
    expect(plan([], [{ delayMs: 1000, everyMs: Number.NaN, action: "tick" }]).ok).toBe(false);
  });

  it("gives every event a distinct seq, so ties within a millisecond are ordered", () => {
    const result = plan([], [
      { delayMs: 10, action: "tick", args: { tag: "a" } },
      { delayMs: 10, action: "tick", args: { tag: "b" } },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [a, b] = result.events;
    expect(a!.due).toBe(b!.due);
    expect(a!.seq).not.toBe(b!.seq);
  });

  it("leaves the queue untouched when a command schedules nothing", () => {
    const existing = unkeyed("p1", 3);
    const result = plan(existing, []);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events).toEqual([]);
    expect(result.replaced).toEqual([]);
    expect(applied(existing, result)).toEqual(existing);
  });

  it("NAMES the row a keyed upsert displaces, so the queue cannot hold two", () => {
    const first = plan([], [{ delayMs: 1, key: "respawn", action: "tick", args: { tag: "old" } }]);
    const queue = applied([], first);
    const second = plan(queue, [{ delayMs: 9, key: "respawn", action: "tick", args: { tag: "new" } }]);

    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.replaced).toEqual([queue[0]!.id]);
    expect(applied(queue, second)).toHaveLength(1);
  });

  it("upserts a key against ITSELF within one command", () => {
    const result = plan([], [
      { delayMs: 1, key: "respawn", action: "tick", args: { tag: "first" } },
      { delayMs: 2, key: "respawn", action: "tick", args: { tag: "second" } },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events).toHaveLength(1);
    expect(result.events[0]!.args).toEqual({ tag: "second" });
  });
});

describe("#89 — a scheduled event names its action on the request", () => {
  it("carries the action and its args as named fields", () => {
    const result = plan([], [{ delayMs: 5_000, action: "resolveRaid", args: { raid: "north" } }]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]!.action).toBe("resolveRaid");
    expect(result.events[0]!.args).toEqual({ raid: "north" });
  });

  it("REFUSES a request that names no action, at the offending line", () => {
    const result = plan(
      [],
      [{ delayMs: 1 } as unknown as ScheduleRequest],
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("invalid-schedule-command");
    expect(result.refusal.message).toContain("action");
  });

  it("refuses an empty action name too", () => {
    const result = plan([], [{ delayMs: 1, action: "" }]);
    expect(result.ok).toBe(false);
  });

  it("REFUSES an argument a schedule row could not survive (#169)", () => {
    for (const args of [
      { room: { id: 7 } },
      { rooms: ["a", "b"] },
      { at: new Date(0) },
    ]) {
      const result = plan([], [{ delayMs: 1, action: "tick", args } as ScheduleRequest]);
      expect(result.ok, JSON.stringify(args)).toBe(false);
      if (result.ok) return;
      expect(result.refusal.message).toContain("is not a JSON scalar");
    }
  });

  it("takes every JSON scalar, because that is what a row can hold", () => {
    const result = plan(
      [],
      [{ delayMs: 1, action: "tick", args: { name: "north", size: 4, on: true, none: null } }],
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]!.args).toEqual({ name: "north", size: 4, on: true, none: null });
  });

  it("defaults absent args to an empty object rather than leaving them undefined", () => {
    const result = plan([], [{ delayMs: 1, action: "tick" }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events[0]!.args).toEqual({});
  });
});

function keyed(owner: string, n: number): PlannedEvent[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `key-${owner}-${i}`,
    due: ARRIVED,
    seq: i,
    attempts: 0,
    action: "tick",
    args: {},
    owner,
    key: `k-${i}`,
  }));
}

describe("#105 — a key is not a way around the cap", () => {
  it("REFUSES a NEW key past the per-owner keyed cap", () => {
    const full = keyed("p1", WORLD_MAX_KEYED_PENDING_PER_PLAYER);
    const result = plan(full, [{ delayMs: 1, key: "brand-new", action: "tick" }]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-key-cap");
    expect(result.refusal.owner).toBe("game");
    expect(result.refusal.message).toContain(String(WORLD_MAX_KEYED_PENDING_PER_PLAYER));
    expect(result.refusal.message).toContain("REUSE a key you already hold");
  });

  it("admits the LAST key under the cap, so the cap is the 65th and not the 64th", () => {
    const nearlyFull = keyed("p1", WORLD_MAX_KEYED_PENDING_PER_PLAYER - 1);
    expect(plan(nearlyFull, [{ delayMs: 1, key: "one-more", action: "tick" }]).ok).toBe(true);
  });

  it("still admits an UPSERT of a key already pending, at the cap", () => {
    const full = keyed("p1", WORLD_MAX_KEYED_PENDING_PER_PLAYER);
    const result = plan(full, [{ delayMs: 5, key: "k-0", action: "tick", args: { again: true } }]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.replaced).toEqual(["key-p1-0"]);
    expect(applied(full, result)).toHaveLength(WORLD_MAX_KEYED_PENDING_PER_PLAYER);
  });

  it("counts distinct keys PER OWNER, so one player cannot exhaust another's", () => {
    const full = keyed("p2", WORLD_MAX_KEYED_PENDING_PER_PLAYER);
    expect(plan(full, [{ delayMs: 1, key: "mine", action: "tick" }], "p1").ok).toBe(true);
  });

  it("counts the keys THIS COMMAND has already minted, not just the durable ones", () => {
    const one = keyed("p1", WORLD_MAX_KEYED_PENDING_PER_PLAYER - 1);
    const result = plan(one, [
      { delayMs: 1, key: "new-a", action: "tick" },
      { delayMs: 2, key: "new-b", action: "tick" },
    ]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-key-cap");
  });
});

describe("#105 — a command may not ask for an unbounded number of events", () => {
  it("REFUSES a batch past the per-command cap, which only UPSERTS can reach (#170)", () => {
    const held = keyed("p1", 1);
    const requests = Array.from({ length: WORLD_MAX_SCHEDULES_PER_COMMAND + 1 }, () => ({
      delayMs: 1,
      key: "k-0",
      action: "tick",
    }));
    const result = plan(held, requests);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-batch-cap");
    expect(result.refusal.owner).toBe("game");
    expect(result.refusal.message).toContain(String(WORLD_MAX_SCHEDULES_PER_COMMAND));
  });

  it("admits a batch exactly AT the per-command cap", () => {
    const held = keyed("p1", 1);
    const requests = Array.from({ length: WORLD_MAX_SCHEDULES_PER_COMMAND }, () => ({
      delayMs: 1,
      key: "k-0",
      action: "tick",
    }));
    expect(plan(held, requests).ok).toBe(true);
  });

  it("admits the ENCOURAGED shape whole: a keyed setup batch past the unkeyed cap (#170)", () => {
    const requests = Array.from({ length: 40 }, (_, i) => ({
      delayMs: 1,
      key: `building-${i}`,
      action: "tick",
    }));
    expect(plan([], requests).ok).toBe(true);
  });
});

describe("#105 — the per-world ceiling is the backstop", () => {
  it("REFUSES an event once the WORLD is at its ceiling, whoever asks", () => {
    const result = plan([], [{ delayMs: 1, action: "tick" }], "p1", {
      worldPending: WORLD_MAX_PENDING_EVENTS,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-world-cap");
    expect(result.refusal.owner).toBe("game");
    expect(result.refusal.message).toContain(String(WORLD_MAX_PENDING_EVENTS));
  });

  it("still admits an UPSERT at the ceiling, because it replaces rather than adds", () => {
    const held = keyed("p1", 1);
    const result = plan(held, [{ delayMs: 5, key: "k-0", action: "tick" }], "p1", {
      worldPending: WORLD_MAX_PENDING_EVENTS,
    });

    expect(result.ok).toBe(true);
  });

  it("admits the event that brings the world exactly TO the ceiling", () => {
    const result = plan([], [{ delayMs: 1, action: "tick" }], "p1", {
      worldPending: WORLD_MAX_PENDING_EVENTS - 1,
    });
    expect(result.ok).toBe(true);
  });
});

describe("#177 — a keyed timer can be taken back", () => {
  it("NAMES the pending row for deletion and plans no event in its place", () => {
    const held = plan([], [{ delayMs: 60_000, key: "raid", action: "resolveRaid" }]);
    const queue = applied([], held);

    const result = plan(queue, [{ cancel: "raid" }]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events).toEqual([]);
    expect(result.replaced).toEqual([queue[0]!.id]);
    expect(applied(queue, result)).toEqual([]);
  });

  it("is IDEMPOTENT: cancelling a key nothing holds changes nothing", () => {
    const held = unkeyed("p1", 2);
    const result = plan(held, [{ cancel: "never-armed" }]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events).toEqual([]);
    expect(result.replaced).toEqual([]);
    expect(applied(held, result)).toEqual(held);
  });

  it("reaches only THIS owner's key, so one player cannot forget another's timer", () => {
    const theirs = plan([], [{ delayMs: 60_000, key: "raid", action: "resolveRaid" }], "p2");
    const queue = applied([], theirs);

    const result = plan(queue, [{ cancel: "raid" }], "p1");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.replaced).toEqual([]);
    expect(applied(queue, result)).toEqual(queue);
  });

  it("FREES the keyed budget, which is what makes the cap's advice true", () => {
    const full = keyed("p1", WORLD_MAX_KEYED_PENDING_PER_PLAYER);
    const refused = plan(full, [{ delayMs: 5, key: "fresh", action: "tick" }]);
    expect(refused.ok).toBe(false);

    const result = plan(full, [
      { cancel: "k-0" },
      { delayMs: 5, key: "fresh", action: "tick" },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.replaced).toEqual([full[0]!.id]);
    expect(result.events.map((e) => e.key)).toEqual(["fresh"]);
  });

  it("FREES the world's own ceiling too, so a full queue is not a dead end", () => {
    const held = keyed("p1", 1);
    const refused = plan(held, [{ delayMs: 5, key: "fresh", action: "tick" }], "p1", {
      worldPending: WORLD_MAX_PENDING_EVENTS,
    });
    expect(refused.ok).toBe(false);

    const result = plan(
      held,
      [{ cancel: "k-0" }, { delayMs: 5, key: "fresh", action: "tick" }],
      "p1",
      { worldPending: WORLD_MAX_PENDING_EVENTS },
    );
    expect(result.ok).toBe(true);
  });

  it("takes back an event THIS SAME COMMAND armed, rather than planning a ghost", () => {
    const held = plan([], [{ delayMs: 1, key: "raid", action: "resolveRaid" }]);
    const queue = applied([], held);

    const result = plan(queue, [
      { delayMs: 60_000, key: "raid", action: "resolveRaid" },
      { cancel: "raid" },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events).toEqual([]);
    expect(result.replaced).toEqual([queue[0]!.id]);
    expect(applied(queue, result)).toEqual([]);
  });

  it("re-arming after a cancel in one command leaves exactly one event", () => {
    const held = plan([], [{ delayMs: 1, key: "raid", action: "resolveRaid" }]);
    const queue = applied([], held);

    const result = plan(queue, [
      { cancel: "raid" },
      { delayMs: 60_000, key: "raid", action: "resolveRaid" },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events).toHaveLength(1);
    expect(result.replaced).toEqual([queue[0]!.id]);
    expect(applied(queue, result)).toHaveLength(1);
  });

  it("charges a clock action's cancel to the WORLD, like its schedules", () => {
    const world = plan([], [{ delayMs: 1, key: "tick", action: "settle" }], null);
    const queue = applied([], world);
    expect(queue[0]!.owner).toBe(WORLD_OWNER);

    const result = plan(queue, [{ cancel: "tick" }], null);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.replaced).toEqual([queue[0]!.id]);
  });

  it("COUNTS AGAINST THE BATCH CAP, because the host still has to carry it", () => {
    const result = plan(
      [],
      Array.from({ length: WORLD_MAX_SCHEDULES_PER_COMMAND + 1 }, () => ({
        cancel: "raid",
      })),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-batch-cap");
  });

  it("REFUSES a cancel that names no key, at the offending line", () => {
    const result = plan([], [{ cancel: "" }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("invalid-schedule-cancel");
    expect(result.refusal.message).toMatch(/name the key/i);
  });
});

describe("planSchedules -- what a host can store (#602)", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  // {"s":"..."} is 8 bytes of framing around the string.
  const argsOf = (size: number) => ({ s: "x".repeat(size - 8) });

  it("admits a key of exactly the bound and refuses one byte over it", () => {
    const atBound = "k".repeat(WORLD_SCHEDULE_KEY_MAX_BYTES);
    expect(plan([], [{ delayMs: 1, action: "tick", key: atBound }]).ok).toBe(true);

    const over = plan([], [{ delayMs: 1, action: "tick", key: `${atBound}k` }]);
    expect(over.ok).toBe(false);
    if (over.ok) return;
    expect(over.refusal.code).toBe("schedule-key-too-long");
    expect(over.refusal.owner).toBe("game");
    expect(over.refusal.message).toContain(`${WORLD_SCHEDULE_KEY_MAX_BYTES + 1} bytes`);
    expect(over.refusal.message.length).toBeLessThan(600);
  });

  it("measures the key in UTF-8 BYTES, not characters", () => {
    // "€" is three UTF-8 bytes: 170 of them plus two ASCII letters is the bound exactly.
    const atBound = "€".repeat(170) + "ab";
    expect(bytes(atBound)).toBe(WORLD_SCHEDULE_KEY_MAX_BYTES);
    expect(plan([], [{ delayMs: 1, action: "tick", key: atBound }]).ok).toBe(true);

    const over = "€".repeat(171);
    expect(bytes(over)).toBe(WORLD_SCHEDULE_KEY_MAX_BYTES + 1);
    const result = plan([], [{ delayMs: 1, action: "tick", key: over }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-key-too-long");

    expect(plan([], [{ delayMs: 1, action: "tick", key: "😀".repeat(128) }]).ok).toBe(true);
    expect(plan([], [{ delayMs: 1, action: "tick", key: "😀".repeat(129) }]).ok).toBe(false);
  });

  it("fits a worst-case percent-encoded key in workerd's 2048-byte key with room for a prefix", () => {
    const worst = "€".repeat(170) + "ab";
    expect(bytes(encodeURIComponent(worst))).toBeLessThanOrEqual(3 * WORLD_SCHEDULE_KEY_MAX_BYTES);
    expect(2048 - 3 * WORLD_SCHEDULE_KEY_MAX_BYTES).toBeGreaterThanOrEqual(512);
  });

  it("refuses a CANCEL under a key no schedule could have been armed under", () => {
    const result = plan([], [{ cancel: "k".repeat(WORLD_SCHEDULE_KEY_MAX_BYTES + 1) }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-key-too-long");
    expect(plan([], [{ cancel: "k".repeat(WORLD_SCHEDULE_KEY_MAX_BYTES) }]).ok).toBe(true);
  });

  it("admits args of exactly the bound and refuses one byte over it", () => {
    const atBound = argsOf(WORLD_SCHEDULE_ARGS_MAX_BYTES);
    expect(bytes(JSON.stringify(atBound))).toBe(WORLD_SCHEDULE_ARGS_MAX_BYTES);
    expect(plan([], [{ delayMs: 1, action: "tick", args: atBound }]).ok).toBe(true);

    const over = plan([], [
      { delayMs: 1, action: "tick", args: argsOf(WORLD_SCHEDULE_ARGS_MAX_BYTES + 1) },
    ]);
    expect(over.ok).toBe(false);
    if (over.ok) return;
    expect(over.refusal.code).toBe("schedule-args-too-large");
    expect(over.refusal.owner).toBe("game");
    expect(over.refusal.message).toContain(`${WORLD_SCHEDULE_ARGS_MAX_BYTES + 1} bytes`);
  });

  it("measures args in UTF-8 bytes of their JSON, so multibyte text counts in full", () => {
    // 1364 "€" are 4092 bytes; with 8 bytes of framing that is 4100, over the bound.
    const args = { s: "€".repeat(1364) };
    expect(JSON.stringify(args).length).toBeLessThan(WORLD_SCHEDULE_ARGS_MAX_BYTES);
    const result = plan([], [{ delayMs: 1, action: "tick", args }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-args-too-large");
  });
});

describe("planSchedules -- how long an action name may be (#603)", () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;

  it("admits an action name of exactly the bound and refuses one byte over it", () => {
    const atBound = "a".repeat(WORLD_SCHEDULE_ACTION_MAX_BYTES);
    expect(plan([], [{ delayMs: 1, action: atBound }]).ok).toBe(true);

    const over = plan([], [{ delayMs: 1, action: `${atBound}a` }]);
    expect(over.ok).toBe(false);
    if (over.ok) return;
    expect(over.refusal.code).toBe("schedule-action-too-long");
    expect(over.refusal.owner).toBe("game");
    expect(over.refusal.message).toContain(`${WORLD_SCHEDULE_ACTION_MAX_BYTES + 1} bytes`);
    expect(over.refusal.message.length).toBeLessThan(600);
  });

  it("measures the action name in UTF-8 BYTES, not characters", () => {
    // 42 "€" are 126 bytes, plus two ASCII letters is the bound exactly.
    const atBound = "€".repeat(42) + "ab";
    expect(bytes(atBound)).toBe(WORLD_SCHEDULE_ACTION_MAX_BYTES);
    expect(plan([], [{ delayMs: 1, action: atBound }]).ok).toBe(true);

    const over = "€".repeat(43);
    expect(bytes(over)).toBe(WORLD_SCHEDULE_ACTION_MAX_BYTES + 1);
    const result = plan([], [{ delayMs: 1, action: over }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-action-too-long");
  });

  it("still refuses a missing action as a wake that runs nothing, not as a length", () => {
    const result = plan([], [{ delayMs: 1, action: "" }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("invalid-schedule-command");
  });
});

describe("planSchedules -- an empty key (#790)", () => {
  it("refuses an arm under an empty key, which no cancel could take back", () => {
    const result = plan([], [{ delayMs: 1000, action: "tick", key: "" }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-key-empty");
    expect(result.refusal.owner).toBe("game");
  });
});

describe("planSchedules -- a key a host can encode (#604)", () => {
  const HIGH = "\uD83D";
  const LOW = "\uDE00";

  it.each([
    ["a lone high surrogate", `raid${HIGH}`],
    ["a lone low surrogate", `${LOW}raid`],
    ["a pair in the wrong order", `${LOW}${HIGH}`],
    ["a high surrogate followed by an ordinary letter", `${HIGH}raid`],
  ])("refuses an arm under a key with %s", (_name, key) => {
    expect(() => encodeURIComponent(key)).toThrow(URIError);
    const result = plan([], [{ delayMs: 1, action: "tick", key }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-key-malformed");
    expect(result.refusal.owner).toBe("game");
    expect(() => encodeURIComponent(result.refusal.message)).not.toThrow();
  });

  it("refuses a CANCEL under a key with a lone surrogate", () => {
    const result = plan([], [{ cancel: `raid${HIGH}` }]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.refusal.code).toBe("schedule-key-malformed");
  });

  it("admits a well-formed surrogate PAIR, including at the byte bound", () => {
    const key = `${HIGH}${LOW}`.repeat(WORLD_SCHEDULE_KEY_MAX_BYTES / 4);
    expect(() => encodeURIComponent(key)).not.toThrow();
    expect(plan([], [{ delayMs: 1, action: "tick", key }]).ok).toBe(true);
    expect(plan([], [{ cancel: key }]).ok).toBe(true);
  });

  it("leaves args alone: a host stores them by structured clone, and JSON escapes a lone surrogate", () => {
    const args = { s: `raid${HIGH}` };
    expect(JSON.stringify(args)).toBe('{"s":"raid\\ud83d"}');
    expect(plan([], [{ delayMs: 1, action: "tick", args }]).ok).toBe(true);
  });
});
