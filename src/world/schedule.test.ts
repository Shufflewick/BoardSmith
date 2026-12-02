import { describe, expect, test } from "vitest";
import {
  catchUpPlan,
  occurrencesDue,
  resumeDueOf,
  runDueOccurrences,
  nextDueBatch,
  rearmAt,
  scheduleBatchRefusal,
  unkeyedScheduleRefusal,
  type ScheduledEvent,
} from "./schedule.js";
import { worldBudgets } from "./budgets.js";

const BUDGETS = worldBudgets();
const WORLD_DRAIN_BATCH = BUDGETS.drainBatch;
const WORLD_CATCHUP_MAX_REAL_ITERATIONS = BUDGETS.catchUpMaxRealIterations;
const WORLD_MAX_UNKEYED_PENDING_PER_PLAYER = BUDGETS.maxUnkeyedPendingPerPlayer;
const WORLD_MAX_KEYED_PENDING_PER_PLAYER = BUDGETS.maxKeyedPendingPerPlayer;
const WORLD_MAX_SCHEDULES_PER_COMMAND = BUDGETS.maxSchedulesPerCommand;

const ev = (due: number, seq: number, rest: Partial<ScheduledEvent> = {}): ScheduledEvent => ({
  due,
  seq,
  ...rest,
});

describe("nextDueBatch — what runs, in what order", () => {
  test("orders by (due, seq), so a same-millisecond tie is insertion order", () => {
    const { batch } = nextDueBatch([ev(100, 3), ev(100, 1), ev(50, 9), ev(100, 2)], 200, WORLD_DRAIN_BATCH);
    expect(batch.map((e) => e.seq)).toEqual([9, 1, 2, 3]);
  });

  test("an event exactly AT now is due", () => {
    expect(nextDueBatch([ev(100, 1)], 100, WORLD_DRAIN_BATCH).batch).toHaveLength(1);
    expect(nextDueBatch([ev(101, 1)], 100, WORLD_DRAIN_BATCH).batch).toHaveLength(0);
  });

  test("leaves future events alone", () => {
    const { batch, behind } = nextDueBatch([ev(50, 1), ev(500, 2)], 100, WORLD_DRAIN_BATCH);
    expect(batch.map((e) => e.seq)).toEqual([1]);
    expect(behind).toBe(false);
  });

  test("caps at the batch size and reports that it is still behind", () => {
    const many = Array.from({ length: WORLD_DRAIN_BATCH + 5 }, (_, i) => ev(1, i));
    const { batch, behind } = nextDueBatch(many, 10_000, WORLD_DRAIN_BATCH);
    expect(batch).toHaveLength(WORLD_DRAIN_BATCH);
    expect(behind).toBe(true);
  });

  test("an exactly-full batch is NOT behind", () => {
    const exact = Array.from({ length: WORLD_DRAIN_BATCH }, (_, i) => ev(1, i));
    expect(nextDueBatch(exact, 10_000, WORLD_DRAIN_BATCH).behind).toBe(false);
  });
});

describe("rearmAt — when the next alarm fires", () => {
  test("nothing queued -> NULL, so an idle world has no alarm armed at all", () => {
    expect(rearmAt([], 500)).toBeNull();
  });

  test("a timer still to come is armed AT ITS DUE, however soon that is (#344)", () => {
    expect(rearmAt([ev(501, 1)], 500)).toBe(501);
    expect(rearmAt([ev(500 + 30_000, 1)], 500)).toBe(500 + 30_000);
  });

  test("a queue larger than the call stack's argument limit still arms (#791)", () => {
    const events = Array.from({ length: 130_000 }, (_, i) => ev(1_000 + i, i));
    expect(rearmAt(events, 500)).toBe(1_000);
  });

  test("an OVERDUE event is armed for NOW, whether the drain was behind or the queue is stale", () => {
    expect(rearmAt([ev(0, 1)], 500)).toBe(500);
    expect(rearmAt([ev(500, 1)], 500)).toBe(500);
  });

  test("overdue work that is a RETRY waits for `retryAt`, and never longer than it", () => {
    expect(rearmAt([ev(0, 1)], 500, 900)).toBe(900);
    expect(rearmAt([ev(0, 1)], 500, 100)).toBe(500);
  });

  test("a fresh timer beside a retry is NOT held to the retry's wait (#344)", () => {
    expect(rearmAt([ev(0, 1), ev(700, 2)], 500, 900)).toBe(700);
    expect(rearmAt([ev(0, 1), ev(1_500, 2)], 500, 900)).toBe(900);
  });
});

describe("catchUpPlan — integrate, never replay", () => {
  const HOUR = 3_600_000;

  test("nothing due yet is an empty plan", () => {
    expect(catchUpPlan(1000, HOUR, 500, WORLD_CATCHUP_MAX_REAL_ITERATIONS)).toEqual([]);
  });

  test("one occurrence due runs once, with nothing folded in", () => {
    expect(catchUpPlan(1000, HOUR, 1000, WORLD_CATCHUP_MAX_REAL_ITERATIONS)).toEqual([{ due: 1000, missedCount: 0 }]);
  });

  test("THE #35 CASE: three missed days run four real iterations then ONE coalesced call", () => {
    const plan = catchUpPlan(0, HOUR, 72 * HOUR, WORLD_CATCHUP_MAX_REAL_ITERATIONS);
    expect(plan).toHaveLength(WORLD_CATCHUP_MAX_REAL_ITERATIONS + 1);
    expect(plan.slice(0, 4).map((p) => p.missedCount)).toEqual([0, 0, 0, 0]);
    expect(plan.at(-1)!.missedCount).toBe(68);
    expect(WORLD_CATCHUP_MAX_REAL_ITERATIONS + 1 + plan.at(-1)!.missedCount).toBe(73);
  });

  test("the coalesced call is stamped with the LAST occurrence's due, not the first", () => {
    const plan = catchUpPlan(0, HOUR, 72 * HOUR, WORLD_CATCHUP_MAX_REAL_ITERATIONS);
    expect(plan.at(-1)!.due).toBe(72 * HOUR);
  });

  test("DRIFT-FREE: every real iteration is firstDue + n*interval, never now-based", () => {
    // now is deliberately off an interval boundary; any due derived from it would skew the sequence.
    const plan = catchUpPlan(0, HOUR, 2 * HOUR + 137, WORLD_CATCHUP_MAX_REAL_ITERATIONS);
    expect(plan.map((p) => p.due)).toEqual([0, HOUR, 2 * HOUR]);
  });

  test("exactly at the real-iteration ceiling folds nothing", () => {
    const plan = catchUpPlan(0, HOUR, (WORLD_CATCHUP_MAX_REAL_ITERATIONS - 1) * HOUR, WORLD_CATCHUP_MAX_REAL_ITERATIONS);
    expect(plan).toHaveLength(WORLD_CATCHUP_MAX_REAL_ITERATIONS);
    expect(plan.every((p) => p.missedCount === 0)).toBe(true);
  });

  test("ONE occurrence past the ceiling folds nothing into anybody", () => {
    const plan = catchUpPlan(0, HOUR, WORLD_CATCHUP_MAX_REAL_ITERATIONS * HOUR, WORLD_CATCHUP_MAX_REAL_ITERATIONS);
    expect(plan).toHaveLength(WORLD_CATCHUP_MAX_REAL_ITERATIONS + 1);
    expect(plan.every((p) => p.missedCount === 0)).toBe(true);
  });

  test("refuses a non-positive interval rather than looping forever", () => {
    expect(() => catchUpPlan(0, 0, 1000, WORLD_CATCHUP_MAX_REAL_ITERATIONS)).toThrow(/interval must be positive/);
    expect(() => catchUpPlan(0, -1, 1000, WORLD_CATCHUP_MAX_REAL_ITERATIONS)).toThrow(/interval must be positive/);
  });
});

describe("resumeDueOf — the INVERSE of the fold (#178)", () => {
  const HOUR = 3_600_000;

  test("a REAL iteration resumes at its own due, because it folded nothing", () => {
    expect(resumeDueOf({ due: 5 * HOUR, missedCount: 0 }, HOUR)).toBe(5 * HOUR);
  });

  test("a COALESCED call resumes at the FIRST occurrence it stood for", () => {
    expect(resumeDueOf({ due: 72 * HOUR, missedCount: 68 }, HOUR)).toBe(4 * HOUR);
  });

  test("a ONE-SHOT resumes at its own due, and needs no interval to say so", () => {
    expect(resumeDueOf({ due: 1000, missedCount: 0 }, undefined)).toBe(1000);
  });

  test("REFUSES a fold with no interval to unwind it, rather than guessing", () => {
    expect(() => resumeDueOf({ due: 1000, missedCount: 3 }, undefined)).toThrow(
      /only a recurrence can fold/i,
    );
  });

  test("refuses a non-positive interval, exactly as the fold does", () => {
    expect(() => resumeDueOf({ due: 1000, missedCount: 1 }, 0)).toThrow(
      /interval must be positive/,
    );
  });

  test("FOLD, FAIL, RESUME: the recovered due regenerates everything still owed", () => {
    const maxReal = WORLD_CATCHUP_MAX_REAL_ITERATIONS;
    const now = 72 * HOUR;
    const first = catchUpPlan(0, HOUR, now, maxReal);
    const failed = first.at(-1)!;
    expect(failed.missedCount).toBeGreaterThan(0);

    const resume = resumeDueOf(failed, HOUR);
    const retry = catchUpPlan(resume, HOUR, now, maxReal);

    const unfolded = retry.flatMap((call) =>
      Array.from({ length: 1 + call.missedCount }, (_, i) => call.due - i * HOUR),
    );
    expect(new Set(unfolded)).toEqual(
      new Set(
        Array.from({ length: 69 }, (_, i) => resume + i * HOUR),
      ),
    );
    for (const ran of first.slice(0, -1)) expect(unfolded).not.toContain(ran.due);
  });

  test("a resume that is retried again converges rather than sliding backwards", () => {
    const maxReal = WORLD_CATCHUP_MAX_REAL_ITERATIONS;
    const now = 72 * HOUR;
    const once = resumeDueOf(catchUpPlan(0, HOUR, now, maxReal).at(-1)!, HOUR);
    const twice = resumeDueOf(catchUpPlan(once, HOUR, now, maxReal).at(-1)!, HOUR);
    expect(twice).toBeGreaterThan(once);
  });
});

describe("occurrencesDue — what the drain actually runs, and where it re-arms", () => {
  const HOUR = 3_600_000;

  test("a ONE-SHOT is one call and no next occurrence", () => {
    expect(occurrencesDue({ due: 1000, seq: 1 }, 9999, WORLD_CATCHUP_MAX_REAL_ITERATIONS)).toEqual({
      occurrences: [{ due: 1000, missedCount: 0 }],
      nextDue: null,
    });
  });

  test("a PUNCTUAL recurrence is one call, re-armed one interval on", () => {
    expect(occurrencesDue({ due: 1000, seq: 1, everyMs: HOUR }, 1000, WORLD_CATCHUP_MAX_REAL_ITERATIONS)).toEqual({
      occurrences: [{ due: 1000, missedCount: 0 }],
      nextDue: 1000 + HOUR,
    });
  });

  test("a BEHIND recurrence comes out of ONE wake armed for the present", () => {
    const behind = occurrencesDue({ due: 0, seq: 1, everyMs: HOUR }, 72 * HOUR, WORLD_CATCHUP_MAX_REAL_ITERATIONS);
    expect(behind.occurrences).toHaveLength(WORLD_CATCHUP_MAX_REAL_ITERATIONS + 1);
    expect(behind.nextDue).toBe(73 * HOUR);
    expect(behind.nextDue).toBeGreaterThan(72 * HOUR);
  });
});

describe("runDueOccurrences — the one occurrence loop every host runs (#538, #539)", () => {
  const HOUR = 3_600_000;
  // Two real iterations then a coalesced call, so a short case reaches the fold.
  const FOLD_AFTER_TWO = { catchUpMaxRealIterations: 2 };

  function host(options: { refuseAt?: number; endAt?: number; displaceAt?: number } = {}) {
    const calls: Array<{ due: number; missedCount: number; owedDue: number | null }> = [];
    const call = async (timing: { due: number; missedCount: number }, owedDue: number | null) => {
      const index = calls.length;
      calls.push({ ...timing, owedDue });
      if (index === options.refuseAt) throw new Error(`refused at ${index}`);
      return { ended: index === options.endAt, displaced: index === options.displaceAt };
    };
    return { calls, call };
  }

  test("a ONE-SHOT is one call, and nothing is owed after it", async () => {
    const { calls, call } = host();
    const outcome = await runDueOccurrences({ due: 1000, seq: 1 }, 9999, BUDGETS, call);
    expect(calls).toEqual([{ due: 1000, missedCount: 0, owedDue: null }]);
    expect(outcome).toEqual({ kind: "ran", ran: 1, ended: false, nextDue: null });
  });

  test("a BEHIND recurrence runs its real iterations, then the coalesced call", async () => {
    const { calls, call } = host();
    const outcome = await runDueOccurrences(
      { due: 0, seq: 1, everyMs: HOUR },
      4 * HOUR,
      FOLD_AFTER_TWO,
      call,
    );
    expect(calls).toEqual([
      { due: 0, missedCount: 0, owedDue: HOUR },
      { due: HOUR, missedCount: 0, owedDue: 2 * HOUR },
      { due: 4 * HOUR, missedCount: 2, owedDue: 5 * HOUR },
    ]);
    expect(outcome).toEqual({ kind: "ran", ran: 3, ended: false, nextDue: 5 * HOUR });
  });

  test("a refusal at the FIRST occurrence resumes where the event already was", async () => {
    const { call } = host({ refuseAt: 0 });
    const outcome = await runDueOccurrences({ due: 0, seq: 1, everyMs: HOUR }, 4 * HOUR, FOLD_AFTER_TWO, call);
    expect(outcome).toMatchObject({ kind: "refused", ran: 0, resumeDue: 0 });
    expect((outcome as { error: Error }).error.message).toBe("refused at 0");
  });

  test("a refusal at a LATER occurrence resumes at that occurrence, not the first", async () => {
    const { calls, call } = host({ refuseAt: 1 });
    const outcome = await runDueOccurrences({ due: 0, seq: 1, everyMs: HOUR }, 4 * HOUR, FOLD_AFTER_TWO, call);
    expect(calls).toHaveLength(2);
    expect(outcome).toMatchObject({ kind: "refused", ran: 1, resumeDue: HOUR });
  });

  test("a refusal on the COALESCED call resumes at the first occurrence it stood for (#155)", async () => {
    const { call } = host({ refuseAt: 2 });
    const outcome = await runDueOccurrences({ due: 0, seq: 1, everyMs: HOUR }, 4 * HOUR, FOLD_AFTER_TWO, call);
    expect(outcome).toMatchObject({ kind: "refused", ran: 2, resumeDue: 2 * HOUR });
  });

  test("an occurrence that ENDS the world is the last one run, and nothing is re-armed", async () => {
    const { calls, call } = host({ endAt: 1 });
    const outcome = await runDueOccurrences({ due: 0, seq: 1, everyMs: HOUR }, 4 * HOUR, FOLD_AFTER_TWO, call);
    expect(calls).toHaveLength(2);
    expect(outcome).toEqual({ kind: "ran", ran: 2, ended: true, nextDue: null });
  });

  test("an occurrence whose own plan DISPLACED the event is the last one run, and nothing is re-armed (#583)", async () => {
    const { calls, call } = host({ displaceAt: 1 });
    const outcome = await runDueOccurrences({ due: 0, seq: 1, everyMs: HOUR }, 4 * HOUR, FOLD_AFTER_TWO, call);
    expect(calls).toHaveLength(2);
    expect(outcome).toEqual({ kind: "ran", ran: 2, ended: false, nextDue: null });
  });
});

describe("unkeyedScheduleRefusal — the one refusal in the design", () => {
  test("names all THREE ways forward, because a refusal without one is a trap", () => {
    const message = unkeyedScheduleRefusal(WORLD_MAX_UNKEYED_PENDING_PER_PLAYER, "ada", WORLD_MAX_UNKEYED_PENDING_PER_PLAYER)!;
    expect(message).toContain("ada");
    expect(message).toMatch(/key/i);
    expect(message).toMatch(/cancel/i);
    expect(message).toMatch(/lazy/i);
    expect(message).toContain("completesAt");
  });
});

describe("scheduleBatchRefusal — admits a mixed batch, refuses past the cap with a way forward (#170)", () => {
  test("admits a MIXED batch every holding cap would admit whole (#205)", () => {
    expect(
      scheduleBatchRefusal(WORLD_MAX_KEYED_PENDING_PER_PLAYER + 1, WORLD_MAX_SCHEDULES_PER_COMMAND),
    ).toBeNull();
  });

  test("still refuses an ask past the cap, naming the number", () => {
    const message = scheduleBatchRefusal(WORLD_MAX_SCHEDULES_PER_COMMAND, WORLD_MAX_SCHEDULES_PER_COMMAND)!;
    expect(message).not.toBeNull();
    expect(message).toContain(String(WORLD_MAX_SCHEDULES_PER_COMMAND));
  });

  test("names ways forward the author has NOT already taken", () => {
    const message = scheduleBatchRefusal(WORLD_MAX_SCHEDULES_PER_COMMAND, WORLD_MAX_SCHEDULES_PER_COMMAND)!;
    expect(message).toMatch(/split/i);
    expect(message).toMatch(/lazy/i);
    expect(message).toContain("completesAt");
    expect(message).not.toContain("give each thing a stable key");
  });
});
