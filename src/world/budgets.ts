// Every enforcer takes budgets as an argument, so a second host cannot silently disagree about a module constant.

import { MAX_FLAT_CHOICE_CANDIDATES } from "../engine/element/action-metadata.js";

/** Every budget a world runs against. Complete, so nothing reads a default at
 *  the point of enforcement. */
export interface WorldBudgets {
  /**
   * THE MOST SEATS ANY WORLD THIS HOST RUNS MAY HOLD.
   *
   * A ceiling on the bundle's own `maxPlayers`, not a substitute for it: the
   * game says how many players its world holds and this says how large a world
   * the host is prepared to keep resident. `worldSeatCount` is where the
   * two meet.
   *
   * It also bounds the per-seat colour spread: hues are rounded to whole
   * degrees over two lightnesses, which yields 720 distinct colours, so a host
   * raising this past 720 gives two seats the same colour.
   */
  readonly maxPlayers: number;
  /**
   * HOW MANY SERIALIZED BYTES ONE PARTITION MAY HOLD.
   *
   * A partition is written as one storage value on every host that exists, so
   * this is a real wall rather than a preference -- but where the wall sits is
   * the host's fact. The default is half of the smallest value a partition
   * store this library has been run against will take.
   *
   * Enforced at genesis AND at checkpoint, so a world cannot be born over
   * budget and discover it on the first write.
   */
  readonly partitionMaxBytes: number;
  /** How many UNKEYED events one owner may hold pending. Bounds the one way a
   *  queue grows that nothing else bounds. */
  readonly maxUnkeyedPendingPerPlayer: number;
  /**
   * How many DISTINCT KEYS one owner may hold pending.
   *
   * Deliberately larger than the unkeyed cap: a keyed timer is the shape a
   * world author should be writing -- one key per named thing, re-armable and
   * self-limiting -- so the encouraged shape must have more room than the
   * discouraged one.
   */
  readonly maxKeyedPendingPerPlayer: number;
  /**
   * How many schedule requests ONE COMMAND may ask for.
   *
   * DERIVED as the sum of the two holding caps, and the invariant is what
   * forces the sum: the holding caps bound the QUEUE, this one bounds the
   * ASKING, and an asking bound below a holding bound refuses batches the queue
   * would have admitted whole. The largest fully admissible ask one owner can
   * make is everything they may hold in both classes at once.
   */
  readonly maxSchedulesPerCommand: number;
  /**
   * How many events one WORLD may hold pending, across every owner.
   *
   * DERIVED as `maxPlayers * maxUnkeyedPendingPerPlayer`, and deliberately
   * BELOW the sum of the per-owner caps -- those permit every seat to be full
   * and maxed at once, which is to say never, and a ceiling that never trips is
   * not a backstop.
   */
  readonly maxPendingEvents: number;
  /**
   * How many REAL iterations a recurrence that fell behind runs before the rest
   * are folded into one coalesced call.
   *
   * Integrating rather than replaying is what stops a world that was away for a
   * week from spending a week of handler calls -- and, more importantly, from
   * delivering a week of notifications at once.
   */
  readonly catchUpMaxRealIterations: number;
  /**
   * HOW MANY CANDIDATES ONE SELECTION MAY OFFER A PLAYER.
   *
   * The third budget, beside the seat ceiling and the partition byte cap, and
   * it is here now because #169 is what makes it reachable: a world's verbs
   * become Actions, and an Action's selection is ENUMERATED -- the shell asks
   * "which of these can this seat choose?" and the engine answers by evaluating
   * every candidate.
   *
   * A TABLE CAN AFFORD THAT AND A WORLD CANNOT. A table's whole tree is
   * resident, so enumerating a choice costs what the board holds; a world holds
   * only the partitions its declaration named, and a selection over "every room
   * in the world" is the O(world) read the entire partitioned model exists to
   * delete. An unbounded enumeration would reintroduce it through the one door
   * left open, and it would do so on the READ path, where it is paid by every
   * watcher rather than by whoever acted.
   *
   * So a selection that would offer more than this is refused, and the refusal
   * is the author's signal to narrow it -- offer the exits of the room the
   * player is in, not the rooms of the world. It is a budget rather than a
   * constant for the same reason the other two are: a host that keeps its
   * worlds small may allow a wider choice, and one running 500-seat worlds may
   * not, and neither may discover that silently.
   */
  readonly maxCandidatesPerSelection: number;
  /**
   * How many due events one drain may run.
   *
   * The host's CPU budget divided by what it is prepared to spend on one
   * handler. A world still behind after a batch re-arms for now: overload
   * degrades to latency, never refusal.
   */
  readonly drainBatch: number;
  /**
   * HOW MANY PARTITIONS ONE WORLD MAY KEEP RESIDENT (#747).
   *
   * A count, not a byte budget: pricing a live partition in bytes means
   * serializing it, the O(world) cost residency exists to avoid. A backstop
   * against unbounded growth, enforced by `planEviction` after each checkpoint.
   */
  readonly maxResidentPartitions: number;
  /**
   * HOW MANY DRAIN BATCHES ONE PLAYER'S COMMAND MAY WAIT BEHIND
   * (ShufflewickPub #380).
   *
   * Only a `world.ordering: 'chronological'` world reaches this. Its commands
   * are gated behind the events already due at the player's arrival instant,
   * and the queue is drained in `drainBatch`-sized batches with a yield between
   * them -- so the host stays responsive and a defective handler that re-arms
   * itself at zero delay makes a slow world rather than a wedged one.
   *
   * WHEN THE CEILING IS REACHED WITH EVENTS STILL DUE, THE COMMAND IS REFUSED
   * `world-catching-up` and nothing is applied over the remainder
   * (ShufflewickPub #395). That is what makes the declaration an ORDERING
   * rather than a bigger budget: applying anyway held the guarantee only while
   * a world was less than one budget behind, and past that a player overtook
   * the rest with nothing anywhere saying so. Sending the same order again is
   * safe and is the intended response -- an order's durable identity (#195)
   * makes the repeat run exactly once -- and a host re-arms before it answers,
   * so the catch-up is already continuing while the player reads the refusal.
   */
  readonly catchUpRounds: number;
  /**
   * HOW LONG A COMMITTED ORDER'S RECEIPT IS KEPT (#195).
   *
   * Every player command carries an order id, and a host records a receipt for
   * every order it commits so a repeat is answered from the receipt instead of
   * being run a second time. A world runs for months and its ledger cannot, so
   * receipts are swept once they are this old.
   *
   * The default is a fortnight: comfortably longer than any interruption a page
   * recovers from by itself -- a closed laptop, a holiday, a phone that lost
   * its network in a tunnel -- and short enough that the ledger stays a
   * recovery window rather than a second copy of the world's history. Past it a
   * repeat is refused by name (`order-outcome-unknown`) rather than risking the
   * second spend.
   */
  readonly receiptRetentionMs: number;
  /**
   * THE MOST NOTICES ONE SEAT'S BOX MAY HOLD (ShufflewickPub #521).
   *
   * A ceiling on the bundle's own `world.notices.perSeat`, the way
   * `maxPlayers` is a ceiling on its seat count: the game says how many
   * notices its seats keep, and this says how many the host is prepared to
   * store per seat. A bundle declaring more is refused when the world is built.
   */
  readonly maxNoticesPerSeat: number;
  /**
   * HOW MANY SERIALIZED BYTES ONE NOTICE MAY BE, measured in UTF-8.
   *
   * With `maxNoticesPerSeat`, this bounds one seat's box row at
   * `maxNoticesPerSeat x noticeMaxBytes`, which is what keeps a box a small
   * point read rather than a second partition.
   */
  readonly noticeMaxBytes: number;
  /**
   * HOW MANY NOTICES ONE COMMAND MAY SEND.
   *
   * Every send is a read and a write of the recipient's box in the host's
   * checkpoint, so this bounds that write the way `maxSchedulesPerCommand`
   * bounds the queue's. It is sized for a clan, not for the whole world: a
   * line for everybody present is `emit` on the `"world"` scope.
   */
  readonly maxNoticesPerCommand: number;
}

// Not exported: callers use worldBudgets(), so nobody reads a default directly.
const BASE = {
  maxPlayers: 500,
  partitionMaxBytes: 512 * 1024,
  maxUnkeyedPendingPerPlayer: 32,
  maxKeyedPendingPerPlayer: 64,
  catchUpMaxRealIterations: 4,
  drainBatch: 200,
  // Far above any one Durable Object's working set today; the platform's figure.
  maxResidentPartitions: 256,
  // Between a long catch-up for one command to sit behind and a short one for a world asleep for a week.
  catchUpRounds: 8,
  // Above any real place (a room with 200 exits is not a room), below a selection over everything in the world.
  maxCandidatesPerSelection: 200,
  receiptRetentionMs: 14 * 24 * 60 * 60 * 1000,
  // A screenful of "while you were away" lines.
  maxNoticesPerSeat: 64,
  // A sentence and a small payload; 64 of them is a 64 KiB row per seat.
  noticeMaxBytes: 1024,
  // A large clan's worth of recipients in one command.
  maxNoticesPerCommand: 100,
} as const satisfies Omit<WorldBudgets, "maxSchedulesPerCommand" | "maxPendingEvents">;

/** What a host may say about its budgets. Everything is optional; the two
 *  derived fields are recomputed from whatever is not named. */
export type WorldBudgetOverrides = Partial<WorldBudgets>;

/**
 * The budgets to run a world against.
 *
 * Every override is validated, because a budget that is zero, negative or
 * fractional does not refuse anything sensibly -- it either admits everything
 * or refuses everything, and both look like a world that is broken rather than
 * a host that is misconfigured.
 */
export function worldBudgets(overrides: WorldBudgetOverrides = {}): WorldBudgets {
  const base: Record<keyof typeof BASE, number> = { ...BASE };
  for (const field of Object.keys(BASE) as (keyof typeof BASE)[]) {
    base[field] = positive(overrides[field] ?? BASE[field], field);
  }
  return {
    ...base,
    // Derived from the overrides, or a host that raised a holding cap would be refused batches its queue admits.
    maxSchedulesPerCommand: positive(
      overrides.maxSchedulesPerCommand ??
        base.maxUnkeyedPendingPerPlayer + base.maxKeyedPendingPerPlayer,
      "maxSchedulesPerCommand",
    ),
    maxPendingEvents: positive(
      overrides.maxPendingEvents ?? base.maxPlayers * base.maxUnkeyedPendingPerPlayer,
      "maxPendingEvents",
    ),
    maxCandidatesPerSelection: aboveReadingThreshold(base.maxCandidatesPerSelection),
  };
}

// The host's safety net must sit strictly above the panel's reading threshold, or worlds never reach the board handoff (#172).
function aboveReadingThreshold(value: number): number {
  if (value > MAX_FLAT_CHOICE_CANDIDATES) return value;
  throw new Error(
    `\`maxCandidatesPerSelection\` is ${value}, which is not above the Action Panel's ` +
    `reading threshold of ${MAX_FLAT_CHOICE_CANDIDATES}.\n` +
    `  The two are one phenomenon: the panel hands a pick wider than ${MAX_FLAT_CHOICE_CANDIDATES} ` +
    `candidates to the board, and this budget refuses a selection so wide that its size ` +
    `is a function of the world rather than of the declaration.\n` +
    `  Set it above ${MAX_FLAT_CHOICE_CANDIDATES} (the shipped default is ` +
    `${BASE.maxCandidatesPerSelection}). To narrow what a world OFFERS, narrow the action's ` +
    `\`from\`/\`filter\` -- offer the exits of the room the player is in, not the rooms of the world.`,
  );
}

function positive(value: number, field: string): number {
  if (Number.isInteger(value) && value > 0) return value;
  throw new Error(
    `A world budget must be a whole number greater than zero, and \`${field}\` was ` +
      `${JSON.stringify(value)}. A budget of zero or less refuses everything and a fractional ` +
      `one refuses inconsistently; both look like a broken world rather than a misconfigured host.`,
  );
}
