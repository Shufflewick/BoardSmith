// A repeat of a committed order is answered from its receipt, never rerun, so a lost reply cannot double-spend (#195).
import { worldRefusal, type WorldRefusal } from "./refusals.js";
import type { WorldBudgets } from "./budgets.js";

/**
 * WHAT A PAGE NAMES ITS ORDER, minted before the command is sent and written
 * down durably before it is sent, or the identity is not durable at all.
 *
 * `at` is when the PAGE minted it, and it is used for exactly one decision: an
 * order older than the host's receipt floor cannot be answered (see
 * `resolveOrder`). It buys a lying client nothing -- the worst it can do is get
 * its own order refused, or re-run an order it can prove nothing about.
 */
export interface WorldOrder {
  readonly id: string;
  readonly at: number;
}

/**
 * WHAT A HOST WROTE DOWN WHEN AN ORDER COMMITTED.
 *
 * Only committed orders have one. A refused command changed nothing, so a
 * repeat of it may simply run again; a receipt for it would freeze one moment's
 * "your holding is bare" into the answer to every later attempt.
 */
export interface WorldReceipt {
  readonly orderId: string;
  /** The seat's durable player id, so one seat cannot replay another's order. */
  readonly player: string;
  /** The instant the receipt is swept by, from `receiptAt`: not when the host
   *  committed it. */
  readonly at: number;
  /** The sentence the world answered with, if it gave one. */
  readonly message?: string;
}

// Fits a UUID and a prefix, but too short for a client to use the receipt ledger as storage.
export const MAX_ORDER_ID_LENGTH = 128;

/**
 * REFUSE AN ORDER THAT IS NOT ONE, before anything durable is touched.
 *
 * A command whose identity is unusable cannot be made exactly-once by anything
 * downstream, so it is refused at the door rather than run without the
 * guarantee it was supposed to carry.
 */
export function assertWorldOrder(order: unknown): asserts order is WorldOrder {
  // Takes unknown: hosts read this off the wire, and a command with no order is the commonest bad frame.
  const candidate = (typeof order === "object" && order !== null ? order : {}) as Partial<WorldOrder>;
  if (
    typeof candidate.id !== "string" ||
    candidate.id.length === 0 ||
    candidate.id.length > MAX_ORDER_ID_LENGTH
  ) {
    throw worldRefusal(
      "invalid-order",
      `This command's order id is not usable: an order id is a non-empty string of at most ` +
        `${MAX_ORDER_ID_LENGTH} characters, minted by the page and written down before the ` +
        "command is sent. It is what lets a repeat of an uncertain order be answered from its " +
        "receipt instead of spending twice.",
    );
  }
  if (typeof candidate.at !== "number" || !Number.isFinite(candidate.at)) {
    throw worldRefusal(
      "invalid-order",
      "This command's order carries no usable timestamp. `at` is the instant the page minted " +
        "the order, and it is what says whether an order with no receipt is one that never " +
        "committed or one whose receipt has been swept.",
    );
  }
}

/** What a host should do with a command that carries an order. */
export type OrderDecision =
  | { readonly kind: "run" }
  | { readonly kind: "replay"; readonly receipt: WorldReceipt }
  | { readonly kind: "unanswerable"; readonly refusal: WorldRefusal };

/**
 * THE ONE DECISION, MADE THE SAME WAY BY EVERY HOST.
 *
 * `receipt` is what the host's ledger holds for this player and order, if
 * anything. `floorAt` is the instant before which this world's receipts have
 * been swept -- everything at or after it is still on file, so an order minted
 * at or after it and holding no receipt provably never committed.
 */
export function resolveOrder(args: {
  readonly order: WorldOrder;
  readonly receipt: WorldReceipt | undefined;
  readonly floorAt: number;
}): OrderDecision {
  const { order, receipt, floorAt } = args;
  if (receipt !== undefined) return { kind: "replay", receipt };
  if (order.at >= floorAt) return { kind: "run" };
  return {
    kind: "unanswerable",
    refusal: worldRefusal(
      "order-outcome-unknown",
      "This world can no longer say whether that order went through. It was sent long enough " +
        "ago that its receipt has been swept, so repeating it might do it a second time and " +
        "abandoning it might lose something already paid for. Nothing was changed. Look at what " +
        "you hold before deciding whether to issue it again.",
    ),
  };
}

/**
 * THE INSTANT A HOST'S RECEIPTS REACH BACK TO, given the clock it is asking on.
 *
 * A host sweeps to this floor and records it; the floor only ever moves
 * forward, because a floor that went backwards would claim receipts a sweep
 * has already deleted.
 */
export function receiptFloor(now: number, budgets: WorldBudgets, previousFloor: number): number {
  return Math.max(previousFloor, now - budgets.receiptRetentionMs);
}

/**
 * THE INSTANT A RECEIPT IS SWEPT BY, on the host's wall clock `now` (#793).
 *
 * The order's own `at`, because that is what `resolveOrder` judges a repeat
 * by: a receipt swept by any other instant can vanish while its order still
 * stands at or above the floor, and the repeat runs again. Capped one window
 * ahead of `now`, so a lying clock cannot pin a receipt forever; raised to the
 * floor this same write moves to, so an old order that reached an idle world
 * keeps its receipt for a retry.
 */
export function receiptAt(order: WorldOrder, now: number, budgets: WorldBudgets): number {
  const window = budgets.receiptRetentionMs;
  return Math.max(now - window, Math.min(order.at, now + window));
}
