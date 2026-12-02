// A handler only requests schedules: the parent stamps the owner and is the only writer to the queue.
import {
  keyedScheduleRefusal,
  scheduleBatchRefusal,
  unkeyedScheduleRefusal,
  worldQueueRefusal,
  type ScheduledEvent,
} from "./schedule.js";
import { worldRefusal, type WorldRefusal } from "./refusals.js";
import type { WorldBudgets } from "./budgets.js";

/**
 * The owner charged for an event a due event's own handler scheduled.
 *
 * Reserved rather than absent, so the caps count it: an unowned event would be
 * uncapped. The colon makes it unforgeable, because a platform user id never
 * contains one.
 */
export const WORLD_OWNER = "world:self";

/**
 * What a handler asks for when it calls `ctx.schedule()`.
 *
 * When it comes due the world runs the named `action`, the same dispatch a
 * player's command reaches. Only `args` is opaque to the platform.
 */
export interface ScheduleArm {
  /**
   * How far in the future, in milliseconds. Measured from the command's
   * arrival rather than from wall clock at application time, so a world that
   * drained late schedules the same instant a punctual one would.
   *
   * The event fires at this delay, however soon: `delayMs: 30_000` lands at
   * thirty seconds. A negative or non-finite delay is refused.
   */
  readonly delayMs: number;
  /** Present for a keyed (upserting) schedule; absent for a one-shot. */
  readonly key?: string;
  /**
   * The action the world runs when this comes due: a name in the game's action
   * registry, the same one a player's command reaches.
   *
   * It must be seatless. A scheduled event has nobody acting, so an action that
   * belongs to a seat is refused rather than given an invented player.
   */
  readonly action: string;
  /**
   * The action's own arguments, opaque to the platform. Absent means none.
   *
   * JSON scalars only, never an element reference: a schedule row outlives
   * eviction, so a stored element id may name an element that is not resident
   * when the event comes due, or one re-minted since. Pass the partition name and
   * let the action look inside it. Refused when scheduled, so the scheduling
   * action unwinds.
   */
  readonly args?: Readonly<Record<string, unknown>>;
  /**
   * How often to repeat, in milliseconds. Absent asks for a one-shot.
   *
   * `delayMs` is when the first occurrence is due; `everyMs` is the gap between
   * every occurrence after it. The platform re-arms the recurrence itself, in the
   * same write that settles the occurrence it just ran, so a handler never
   * re-arms it. A recurrence is one queued row against every cap.
   *
   * A world that was away longer than the interval catches up in one wake:
   * `catchUpPlan` folds every occurrence that came due.
   *
   * Its own handler has the last word. An occurrence that schedules under the
   * recurrence's own key sets its new timing (a new interval, or a one-shot), one
   * that cancels the key stops it, and no occurrence the old one still owed is
   * run. Scheduling any other key leaves the re-arm alone. Only a world-owned
   * recurrence is its handler's own key: a due handler runs as the clock, so a
   * recurrence a seat armed keeps re-arming (docs/persistent-worlds.md, "Writing
   * an occupied world's lifecycle with it").
   */
  readonly everyMs?: number;
}

/**
 * The longest schedule key, in UTF-8 bytes, any host must be able to store.
 *
 * Sized so the key percent-encoded, plus a host's own prefix, fits a 2048-byte
 * storage key. A cancel naming a longer key is refused, since no arm can hold
 * one.
 */
export const WORLD_SCHEDULE_KEY_MAX_BYTES = 512;

/**
 * The largest schedule args, as UTF-8 bytes of their JSON.
 *
 * Args should name things (a partition, a seat, a short label), not carry them.
 */
export const WORLD_SCHEDULE_ARGS_MAX_BYTES = 4096;

/**
 * The longest action name a schedule may carry, in UTF-8 bytes.
 *
 * The engine also refuses a name that is not a registered action, but only the
 * engine holds that list, so the shape both sides check bounds the length.
 */
export const WORLD_SCHEDULE_ACTION_MAX_BYTES = 128;

/**
 * Take back a keyed timer this owner holds.
 *
 * A pending event is addressed by `(owner, key)`, and the owner is stamped from
 * the acting seat exactly as for an arm, so a bundle can neither charge its
 * events to somebody else nor cancel somebody else's timer. An unkeyed event
 * has no name to address it by, so it cannot be cancelled.
 *
 * Idempotent: cancelling a key nothing holds is a no-op, not a refusal. When
 * whoever arrives first clears a keyed deadline, the loser, whose timer may
 * already have fired, must not be refused over a race it cannot observe.
 */
export interface ScheduleCancel {
  /** The key the timer was armed under. This owner's; there is no other. */
  readonly cancel: string;
}

/**
 * What one handler asked the host to do to the queue: arm something, or forget
 * something.
 *
 * One ordered list, because order matters within a command: cancel-then-arm
 * under one key leaves a timer, and arm-then-cancel leaves none.
 */
export type ScheduleRequest = ScheduleArm | ScheduleCancel;

function isCancel(request: ScheduleRequest): request is ScheduleCancel {
  return "cancel" in request;
}

/**
 * One queued event, as a host stores it.
 *
 * `args` is always present and never `undefined`, so a drain never has to tell
 * "no arguments" from "arguments I could not see".
 */
export interface PlannedEvent extends ScheduledEvent {
  id: string;
  attempts: number;
  action: string;
  args: Readonly<Record<string, unknown>>;
  /**
   * Whose budget this event is charged to, and it is never absent.
   *
   * The acting player, or `WORLD_OWNER` for the clock's own work.
   * `ScheduledEvent` leaves it optional because the pure policy is asked about
   * events not yet planned; this narrowing makes an event no cap counts
   * unrepresentable.
   */
  owner: string;
}

/**
 * What the parent should do with a command's schedule requests.
 *
 * A refusal replaces the whole batch rather than applying some of it: the
 * handler ran to completion believing every request was taken.
 *
 * `replaced` are the storage keys a keyed upsert or a cancel displaced, so the
 * caller removes them rather than letting a keyed schedule add beside its
 * predecessor.
 */
type SchedulePlan =
  | {
      readonly ok: true;
      readonly events: readonly PlannedEvent[];
      readonly replaced: readonly string[];
    }
  | { readonly ok: false; readonly refusal: WorldRefusal };

/**
 * Apply one command's schedule requests to the queue.
 *
 * Pure: `arrivedAt`, `nextSeq`, the id minter, the allowance and the keyed
 * lookup are all passed in, so the same command against the same queue plans
 * the same events.
 *
 * It is told about the queue rather than handed it: the caller supplies the
 * `ScheduleAllowance` and where the pending event for a given key lives, each a
 * bounded list or a point read, never a read of the whole queue.
 *
 * Dues are measured from `arrivedAt`, not `Date.now()`, so a world that woke
 * late does not schedule everything late in turn. It is the same instant the
 * bundle read as `ctx.now`.
 */
export function planSchedules(
  requests: readonly ScheduleRequest[],
  context: {
    readonly owner: string | null;
    readonly arrivedAt: number;
    readonly nextSeq: number;
    readonly mintId: (index: number) => string;
    /** What this owner, and this world, already hold pending. */
    readonly allowance: ScheduleAllowance;
    /** THE CEILINGS THIS HOST RUNS. Passed rather than read, so a laptop and a
     *  hosting platform cannot silently disagree about what a world admits. */
    readonly budgets: WorldBudgets;
    /** The storage key of this owner's pending event under `key`, if any. */
    readonly replaces: (key: string) => string | undefined;
  },
): SchedulePlan {
  // A due event's own schedules are charged to the world, never to whoever acted last.
  const owner = context.owner ?? WORLD_OWNER;

  // A cancel blanks its slot instead of splicing, because plannedByKey holds indexes into this list.
  const planned: Array<PlannedEvent | null> = [];
  // A set: an arm and a later cancel under one key name the same displaced row.
  const replaced = new Set<string>();
  const plannedByKey = new Map<string, number>();
  let seq = context.nextSeq;
  const budget = scheduleBudget(owner, context.allowance, context.budgets);

  for (const [index, request] of requests.entries()) {
    const refusal = budget.admit(request);
    if (refusal !== null) return { ok: false, refusal };

    if (isCancel(request)) forget(request.cancel);
    else arm(request, index);
  }

  return {
    ok: true,
    events: planned.filter((event): event is PlannedEvent => event !== null),
    replaced: [...replaced],
  };

  function arm(request: ScheduleArm, index: number): void {
    const armed: PlannedEvent = {
      id: context.mintId(index),
      due: context.arrivedAt + request.delayMs,
      seq: seq++,
      attempts: 0,
      action: request.action,
      args: request.args ?? {},
      owner,
      ...(request.key === undefined ? {} : { key: request.key }),
      // The interval travels with the event: the drain needs it to tell a lagging recurrence from one-shots (#127).
      ...(request.everyMs === undefined ? {} : { everyMs: request.everyMs }),
    };

    if (request.key === undefined) {
      planned.push(armed);
      return;
    }

    const already = plannedByKey.get(request.key);
    if (already !== undefined) {
      planned[already] = armed;
      return;
    }
    const durable = context.replaces(request.key);
    if (durable !== undefined) replaced.add(durable);
    plannedByKey.set(request.key, planned.length);
    planned.push(armed);
  }

  // Both: the command may have armed under this key a line ago, which already displaced a durable row.
  function forget(key: string): void {
    const mine = plannedByKey.get(key);
    if (mine !== undefined) {
      planned[mine] = null;
      plannedByKey.delete(key);
    }
    const durable = context.replaces(key);
    if (durable !== undefined) replaced.add(durable);
  }
}

/**
 * What the queue already holds, as the caps need to see it.
 *
 * Data, not a query, because it crosses the isolate boundary: the parent sends
 * it with the command so `ctx.schedule()` can refuse at the offending line and
 * the rollback leaves the world unchanged. The parent re-plans everything the
 * child returns before it writes a single event, so the child is told the
 * numbers only to fail early.
 *
 * `keys` is a list rather than a count because a request that replaces a key
 * the owner already holds is admitted at the cap. The parent lists at most the
 * keyed cap plus one.
 */
export interface ScheduleAllowance {
  /** How many UNKEYED events this owner already has pending. */
  readonly unkeyed: number;
  /** The KEYS this owner already has pending. */
  readonly keys: readonly string[];
  /** How many events this WORLD holds pending, across every owner. */
  readonly worldPending: number;
}

/**
 * One command's schedule budget: what it may still ask for, given what the
 * queue already holds.
 *
 * Admitting records the take, so several requests in one command are judged
 * against the running totals, not the same starting numbers.
 */
interface ScheduleBudget {
  /** Whether one more request may be admitted, or the refusal explaining it.
   *  An admitted request is charged to the budget before this returns. */
  admit(request: ScheduleRequest): WorldRefusal | null;
}

/**
 * Open a budget for one command, over what this owner and this world hold.
 *
 * Used by both sides of the isolate boundary. `planSchedules` in the parent is
 * the authority, as the only writer. `ctx.schedule()` in the child opens one per
 * command so a refusal is raised inside the handler, where the rollback unwinds
 * it: the player is told no and the world is unchanged.
 *
 * `unschedulableAction` is the child's: only the engine holds the bundle's
 * actions, so only it can say an action name is not registered or is a seated
 * one the clock cannot run. It is asked after the shape checks both sides share
 * and before the caps, so a misspelled or seated action in a full world is
 * refused for what it names rather than as a full queue. The parent passes none.
 */
export function scheduleBudget(
  owner: string,
  allowance: ScheduleAllowance,
  budgets: WorldBudgets,
  unschedulableAction?: (action: string) => WorldRefusal | null,
): ScheduleBudget {
  const keys = new Set(allowance.keys);
  let unkeyed = allowance.unkeyed;
  let worldPending = allowance.worldPending;
  let requested = 0;

  return {
    admit(request: ScheduleRequest): WorldRefusal | null {
      const refusal = refuse(request);
      if (refusal !== null) return refusal;

      requested += 1;
      // A cancel gives the key back, so the caps' advice to cancel an unneeded timer actually works.
      if (isCancel(request)) {
        if (keys.delete(request.cancel)) worldPending -= 1;
        return null;
      }
      if (request.key === undefined) {
        unkeyed += 1;
        worldPending += 1;
      } else if (!keys.has(request.key)) {
        keys.add(request.key);
        worldPending += 1;
      }
      return null;
    },
  };

  function refuse(request: ScheduleRequest): WorldRefusal | null {
    const malformed = shapeRefusal(request);
    if (malformed !== null) return malformed;

    // A cancel skips the depth caps but not the batch cap, which bounds the asking rather than the queue.
    if (isCancel(request)) return batchRefusal();

    const unschedulable = unschedulableAction?.(request.action) ?? null;
    if (unschedulable !== null) return unschedulable;

    // An upsert passes the depth caps, or a full world could never re-arm the timers it already holds.
    const upsert = request.key !== undefined && keys.has(request.key);
    const deep = upsert ? null : depthRefusal(request);
    if (deep !== null) return deep;

    // Batch cap last: it binds upserts too, and the more specific unkeyed-cap refusal must win when both apply (#35).
    return batchRefusal();
  }

  function batchRefusal(): WorldRefusal | null {
    const batched = scheduleBatchRefusal(requested, budgets.maxSchedulesPerCommand);
    return batched === null ? null : worldRefusal("schedule-batch-cap", batched);
  }

  function depthRefusal(request: ScheduleArm): WorldRefusal | null {
    const full = worldQueueRefusal(worldPending, budgets.maxPendingEvents);
    if (full !== null) return worldRefusal("schedule-world-cap", full);

    if (request.key !== undefined) {
      const capped = keyedScheduleRefusal(keys.size, owner, budgets.maxKeyedPendingPerPlayer);
      return capped === null ? null : worldRefusal("schedule-key-cap", capped);
    }
    const capped = unkeyedScheduleRefusal(unkeyed, owner, budgets.maxUnkeyedPendingPerPlayer);
    return capped === null ? null : worldRefusal("schedule-cap", capped);
  }
}

// Refused here, not on the drain, so the handler unwinds and the world is unchanged.
function shapeRefusal(request: ScheduleRequest): WorldRefusal | null {
  if (isCancel(request)) return cancelShapeRefusal(request) ?? keyRefusal(request.cancel);
  return (
    actionRefusal(request) ??
    argumentRefusal(request) ??
    argumentSizeRefusal(request) ??
    (request.key === undefined ? null : keyRefusal(request.key)) ??
    intervalRefusal(request) ??
    delayRefusal(request)
  );
}

// A schedule must not buy a wake that runs nothing (#89).
function actionRefusal(request: ScheduleArm): WorldRefusal | null {
  if (typeof request.action === "string" && request.action.length > 0) {
    return actionSizeRefusal(request.action);
  }
  return worldRefusal(
    "invalid-schedule-command",
    "A scheduled event must name the action the world runs when it comes due, and this one " +
      `named ${JSON.stringify((request as { action?: unknown }).action)}. Write ` +
      "`schedule({ delayMs, action: \"resolveRaid\", args: { raid: raid.name } })` -- the " +
      "arguments are yours, the action name is how the world knows what to do with them.",
  );
}

function argumentRefusal(request: ScheduleArm): WorldRefusal | null {
  const unstorable = unstorableArg(request.args);
  if (unstorable === null) return null;
  return worldRefusal(
    "invalid-schedule-command",
    `A scheduled event's "${unstorable}" argument is not a JSON scalar. A schedule row ` +
      "outlives eviction and rehydration, so an element -- or anything holding one -- names " +
      "something that may not be resident when the event comes due, and may have been " +
      "re-minted since. Pass the partition's NAME and let the action read inside it.",
  );
}

// Storage measures keys and rows in UTF-8.
const encoder = new TextEncoder();

function actionSizeRefusal(action: string): WorldRefusal | null {
  const bytes = encoder.encode(action).length;
  if (bytes <= WORLD_SCHEDULE_ACTION_MAX_BYTES) return null;
  return worldRefusal(
    "schedule-action-too-long",
    `The scheduled action ${JSON.stringify(action.slice(0, 32))}... is ${bytes} bytes, over the ` +
      `${WORLD_SCHEDULE_ACTION_MAX_BYTES}-byte limit an action name may be. Schedule one of this ` +
      "world's clock actions by its name, and give that action a shorter one.",
  );
}

function keyRefusal(key: string): WorldRefusal | null {
  return keyEmptyRefusal(key) ?? keyFormRefusal(key) ?? keySizeRefusal(key);
}

// A cancel refuses an empty key, so a timer armed under one could never be taken back (#790).
function keyEmptyRefusal(key: string): WorldRefusal | null {
  if (key !== "") return null;
  return worldRefusal(
    "schedule-key-empty",
    "A schedule key cannot be empty: a timer armed under \"\" could never be cancelled, because a " +
      "cancel must name a key. Give the timer a name, such as key: \"raid\", or leave key out " +
      "for a timer you never need to cancel.",
  );
}

// This is isWellFormed, missing from ES2022 typings: a lone surrogate makes a percent-encoding host throw URIError (#604).
function keyFormRefusal(key: string): WorldRefusal | null {
  if (!/\p{Surrogate}/u.test(key)) return null;
  return worldRefusal(
    "schedule-key-malformed",
    // JSON.stringify escapes the lone surrogate, so the message itself stays well-formed.
    `The schedule key ${JSON.stringify(key.slice(0, 32))} is not well-formed Unicode: it holds ` +
      "half of a surrogate pair, which no host can encode into a storage key. This usually means " +
      "a string was cut in the middle of an emoji or other character outside the Basic " +
      "Multilingual Plane; build the key from whole characters.",
  );
}

function keySizeRefusal(key: string): WorldRefusal | null {
  const bytes = encoder.encode(key).length;
  if (bytes <= WORLD_SCHEDULE_KEY_MAX_BYTES) return null;
  return worldRefusal(
    "schedule-key-too-long",
    `The schedule key ${JSON.stringify(key.slice(0, 32))}... is ${bytes} bytes, over the ` +
      `${WORLD_SCHEDULE_KEY_MAX_BYTES}-byte limit a key may be (measured in UTF-8, so an accented ` +
      "or non-Latin character counts two to four). A key names one timer, like " +
      '`"raid"` or `"burn:3"`; put anything longer in the args or in a partition.',
  );
}

function argumentSizeRefusal(request: ScheduleArm): WorldRefusal | null {
  if (request.args === undefined) return null;
  const bytes = encoder.encode(JSON.stringify(request.args)).length;
  if (bytes <= WORLD_SCHEDULE_ARGS_MAX_BYTES) return null;
  return worldRefusal(
    "schedule-args-too-large",
    `A scheduled event's args are ${bytes} bytes as JSON, over the ` +
      `${WORLD_SCHEDULE_ARGS_MAX_BYTES}-byte limit. Args should name things, not carry them: ` +
      "keep the data in a partition and pass the partition's name.",
  );
}

// Refused here, not as a catchUpPlan throw on a later drain, which would park the world for a bundle's typo.
function intervalRefusal(request: ScheduleArm): WorldRefusal | null {
  if (request.everyMs === undefined) return null;
  if (Number.isFinite(request.everyMs) && request.everyMs > 0) return null;
  return worldRefusal(
    "invalid-schedule-interval",
    `A recurring schedule repeats every \`everyMs\` milliseconds, and this one asked for ` +
      `${JSON.stringify(request.everyMs)}. An interval must be a positive number of ` +
      `milliseconds: write \`schedule({ delayMs: HOUR, everyMs: HOUR, key: "tick", ` +
      `action: "collectIncome" })\` for an hourly tick, or leave \`everyMs\` off entirely ` +
      `for a one-shot.`,
  );
}

function delayRefusal(request: ScheduleArm): WorldRefusal | null {
  if (Number.isFinite(request.delayMs) && request.delayMs >= 0) return null;
  return worldRefusal(
    "invalid-schedule-delay",
    `A schedule needs a delay of zero or more milliseconds, and got ` +
      `${JSON.stringify(request.delayMs)}. To make something happen now, do it now; ` +
      `to make it happen in the past, it already did.`,
  );
}

// A cancel of an unheld key is a no-op: the handler cannot read the queue to know its timer already fired.
function cancelShapeRefusal(request: ScheduleCancel): WorldRefusal | null {
  if (typeof request.cancel === "string" && request.cancel.length > 0) return null;
  return worldRefusal(
    "invalid-schedule-cancel",
    "A cancel must name the key its timer was armed under, and this one named " +
      `${JSON.stringify(request.cancel)}. A cancel is keyed the way arming is keyed -- ` +
      'write `cancel("raid")` for the timer you armed as ' +
      '`schedule({ delayMs, key: "raid", action: "resolveRaid" })`. An UNKEYED event ' +
      "cannot be cancelled, because it has no name to address it by.",
  );
}

// Only scalars survive a row; nested containers are refused rather than walked, to keep args easy to reason about.
function unstorableArg(args: Readonly<Record<string, unknown>> | undefined): string | null {
  if (args === undefined) return null;
  for (const [name, value] of Object.entries(args)) {
    if (value === null) continue;
    const type = typeof value;
    if (type === "string" || type === "boolean") continue;
    if (type === "number" && Number.isFinite(value as number)) continue;
    return name;
  }
  return null;
}
