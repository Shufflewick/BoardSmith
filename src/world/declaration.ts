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
 * Ask a declaration until it settles, loading what each round names.
 *
 * Written once and driven for both halves of the protocol: `world-session.ts`
 * runs it over the child's `declare` operation for a command and over
 * `view-declare` for a view. Two copies of a loop whose termination rule is
 * the whole safety argument is how the two would come to disagree about when a
 * world stops loading.
 *
 * `declare` is handed the previous round's partitions and answers what is STILL
 * missing; `read` must either produce a partition or throw its own refusal
 * naming it, because the two callers word that refusal differently -- a command
 * names the command, a view names the bundle's `world.view`.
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
 * Drive a WRITE's declaration to the end of its walk, loading what each round
 * names (#169).
 *
 * The counterpart to `settleDeclaration`, and the difference between them is
 * the whole of what Actions changed. This one has NO CEILING and no
 * `declaration-unsettled` refusal, and that is not an omission: a world action
 * answers the NEXT UNMET ROUND of a walk with one round per selection step, so
 * every round this loop is given names a partition that was not resident, and
 * every round it supplies makes those resident. The loop can therefore run at
 * most as many times as the action has steps, which is a number in the game's
 * own source rather than a budget a host has to pick.
 *
 * Two of them and not one, deliberately. A single loop covering both would have
 * to carry the view's ceiling, which for an action would refuse a perfectly
 * ordinary five-selection verb on its fifth honest round -- a limit read off
 * the wrong question.
 *
 * IT ALSO ANSWERS CHAIRS NOW (ShufflewickPub #423), and it RETURNS what it
 * collected rather than leaving the host to keep its own copy. That is the one
 * thing that makes the two halves impossible to get out of step: a host that
 * drove the walk and then handed `apply` a list it assembled separately could
 * hand over a chair the walk never asked about, or forget one it did, and the
 * refusal would land on the bundle. What this returns IS what `apply` takes.
 *
 * AND NOTICE BOXES (ShufflewickPub #521), the third kind of answer, on exactly
 * the terms a chair is answered: one point read per seat a `.noticeBox()`
 * round named, accumulated here and handed back whole every round.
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
