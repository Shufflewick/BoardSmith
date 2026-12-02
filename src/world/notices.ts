// Kept beside partitions so a send loads nothing; whenFull has no default because alerts must not refuse and letters must not vanish.
import type { WorldBudgets } from "./budgets.js";
import { worldRefusal, type WorldRefusal } from "./refusals.js";

// Reserved: assertStorablePartitionName refuses a partition by this name, so this scope only carries notices.
export const NOTICE_SCOPE = "notice";

/** What a full box means for one notice. No default: see this file's header. */
export type NoticeWhenFull = "refuse" | "dropOldest";

/** One notice as a game writes it. */
export interface WorldNoticeRequest {
  /** The game's own shape, read by nothing between the rules and the UI. */
  readonly payload: unknown;
  /** The sentence, in the shape `emit`'s narration takes. Absent is silence. */
  readonly line?: string | { readonly text: string; readonly type?: string };
  /** What a full box means for THIS notice. Required. */
  readonly whenFull: NoticeWhenFull;
}

/** One notice as the box holds it: what the game wrote, stamped with when. */
export interface WorldNotice {
  /** The dispatch's `world.now` when it was sent. */
  readonly at: number;
  readonly payload: unknown;
  readonly text?: string;
  readonly type?: string;
}

/**
 * ONE SEAT'S BOX.
 *
 * `entries` oldest first. `dropped` counts entries a `dropOldest` send evicted
 * since the box was last taken, so a reader can say how many it will never see.
 */
export interface WorldNoticeBox {
  readonly entries: readonly WorldNotice[];
  readonly dropped: number;
}

/** The box a seat with nothing waiting has. A host stores no row for it. */
export const EMPTY_NOTICE_BOX: WorldNoticeBox = Object.freeze({
  entries: Object.freeze([]) as readonly WorldNotice[],
  dropped: 0,
});

/** Whether a box holds nothing a reader could be told about. A host stores no
 *  row for such a box, and deletes the row it had. */
export function isEmptyNoticeBox(box: WorldNoticeBox): boolean {
  return box.entries.length === 0 && box.dropped === 0;
}

/** A host's answer to one `.noticeBox()` round: which seat, and its box. */
export interface DeclaredNoticeBox {
  readonly seat: number;
  readonly box: WorldNoticeBox;
}

/** One change a dispatch made to a box, in the order the handler made it. */
export type WorldNoticeWrite =
  | {
      readonly kind: "send";
      readonly seat: number;
      readonly notice: WorldNotice;
      readonly whenFull: NoticeWhenFull;
    }
  | { readonly kind: "take"; readonly seat: number };

/**
 * WHAT A DISPATCH DID TO NOTICE BOXES, as it rides home on the result.
 *
 * `perSeat` travels with the writes so a host needs nothing but the result to
 * apply them. Everything here comes from the untrusted child, so
 * `applyNoticeWrites` re-checks it against the host's own budgets (#789).
 */
export interface WorldNoticeWrites {
  readonly perSeat: number;
  readonly writes: readonly WorldNoticeWrite[];
}

/** A box after a dispatch's writes, for the host to store. An empty box is a
 *  row to delete. */
export interface SettledNoticeBox {
  readonly seat: number;
  readonly box: WorldNoticeBox;
}

/**
 * APPLY ONE WRITE TO ONE BOX. The single rule every host and the engine's own
 * running model apply, so they cannot disagree about what a full box does.
 */
export function applyNoticeWrite(
  box: WorldNoticeBox,
  write: WorldNoticeWrite,
  perSeat: number,
): WorldNoticeBox {
  if (write.kind === "take") return EMPTY_NOTICE_BOX;
  if (box.entries.length < perSeat) {
    return { entries: [...box.entries, write.notice], dropped: box.dropped };
  }
  if (write.whenFull === "refuse") throw boxFull(write.seat, perSeat);
  const overflow = box.entries.length - perSeat + 1;
  return {
    entries: [...box.entries.slice(overflow), write.notice],
    dropped: box.dropped + overflow,
  };
}

/**
 * WHAT EVERY BOX A DISPATCH TOUCHED HOLDS AFTER IT, for a host to write in the
 * same transaction as the dispatch's checkpoint.
 *
 * Each touched seat's box is read ONCE, through `read` -- the host's own point
 * read, which must answer from anything this host has applied but not yet
 * written -- and the writes are applied in the order the handler made them.
 * Answers one entry per touched seat, in the order the seats were first
 * touched.
 *
 * THE CHILD IS NOT BELIEVED ABOUT A QUOTA (#789). `notices` comes back from
 * game code, so `perSeat`, the number of sends, each notice's size and every
 * seat are re-checked against `host` before any box is read, as
 * `planSchedules` re-checks timers: a forged result is refused, never stored.
 * Nor about which boxes it touched (#975): a take or a `refuse` send to a box
 * outside `host.declaredNotices`, the walk's own answers, is refused too.
 */
export async function applyNoticeWrites(
  notices: WorldNoticeWrites,
  read: (seat: number) => WorldNoticeBox | Promise<WorldNoticeBox>,
  host: {
    readonly seatCount: number;
    readonly budgets: WorldBudgets;
    readonly declaredNotices: readonly DeclaredNoticeBox[];
  },
): Promise<readonly SettledNoticeBox[]> {
  assertNoticeWrites(notices, host.seatCount, host.budgets);
  assertDeclaredBoxes(notices.writes, host.declaredNotices);
  const boxes = new Map<number, WorldNoticeBox>();
  for (const write of notices.writes) {
    const before = boxes.get(write.seat) ?? (await read(write.seat));
    boxes.set(write.seat, applyNoticeWrite(before, write, notices.perSeat));
  }
  return [...boxes].map(([seat, box]) => ({ seat, box }));
}

function assertNoticeWrites(notices: WorldNoticeWrites, seatCount: number, budgets: WorldBudgets): void {
  const refuse = (why: string) =>
    worldRefusal("invalid-notice", `This dispatch's result carries a notice write that ${why}`);
  assertNoticeBatch(refuse, notices, budgets);
  for (const write of notices.writes) assertNoticeWriteShape(refuse, write, seatCount, budgets);
}

function assertDeclaredBoxes(writes: readonly WorldNoticeWrite[], declared: readonly DeclaredNoticeBox[]): void {
  for (const write of writes) {
    if (write.kind === "send" && write.whenFull !== "refuse") continue;
    if (declared.some(({ seat }) => seat === write.seat)) continue;
    const what = write.kind === "take" ? "takes" : "sends a notice that refuses when full to";
    throw worldRefusal(
      "undeclared-notice-box",
      `This dispatch's result ${what} seat ${write.seat}'s notice box, which the command did not ` +
        "declare. Nothing was changed. A take, or a send with `whenFull: \"refuse\"`, needs the " +
        `box declared with \`.noticeBox(...)\` naming seat ${write.seat}.`,
    );
  }
}

function assertNoticeBatch(refuse: NoticeRefusal, notices: WorldNoticeWrites, budgets: WorldBudgets): void {
  const { perSeat, writes } = notices;
  if (!Number.isInteger(perSeat) || perSeat < 1 || perSeat > budgets.maxNoticesPerSeat) {
    throw refuse(
      `keeps ${JSON.stringify(perSeat)} notices per seat, and a seat's notice box keeps a whole ` +
        `number from 1 to ${budgets.maxNoticesPerSeat} on this host. Nothing was changed.`,
    );
  }
  if (!Array.isArray(writes)) throw refuse("has no list of writes. Nothing was changed.");
  if (writes.some((write) => typeof write !== "object" || write === null)) {
    throw refuse("is not an object. Nothing was changed.");
  }
  const sends = writes.filter((write) => write.kind === "send").length;
  if (sends > budgets.maxNoticesPerCommand) {
    throw worldRefusal(
      "notice-batch-cap",
      `This dispatch sent ${sends} notices, more than the ${budgets.maxNoticesPerCommand} one ` +
        "command may send. Nothing was changed.",
    );
  }
}

function assertNoticeWriteShape(
  refuse: NoticeRefusal,
  write: WorldNoticeWrite,
  seatCount: number,
  budgets: WorldBudgets,
): void {
  noticeSeat(refuse, write.seat, seatCount);
  if (write.kind === "take") return;
  if (write.kind !== "send") {
    const kind: unknown = (write as { kind: unknown }).kind;
    throw refuse(`is ${JSON.stringify(kind)}, and a write is a "send" or a "take".`);
  }
  noticeWhenFull(refuse, write.whenFull);
  assertNoticeFits(refuse, write.notice, budgets);
}

export function stampNotice(
  action: string,
  seat: unknown,
  request: unknown,
  context: { readonly now: number; readonly seatCount: number; readonly budgets: WorldBudgets },
): { readonly seat: number; readonly notice: WorldNotice; readonly whenFull: NoticeWhenFull } {
  const refuse = (why: string) => invalidNotice(action, why);
  const addressed = noticeSeat(refuse, seat, context.seatCount);
  if (typeof request !== "object" || request === null) {
    throw refuse("was not given a notice. Pass `{ payload, line?, whenFull }`.");
  }
  const { payload, line, whenFull } = request as Partial<WorldNoticeRequest>;
  const narration = noticeLine(action, line);
  const notice: WorldNotice = {
    at: context.now,
    payload,
    ...(narration?.text === undefined ? {} : { text: narration.text }),
    ...(narration?.type === undefined ? {} : { type: narration.type }),
  };
  assertNoticeFits(refuse, notice, context.budgets);
  return { seat: addressed, notice, whenFull: noticeWhenFull(refuse, whenFull) };
}

type NoticeRefusal = (why: string) => WorldRefusal;

function noticeSeat(refuse: NoticeRefusal, seat: unknown, seatCount: number): number {
  if (typeof seat === "number" && Number.isInteger(seat) && seat >= 1 && seat <= seatCount) {
    return seat;
  }
  throw refuse(
    `names seat ${JSON.stringify(seat)}, and this world's seats are 1 to ${seatCount}.`,
  );
}

function noticeWhenFull(refuse: NoticeRefusal, whenFull: unknown): NoticeWhenFull {
  if (whenFull === "refuse" || whenFull === "dropOldest") return whenFull;
  throw refuse(
    `says whenFull is ${JSON.stringify(whenFull)}. Every notice says what a full box means for ` +
      'it, and there is no default: "dropOldest" evicts the oldest waiting notice (right for ' +
      'an alert), "refuse" refuses this command (right for a letter that must not be lost).',
  );
}

function noticeLine(action: string, line: unknown): { text: string; type?: string } | undefined {
  if (line === undefined) return undefined;
  if (typeof line === "string") return { text: line };
  const { text, type } = (typeof line === "object" && line !== null ? line : {}) as Record<string, unknown>;
  if (typeof text === "string" && (type === undefined || typeof type === "string")) {
    return { text, ...(type === undefined ? {} : { type }) };
  }
  throw invalidNotice(
    action,
    'has a line that is not one. A line is a string, or `{ text, type? }` whose text and type are strings.',
  );
}

// JSON.stringify turns a Map into {} and NaN into null and drops functions, so it cannot be the test.
function isPlainJson(value: unknown, ancestors: ReadonlySet<object> = new Set()): boolean {
  if (typeof value !== "object" || value === null) return isPlainScalar(value);
  if (ancestors.has(value)) return false;
  const inside = new Set(ancestors).add(value);
  if (Array.isArray(value)) return value.every((item) => isPlainJson(item, inside));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  // An absent key and an `undefined` one read the same, so dropping it loses nothing.
  return Object.values(value).every((item) => item === undefined || isPlainJson(item, inside));
}

function isPlainScalar(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  return value === null || typeof value === "string" || typeof value === "boolean";
}

function assertNoticeFits(refuse: NoticeRefusal, notice: WorldNotice, budgets: WorldBudgets): void {
  if (!isPlainJson(notice?.payload)) {
    throw refuse(
      "has a payload JSON cannot carry. A notice is stored until its seat reads it, so it has to " +
        "be made of plain values: plain objects, arrays, finite numbers, strings, booleans and " +
        "null -- not a function, a Map, a Set, a class instance or a cycle.",
    );
  }
  const json = JSON.stringify(notice);
  const bytes = encoder.encode(json).length;
  if (bytes > budgets.noticeMaxBytes) {
    throw refuse(
      `is ${bytes} bytes, over the ${budgets.noticeMaxBytes}-byte limit one notice may ` +
        "be. A notice is a line and a small payload; put anything larger in a partition and send " +
        "a notice that points at it.",
    );
  }
}

// Not imported from partition-store.ts: that module imports NOTICE_SCOPE from this one.
const encoder = new TextEncoder();

function invalidNotice(action: string, why: string) {
  return worldRefusal("invalid-notice", `Action "${action}" sent a notice that ${why}`);
}

function boxFull(seat: number, perSeat: number) {
  return worldRefusal(
    "notice-box-full",
    `Seat ${seat}'s notice box already holds ${perSeat} notices, the most this world keeps for one ` +
      'seat, and this notice said to refuse rather than drop one. Nothing was changed. Read ' +
      "`ctx.world.notices(seat)` first and tell the player in your own words, or send with " +
      '`whenFull: "dropOldest"` if losing the oldest notice is acceptable.',
  );
}
