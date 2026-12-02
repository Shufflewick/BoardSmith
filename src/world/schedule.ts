// Pure policy only: storage, alarms and the CPU budget are the host's, and lazy-vs-eager is the game's call.

/** One scheduled event, as the queue orders it. */
export interface ScheduledEvent {
  /** When it became due, in epoch ms. Handlers receive THIS, never `now`. */
  due: number;
  /** Monotonic insertion order, breaking ties within one millisecond. */
  seq: number;
  /** Present for a keyed (upserting) schedule; absent for a one-shot. */
  key?: string;
  /** The player whose budget this event is charged to, if any. */
  owner?: string;
  /**
   * How often this event repeats, in milliseconds. Absent for a one-shot.
   *
   * The parent re-arms the recurrence itself, in the same write that settles the
   * occurrence it just ran, so a handler never has to re-arm it. A handler that
   * upserts or cancels its own key is obeyed instead (see `DueOccurrenceRan`).
   */
  everyMs?: number;
}

/**
 * The next batch to run, and whether the queue is still behind afterwards.
 *
 * Ordered by `(due, seq)`, not `due` alone, so events scheduled in the same
 * millisecond run in insertion order however storage returns ties.
 *
 * `behind` is true when more events are due than the batch holds; the caller
 * re-arms to now on it.
 *
 * An event exactly at `now` is due.
 */
export function nextDueBatch<E extends ScheduledEvent>(
  events: readonly E[],
  now: number,
  batchSize: number,
): { batch: E[]; behind: boolean } {
  const due = events
    .filter((e) => e.due <= now)
    .sort((a, b) => (a.due === b.due ? a.seq - b.seq : a.due - b.due));
  return { batch: due.slice(0, batchSize), behind: due.length > batchSize };
}

/**
 * When the next alarm should fire, given what is queued.
 *
 * `events` may be just the earliest event, plus the earliest event due after
 * `now` when the first is already past; the whole queue gives the same answer.
 *
 *   Nothing queued: null, so nothing is armed.
 *   A timer still to come: its own due, however soon that is.
 *   Overdue work: `now`, or `retryAt` if the drain named one. A fresh timer
 *     beside a retry is still armed at its own due.
 *
 * `retryAt` is never before `now`: a wait the clock has already passed is now.
 */
export function rearmAt(
  events: readonly ScheduledEvent[],
  now: number,
  retryAt: number = now,
): number | null {
  if (events.length === 0) return null;
  const overdueAt = Math.max(now, retryAt);
  // A loop, not Math.min(...): spreading a queue past ~125k events overflows the stack (#791).
  let at = Infinity;
  for (const e of events) at = Math.min(at, e.due > now ? e.due : overdueAt);
  return at;
}

/**
 * How a recurring event that fell behind should be run: some real iterations,
 * then one coalesced call carrying how many were folded into it.
 *
 * Drift-free: each iteration's `due` is the first scheduled due plus a whole
 * number of intervals, never computed from `now`.
 *
 * `missedCount` is how many occurrences got no call of their own, and the
 * coalesced call is not one of them. So a handler integrates with
 * `1 + timing.missedCount`, and `maxReal` real iterations, plus the coalesced
 * one, plus its `missedCount`, is every occurrence that was due.
 *
 * `missedCount` is 0 on every real iteration, so a handler that ignores it is
 * correct whenever nothing was missed.
 */
export function catchUpPlan(
  firstDue: number,
  intervalMs: number,
  now: number,
  maxReal: number,
): Array<{ due: number; missedCount: number }> {
  if (intervalMs <= 0) throw new Error("A recurring event's interval must be positive.");
  if (firstDue > now) return [];

  const total = Math.floor((now - firstDue) / intervalMs) + 1;
  const real = Math.min(total, maxReal);

  const plan = Array.from({ length: real }, (_, i) => ({
    due: firstDue + i * intervalMs,
    missedCount: 0,
  }));
  if (total <= maxReal) return plan;

  // The folded call carries the last occurrence's due time; minus one because that call is itself the last occurrence.
  const folded = total - real - 1;
  plan.push({ due: firstDue + (total - 1) * intervalMs, missedCount: folded });
  return plan;
}

/**
 * The due a retry must carry so the fold is not lost: the inverse of
 * `catchUpPlan`'s fold.
 *
 * A coalesced call's `missedCount` exists only in the plan that produced it,
 * and a retry recomputes its plan from the stored row. Stamped at the coalesced
 * call's own due, a retry would owe one occurrence and lose the rest; stamped at
 * the first occurrence it stood for, recomputation regenerates exactly what is
 * still owed.
 *
 * `intervalMs` is the event's own `everyMs`, absent for a one-shot. An
 * occurrence with nothing folded answers its own due; a fold without an
 * interval throws.
 */
export function resumeDueOf(
  occurrence: { readonly due: number; readonly missedCount: number },
  intervalMs: number | undefined,
): number {
  if (occurrence.missedCount === 0) return occurrence.due;
  if (intervalMs === undefined) {
    throw new Error(
      "A one-shot event cannot fold, so it cannot be resumed from a folded occurrence: " +
        `only a recurrence can fold, and this occurrence claims ${occurrence.missedCount} ` +
        "missed with no interval to unwind them.",
    );
  }
  if (intervalMs <= 0) throw new Error("A recurring event's interval must be positive.");
  return occurrence.due - occurrence.missedCount * intervalMs;
}

/**
 * How one due event should be run, and where its recurrence goes next.
 *
 * A one-shot is one call at its own `due`, with `nextDue` null. A recurrence is
 * `catchUpPlan`'s schedule, and `nextDue` is the occurrence after the last one
 * this plan runs, including those the coalesced call stood for, for the parent
 * to re-arm in the same write that settles what it ran.
 *
 * A recurrence whose `due` is still in the future is answered as one call at
 * that due, so the plan is never empty.
 */
export function occurrencesDue(
  event: ScheduledEvent,
  now: number,
  maxReal: number,
): { occurrences: Array<{ due: number; missedCount: number }>; nextDue: number | null } {
  const interval = event.everyMs;
  if (interval === undefined) {
    return { occurrences: [{ due: event.due, missedCount: 0 }], nextDue: null };
  }
  const plan = catchUpPlan(event.due, interval, now, maxReal);
  const last = plan.at(-1);
  if (last === undefined) {
    return { occurrences: [{ due: event.due, missedCount: 0 }], nextDue: event.due + interval };
  }
  return { occurrences: plan, nextDue: last.due + interval };
}

/**
 * How one occurrence of a due event went, as a host's `call` answers it.
 *
 * `ended` is true when that occurrence ended the world: the occurrences after it
 * do not run.
 *
 * `displaced` is true when that occurrence's own schedule plan upserted or
 * cancelled the event's own key, so the plan's `replaced` holds the event's id.
 * The handler's request wins: the host does not re-arm the event at `owedDue`,
 * the plan's own events are the whole of what is queued under that key, and the
 * occurrences the old recurrence still owed are not run.
 */
export interface DueOccurrenceRan {
  readonly ended: boolean;
  readonly displaced: boolean;
}

/**
 * What one due event came to, once every occurrence that could run has.
 *
 * `ran`: every occurrence ran, or one ended the world or displaced its own
 * event. `nextDue` is where the recurrence goes next (`occurrencesDue`'s
 * answer), or null for a one-shot, for a world that ended, and for an event
 * whose handler upserted or cancelled its own key.
 *
 * `refused`: the occurrence at index `ran` threw `error`, and nothing after it
 * was tried. `resumeDue` is where the event must stand for a retry to owe
 * exactly what is left: its own `due` when the first occurrence refused, and
 * otherwise `resumeDueOf` of the one that refused, so a refused coalesced call
 * keeps its fold and the occurrences before it are not run twice.
 *
 * Dues, not rows: how a host turns a due back into a queued row is the host's.
 */
export type DueOccurrencesOutcome =
  | {
      readonly kind: "ran";
      readonly ran: number;
      readonly ended: boolean;
      readonly nextDue: number | null;
    }
  | {
      readonly kind: "refused";
      readonly ran: number;
      readonly error: unknown;
      readonly resumeDue: number;
    };

/**
 * Run one due event: every occurrence of it that is due at `now`, in order.
 *
 * Pure apart from `call`, the host's dispatch of one occurrence. The first
 * occurrence that throws stops the loop and is answered as `refused` rather than
 * rethrown, so the host decides what its failure means.
 *
 * `call` is also told `owedDue`: where the queue stands once that occurrence is
 * durable (the next occurrence still owed, through `resumeDueOf`, or `nextDue`
 * on the last). A host that checkpoints per occurrence commits the event
 * re-armed there in the same write; a host that checkpoints per batch can ignore
 * it and use the outcome. Either way a refusal at index k > 0 resumes at the
 * `owedDue` occurrence k - 1 was handed.
 *
 * An occurrence that displaced its own event is the last one: the host does not
 * write its `owedDue`, and the outcome's `nextDue` is null.
 */
export async function runDueOccurrences(
  event: ScheduledEvent,
  now: number,
  budgets: { readonly catchUpMaxRealIterations: number },
  call: (
    timing: { readonly due: number; readonly missedCount: number },
    owedDue: number | null,
  ) => Promise<DueOccurrenceRan>,
): Promise<DueOccurrencesOutcome> {
  const { occurrences, nextDue } = occurrencesDue(event, now, budgets.catchUpMaxRealIterations);
  for (const [index, timing] of occurrences.entries()) {
    const following = occurrences[index + 1];
    const owedDue = following === undefined ? nextDue : resumeDueOf(following, event.everyMs);
    let ran: DueOccurrenceRan;
    try {
      ran = await call(timing, owedDue);
    } catch (error) {
      return {
        kind: "refused",
        ran: index,
        error,
        resumeDue: index === 0 ? event.due : resumeDueOf(timing, event.everyMs),
      };
    }
    if (ran.ended) return { kind: "ran", ran: index + 1, ended: true, nextDue: null };
    if (ran.displaced) return { kind: "ran", ran: index + 1, ended: false, nextDue: null };
  }
  return { kind: "ran", ran: occurrences.length, ended: false, nextDue };
}

// The refusal names all three ways forward, since a refusal with no way forward is a trap (#35).
export function unkeyedScheduleRefusal(
  pendingUnkeyed: number,
  owner: string,
  cap: number,
): string | null {
  if (pendingUnkeyed < cap) return null;
  return (
    `Player ${owner} already has ${pendingUnkeyed} unkeyed events pending, which is this world's limit. ` +
    `Three ways forward, and the first is almost always the right one: ` +
    `(1) give the schedule a KEY -- a keyed schedule upserts, so its count never grows; ` +
    `(2) cancel a timer you no longer need with \`ctx.world.cancel(key)\` -- which is another ` +
    `reason for (1), because a key is the only handle a cancel has; ` +
    `(3) make the effect LAZY -- if it is only visible when someone next looks, write a ` +
    `completesAt timestamp into state and compute it on read, which costs no wake at all.`
  );
}

// Only a new key is checked: an upsert of a held key grows nothing, so it is admitted even at the cap (#105).
export function keyedScheduleRefusal(
  pendingKeyed: number,
  owner: string,
  cap: number,
): string | null {
  if (pendingKeyed < cap) return null;
  return (
    `Player ${owner} already holds ${pendingKeyed} pending keyed timers, which is this world's ` +
    `limit per player. A key that is never used twice is a one-shot wearing a key, and this ` +
    `world just refused the ${pendingKeyed + 1}th of them. Three ways forward: ` +
    `(1) REUSE a key you already hold -- scheduling under it replaces the pending timer and ` +
    `costs nothing new, which is what keys are for; ` +
    `(2) call \`ctx.world.cancel(key)\` on a pending timer you no longer need; ` +
    `(3) make the effect LAZY -- if it is only visible when someone next looks, write a ` +
    `completesAt timestamp into state and compute it on read, which costs no wake at all.`
  );
}

// Counted per request so it lands at the offending line; it must not advise keys, which the author already used (#170).
export function scheduleBatchRefusal(
  requested: number,
  cap: number,
): string | null {
  if (requested < cap) return null;
  return (
    `One command asked to schedule ${requested + 1} events, and a command may ask for at most ` +
    `${cap} -- everything one owner may hold pending at once, keyed and unkeyed together, so a ` +
    `bigger ask could never all be admitted for one owner anyway. Two ways forward: (1) SPLIT ` +
    `the batch across ` +
    `commands -- arm what this command is about now and let a later command, or a keyed timer ` +
    `that fires next, arm the rest; (2) make some of the effects LAZY -- if an effect is only ` +
    `visible when someone next looks, write a completesAt timestamp into state and compute it ` +
    `on read, which costs no event at all.`
  );
}

// Game-owned though world-wide: only bundles fill the queue, so parking the world would kill it for one bundle.
export function worldQueueRefusal(
  worldPending: number,
  cap: number,
): string | null {
  if (worldPending < cap) return null;
  return (
    `This world already holds ${worldPending} pending scheduled events, which is its whole ` +
    `queue's limit of ${cap}. Nothing new can be scheduled until some of them come due. This ` +
    `is a world being filled rather than played: look for a handler that schedules on every ` +
    `command instead of re-arming one keyed timer, and for effects that could be LAZY -- a ` +
    `completesAt timestamp computed on read costs no queue at all.`
  );
}
