// Each partition is its own key, so a read is a point read and a checkpoint writes only the dirty set.
import type { WorldGenesis, WorldSerialized } from "./runner.js";
import { worldRefusal } from "./refusals.js";
import { NOTICE_SCOPE } from "./notices.js";
import type { WorldBudgets } from "./budgets.js";

// Narrow because the name becomes a storage key on every host; a name needing escaping would store differently.
const PARTITION_NAME_PATTERN = /^[A-Za-z0-9._:@/-]+$/;

// Names come from an untrusted bundle, and these reach inherited accessors when assigned into a plain record.
const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const PARTITION_NAME_MAX_LENGTH = 128;

/**
 * Refuse a name no store may hold, with the reason and the alternative.
 *
 * Every clause is about a name the GAME chose, so every message has to be
 * actionable by a game author reading a log, not by whoever wrote the store.
 */
export function assertStorablePartitionName(name: string): void {
  if (name.length === 0) {
    throw worldRefusal("invalid-partition-name", "A partition name cannot be empty.");
  }
  if (name.length > PARTITION_NAME_MAX_LENGTH) {
    throw worldRefusal(
      "invalid-partition-name",
      `The partition name ${JSON.stringify(name.slice(0, 32))}... is ${name.length} characters, ` +
        `over the ${PARTITION_NAME_MAX_LENGTH}-character limit.`,
    );
  }
  if (!PARTITION_NAME_PATTERN.test(name)) {
    throw worldRefusal(
      "invalid-partition-name",
      `The partition name ${JSON.stringify(name)} contains characters a partition name may not: ` +
        `use letters, digits, and any of . _ : @ / -`,
    );
  }
  // Reserved: a notice reaches a seat as an event on this scope, so a partition of that name would collide on the wire.
  if (name === NOTICE_SCOPE) {
    throw worldRefusal(
      "invalid-partition-name",
      `A partition may not be named ${JSON.stringify(name)}. That name is the scope a seat's ` +
        `notices are delivered on, so a room by that name would be indistinguishable from a ` +
        `notice. Rename it -- "${name}s" or "world/${name}" both work.`,
    );
  }
  if (PROTOTYPE_KEYS.has(name)) {
    throw worldRefusal(
      "invalid-partition-name",
      `A partition may not be named ${JSON.stringify(name)}. That name is reserved by JavaScript ` +
        `objects, and a partition carrying it does not store: writing it into a plain record ` +
        `either silently does nothing or replaces the record's prototype, so the partition would ` +
        `disappear from checkpoints with no error at all. Rename it -- "${name}s" or ` +
        `"world/${name}" both work.`,
    );
  }
}

const encoder = new TextEncoder();

/** What a string weighs where it is actually stored. */
export function partitionBytes(json: string): number {
  return encoder.encode(json).length;
}

/**
 * Refuse a partition that has outgrown what one storage value may hold.
 *
 * GAME-OWNED, and deliberately so: the budget is the host's, but what a
 * partition contains is entirely the bundle's. A game-owned refusal never parks
 * a world 499 other players are in, and the message is written for the one
 * person who can actually fix it.
 *
 * Measured in UTF-8 bytes rather than characters, because that is what storage
 * holds: a room full of non-Latin names is up to three times bigger than its
 * length suggests, and a guard that missed that would refuse some worlds and
 * not others for the same content.
 *
 * Answers that byte count, so a store batching a write can measure it in the
 * same units without encoding the same string a second time.
 */
export function assertPartitionWithinBudget(
  name: string,
  json: string,
  budgets: WorldBudgets,
): number {
  const bytes = partitionBytes(json);
  if (bytes <= budgets.partitionMaxBytes) return bytes;
  throw worldRefusal(
    "partition-too-large",
    `Partition ${JSON.stringify(name)} serializes to ${bytes} bytes, over the ` +
      `${budgets.partitionMaxBytes}-byte limit one partition may hold. A partition is written as ` +
      `a single storage value and the storage layer refuses one much past this, so the world ` +
      `cannot be made durable while this partition is this big. Split it: move what has ` +
      `accumulated -- a market's listings, a room's log -- into partitions of its own, which is ` +
      `also what makes a command that touches it cost one room again instead of the whole ` +
      `collection.`,
  );
}

/**
 * A store that can be WRITTEN as well as read.
 *
 * Two operations and not one upsert, because CREATION IS THE ONLY OPERATION
 * THAT DECIDES A PARENT. An upsert would let a checkpoint silently re-parent a
 * partition, and a subtree grafted somewhere new is not a change any test of
 * the checkpoint would notice.
 */
export interface WorldPartitionWriter {
  /**
   * Create every partition a genesis produced, in one write.
   *
   * `genesis` is the whole of what `WorldRunnerHandle.genesis()` answered --
   * the partitions AND the world's id allocation stamp -- and it is one object
   * rather than two arguments for the reason ShufflewickPub #377 exists: a host
   * that wrote the partitions and dropped the stamp built a world whose next
   * host mints ids these bytes already own.
   *
   * ALL-OR-NOTHING, and that is the requirement rather than a nicety. A bundle
   * whose genesis names one storable partition and one it may not, committed
   * one at a time, leaves the world un-launched with a partition already in it;
   * every later command re-runs genesis, meets a partition that already exists,
   * and the world is wedged forever over one bad name. A crash between two
   * creates does the same with no game mistake at all.
   *
   * So an implementation checks every name and every size before it writes
   * anything, and whatever flag it uses to record that the world has launched
   * goes out in the same commit as these partitions -- a retry then finds
   * either an empty world or a launched one, and never the state in between
   * that had no way out.
   *
   * A host may widen this -- the local dev store takes the state version
   * genesis wrote under, and the platform's takes the rows that ride the same
   * write (#200, #369) -- because what ELSE lands with a genesis is that
   * host's storage business. What the contract requires is only that the
   * partitions and the stamp land together.
   */
  createAll(genesis: WorldGenesis): Promise<void>;
  /**
   * Write exactly what a checkpoint serialized, AND THE STAMP IT MINTED UNDER.
   *
   * `checkpoint` is `runner.serialize(dirty)` whole: `partitions` is
   * `name -> json` over the accumulated dirty set, and `nextElementId` is the
   * world's id allocation as of those bytes (#224). An implementation refuses a
   * name it has neither read nor created (`checkpoint-unknown-partition`),
   * because it does not know where that subtree hangs.
   *
   * ONE COMMIT, however many keys it takes, and the stamp is IN it. A
   * checkpoint that landed a prefix of the dirty set leaves a world whose rooms
   * disagree about which command last ran; a checkpoint that landed the bytes
   * without the stamp leaves a world the next fresh runner cannot adopt at all,
   * because a command that created an element moved the counter the same way
   * genesis does. Both are corruptions nothing downstream can detect.
   */
  writeCheckpoint(checkpoint: WorldSerialized): Promise<void>;
}
