// Asked again with the first round resident, so a game whose player location is state can name the room it reads (#122).
import type {
  DeclaredSeatActivityStamp,
  StoredPartition,
  WorldDispatchNeeds,
  WorldWalkAnswers,
} from "./contract.js";
import type { DeclaredNoticeBox } from "./notices.js";
import { worldRefusal } from "./refusals.js";

// Four: an index, what it names, one more, and an empty round that proves it settled; more is a traversal.
const WORLD_DECLARATION_ROUNDS = 4;

// Only a view needs this fixpoint; an action's declaration is an ordered walk bounded by its selections (#169).

/**
 * Ask a read-path declaration (a view, a pick, a quote) until it settles, loading what each round
 * names.
 *
 * `declare` is handed the previous round's partitions and answers what is still missing; `read`
 * must either produce a partition or throw its own refusal naming it. Throws
 * `declaration-unsettled` if it is still naming partitions after 4 rounds.
 */
export async function settleDeclaration(
  declare: (supplied: Record<string, StoredPartition>) => Promise<readonly string[]>,
  read: (name: string) => Promise<StoredPartition>,
  subject: string,
): Promise<void> {
  // Null prototype at both assignments: a bundle's `__proto__` name would swap the prototype, not store an entry (#190).
  let supplied: Record<string, StoredPartition> = Object.create(null) as Record<
    string,
    StoredPartition
  >;
  for (let round = 1; ; round++) {
    const needs = await declare(supplied);
    if (needs.length === 0) return;
    if (round === WORLD_DECLARATION_ROUNDS) {
      throw worldRefusal(
        "declaration-unsettled",
        `${subject} did not settle: after ${WORLD_DECLARATION_ROUNDS} rounds of declaring it was ` +
          `still asking for partitions it had not seen (${needs.join(", ")}). A declaration is ` +
          `asked again once what it named is resident, so it can say "load the index" and then ` +
          `"load the room the index names" -- but each round must bring it closer to an answer. ` +
          `One that names something new every round is walking the world rather than declaring ` +
          `what it needs.`,
      );
    }
    supplied = Object.create(null) as Record<string, StoredPartition>;
    for (const name of needs) supplied[name] = await read(name);
  }
}

/**
 * Drive a write's declaration to the end of its walk, loading the partitions, chairs and notice
 * boxes each round names.
 *
 * No round ceiling: each round answers the next unmet step of the action's walk, so the loop runs
 * at most once per step. Returns the accumulated answers, which is exactly what `apply` takes, so a
 * host never hands `apply` a list it assembled separately.
 */
export async function walkDeclaration(
  declare: (
    supplied: Record<string, StoredPartition>,
    answered: WorldWalkAnswers,
  ) => Promise<WorldDispatchNeeds>,
  read: (name: string) => Promise<StoredPartition>,
  readActivity: (seat: number) => Promise<DeclaredSeatActivityStamp>,
  readNoticeBox: (seat: number) => Promise<DeclaredNoticeBox>,
): Promise<WorldWalkAnswers> {
  // Null prototype: a bundle's `__proto__` partition name would swap the prototype, not store an entry (#190).
  let supplied: Record<string, StoredPartition> = Object.create(null) as Record<
    string,
    StoredPartition
  >;
  // Answers accumulate here, not in the child, or a leftover answer would be read by the next dispatch (ShufflewickPub #423).
  const declaredActivity: DeclaredSeatActivityStamp[] = [];
  const declaredNotices: DeclaredNoticeBox[] = [];
  const answered: WorldWalkAnswers = { declaredActivity, declaredNotices };
  for (;;) {
    const needs = await declare(supplied, answered);
    if (
      needs.partitions.length === 0 &&
      needs.seats.length === 0 &&
      needs.noticeBoxes.length === 0
    ) {
      return answered;
    }
    supplied = Object.create(null) as Record<string, StoredPartition>;
    for (const name of needs.partitions) supplied[name] = await read(name);
    // In the order asked, which is the order the child matches them back in.
    for (const seat of needs.seats) declaredActivity.push(await readActivity(seat));
    for (const seat of needs.noticeBoxes) declaredNotices.push(await readNoticeBox(seat));
  }
}
